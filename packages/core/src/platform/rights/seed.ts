// Deploy-time seed (scripts/migrate.ts, after `prisma migrate deploy`): writes the code catalogue
// into permissions, protected_fields, roles and role_permissions, the catalogue of master lists
// into master_lists and the kinds of message into notification_event_types. Runs as the owner, because the app
// role may only read these tables. Idempotent: a second run changes nothing, so rights_version is
// bumped only when a profile really changed.
import pg from 'pg';
import { SYSTEM_USER_ID } from '../actor';
import { newId } from '../ids';
import { INTERFACES } from '../interfaces/registry';
import { MASTER_LISTS } from '../masterdata/lists';
import { CORE_PROCESSORS } from '../processors/core';
import {
  RETENTION_CATEGORIES,
  STARTER_AREA_TYPES,
  STARTER_DOCUMENT_TYPES,
  STARTER_PERSONNEL_TYPES,
  STARTER_PRESENCE_STATUSES,
  STARTER_SHIFT_MODELS,
  STARTER_WORKING_TIME_MODELS,
} from '../files/catalogue';
import { EVENT_TYPES, NOTIFICATION_GROUPS } from '../notifications/events';
import { CATALOGUE, PROTECTED_FIELDS } from './catalogue';
import { SEEDED_CUSTOM_ROLES, STANDARD_ROLES, type RoleDef } from './catalogue/roles';
import type { Profile, RecordScope } from './catalogue/types';

/** Spec §3.2, p. 5: the client's own replacement text for a hidden salary. Configuration, not code:
 * the Super Admin changes it on SA-05; the seed only creates it when it is missing. */
const SALARY_MASK_TEXT = 'Ditt jeht Dir janüscht an 🫵☠️';

export interface SeedResult {
  permissions: number;
  protectedFields: number;
  roles: number;
  rolePermissionsChanged: number;
  /** Hand-given sensitive rights without an end date: they no longer count (R-17) and must be given again. */
  openEndedSensitiveGrants: number;
}

function profilePermissions(profile: Profile): Map<string, RecordScope> {
  const result = new Map<string, RecordScope>();
  for (const permission of CATALOGUE) {
    const scope = permission.defaults[profile];
    if (scope) result.set(permission.key, scope);
  }
  return result;
}

function rolePermissions(role: RoleDef): Map<string, RecordScope> {
  const base = profilePermissions(role.profile ?? role.basedOn ?? 'AST');
  for (const [key, scope] of Object.entries(role.extra ?? {})) base.set(key, scope);
  return base;
}

export async function seedCatalogue(ownerUrl: string): Promise<SeedResult> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  let rolePermissionsChanged = 0;
  let openEndedSensitiveGrants = 0;
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.scope', 'system', true)`);

    // ── permissions ────────────────────────────────────────────────────────
    for (const p of CATALOGUE) {
      await client.query(
        `INSERT INTO permissions (key, module, description, sensitive, central_only, scope_kind, allowed_record_scopes, requires, self_approval_forbidden)
         VALUES ($1, $2::module_key, $3, $4, $5, $6::permission_scope_kind, $7::record_scope[], $8, $9)
         ON CONFLICT (key) DO UPDATE SET module = EXCLUDED.module, description = permissions.description || EXCLUDED.description,
           sensitive = EXCLUDED.sensitive, central_only = EXCLUDED.central_only, scope_kind = EXCLUDED.scope_kind,
           allowed_record_scopes = EXCLUDED.allowed_record_scopes, requires = EXCLUDED.requires,
           self_approval_forbidden = EXCLUDED.self_approval_forbidden, updated_at = now()
         WHERE (permissions.module, permissions.sensitive, permissions.central_only, permissions.scope_kind, permissions.allowed_record_scopes,
                permissions.requires, permissions.self_approval_forbidden, permissions.description->>'en')
           IS DISTINCT FROM (EXCLUDED.module, EXCLUDED.sensitive, EXCLUDED.central_only, EXCLUDED.scope_kind, EXCLUDED.allowed_record_scopes,
                EXCLUDED.requires, EXCLUDED.self_approval_forbidden, EXCLUDED.description->>'en')`,
        [
          p.key,
          p.module,
          JSON.stringify({ en: p.meaning }),
          p.sensitive,
          p.centralOnly,
          p.scopeKind,
          [...p.allowedRecordScopes],
          [...p.requires],
          p.selfApprovalForbidden,
        ],
      );
    }
    const keys: string[] = CATALOGUE.map((p) => p.key);

    // ── roles ──────────────────────────────────────────────────────────────
    const roleIds = new Map<string, string>();
    for (const role of [...STANDARD_ROLES, ...SEEDED_CUSTOM_ROLES]) {
      const standard = role.profile !== null;
      const inserted = await client.query<{ id: string; created: boolean }>(
        `INSERT INTO roles (id, key, name, kind, profile, allowed_account_kinds, allows_group_scopes)
         VALUES ($1, $2, $3, $4::role_kind, $5::role_profile, $6::user_kind[], $7)
         ON CONFLICT (key) DO UPDATE SET name = CASE WHEN $8 THEN EXCLUDED.name ELSE roles.name END,
           allowed_account_kinds = CASE WHEN $8 THEN EXCLUDED.allowed_account_kinds ELSE roles.allowed_account_kinds END,
           allows_group_scopes = CASE WHEN $8 THEN EXCLUDED.allows_group_scopes ELSE roles.allows_group_scopes END
         RETURNING id, (xmax = 0) AS created`,
        [
          newId(),
          role.key,
          JSON.stringify(role.name),
          standard ? 'STANDARD' : 'CUSTOM',
          role.profile,
          [...role.allowedAccountKinds],
          role.allowsGroupScopes,
          standard,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error(`role ${role.key} was not written`);
      roleIds.set(role.key, row.id);

      // Standard roles follow the catalogue on every deploy; a seeded custom role gets its rights once.
      if (!standard && !row.created) continue;
      const wanted = rolePermissions(role);
      const existing = await client.query<{ permission_key: string; record_scope: RecordScope }>(
        'SELECT permission_key, record_scope FROM role_permissions WHERE role_id = $1',
        [row.id],
      );
      const have = new Map(existing.rows.map((r) => [r.permission_key, r.record_scope]));
      for (const [key, scope] of wanted) {
        if (have.get(key) === scope) continue;
        await client.query(
          `INSERT INTO role_permissions (role_id, permission_key, record_scope) VALUES ($1, $2, $3::record_scope)
           ON CONFLICT (role_id, permission_key) DO UPDATE SET record_scope = EXCLUDED.record_scope`,
          [row.id, key, scope],
        );
        rolePermissionsChanged += 1;
      }
      for (const key of have.keys()) {
        if (wanted.has(key)) continue;
        await client.query('DELETE FROM role_permissions WHERE role_id = $1 AND permission_key = $2', [row.id, key]);
        rolePermissionsChanged += 1;
      }
    }
    for (const role of SEEDED_CUSTOM_ROLES) {
      if (!role.basedOn) continue;
      await client.query('UPDATE roles SET based_on_role_id = $1 WHERE key = $2 AND based_on_role_id IS NULL', [
        roleIds.get(role.basedOn),
        role.key,
      ]);
    }

    // ── protected fields ───────────────────────────────────────────────────
    for (const f of PROTECTED_FIELDS) {
      const revealKeys = f.reveal.kind === 'PERMISSIONS' ? [...f.reveal.allOf] : [];
      const missing = revealKeys.filter((key) => !keys.includes(key));
      if (missing.length) throw new Error(`protected field ${f.key} names unknown permissions: ${missing.join(', ')}`);
      await client.query(
        `INSERT INTO protected_fields (key, entity_name, field_paths, category, reveal_kind, reveal_permission_keys, reveal_record_scope,
           edit_permission_key, self_visible, mask_style, log_access, description)
         VALUES ($1, $2, $3, $4::field_category, $5::reveal_kind, $6, $7::record_scope, $8, $9, $10::mask_style, $11, $12)
         ON CONFLICT (key) DO UPDATE SET entity_name = EXCLUDED.entity_name, field_paths = EXCLUDED.field_paths, category = EXCLUDED.category,
           reveal_kind = EXCLUDED.reveal_kind, reveal_permission_keys = EXCLUDED.reveal_permission_keys,
           reveal_record_scope = EXCLUDED.reveal_record_scope, edit_permission_key = EXCLUDED.edit_permission_key,
           self_visible = EXCLUDED.self_visible, mask_style = EXCLUDED.mask_style, log_access = EXCLUDED.log_access,
           description = protected_fields.description || EXCLUDED.description, updated_at = now()`,
        [
          f.key,
          f.entityName,
          [...f.fieldPaths],
          f.category,
          f.reveal.kind,
          revealKeys,
          f.reveal.kind === 'PERMISSIONS' ? (f.reveal.recordScope ?? null) : null,
          f.editPermissionKey,
          f.selfVisible,
          f.maskStyle,
          f.logAccess,
          JSON.stringify({ en: f.meaning }),
        ],
      );
    }

    // ── removed keys ───────────────────────────────────────────────────────
    // A key that left the catalogue is deleted. If a grant still refers to it, the foreign key stops
    // the deploy: decide what happens to those grants first.
    await client.query('DELETE FROM role_permissions WHERE NOT (permission_key = ANY ($1))', [keys]);
    await client.query('DELETE FROM protected_fields WHERE NOT (key = ANY ($1))', [PROTECTED_FIELDS.map((f) => f.key)]);
    await client.query('DELETE FROM permissions WHERE NOT (key = ANY ($1))', [keys]);

    // ── central salary mask text (created once) ────────────────────────────
    await client.query(
      `INSERT INTO field_mask_rules (id, field_key, unit_id, replacement_text, set_by_id)
       SELECT $1, 'hr.employee.salary', NULL, $2, $3
       WHERE NOT EXISTS (SELECT 1 FROM field_mask_rules WHERE field_key = 'hr.employee.salary' AND unit_id IS NULL)`,
      [newId(), JSON.stringify({ de: SALARY_MASK_TEXT, en: SALARY_MASK_TEXT }), SYSTEM_USER_ID],
    );

    // A right that became sensitive in this release: grants of it without an end date stop counting.
    const stranded = await client.query(
      `SELECT count(*)::int AS n FROM permission_overrides o JOIN permissions p ON p.key = o.permission_key
       WHERE p.sensitive AND o.effect = 'GRANT' AND o.source = 'MANUAL' AND o.valid_to IS NULL AND o.revoked_at IS NULL`,
    );
    openEndedSensitiveGrants = (stranded.rows[0] as { n: number } | undefined)?.n ?? 0;

    // ── retention categories (platform/files/catalogue.ts; slice 2c) ─────────
    for (const [index, category] of RETENTION_CATEGORIES.entries()) {
      await client.query(
        `INSERT INTO retention_categories (key, label, anchor, action, sort_order)
         VALUES ($1, $2::jsonb, $3::retention_anchor, $4::retention_action, $5)
         ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, anchor = EXCLUDED.anchor, action = EXCLUDED.action,
           sort_order = EXCLUDED.sort_order`,
        [category.key, JSON.stringify(category.label), category.anchor, category.action, (index + 1) * 10],
      );
    }

    // ── master lists (platform/masterdata/lists.ts): the catalogue of governed lists ──
    for (const [index, list] of MASTER_LISTS.entries()) {
      await client.query(
        `INSERT INTO master_lists (list_key, label, module, storage, allows_local, review_local, sort_order)
         VALUES ($1, $2::jsonb, $3, $4::master_list_storage, $5, $6, $7)
         ON CONFLICT (list_key) DO UPDATE SET label = EXCLUDED.label, module = EXCLUDED.module, storage = EXCLUDED.storage,
           allows_local = EXCLUDED.allows_local, review_local = EXCLUDED.review_local, sort_order = EXCLUDED.sort_order`,
        [list.key, JSON.stringify(list.label), list.module, list.storage, list.allowsLocal, list.reviewLocal, (index + 1) * 10],
      );
    }

    // ── core processors (slice 2h, D-4): the three services the portal needs to run, once each; the
    //    Super Admin fills in the provider and the documents on SA-28 ──
    for (const processor of CORE_PROCESSORS) {
      await client.query(
        `INSERT INTO processors (id, name, kind, purpose, data_categories, core_key)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (core_key) DO NOTHING`,
        [newId(), processor.name, processor.kind, processor.purpose, processor.dataCategories, processor.coreKey],
      );
    }

    // ── interface connections (slice 2h, IF-1): one row per interface of the list in code; what the
    //    list says about it (core, sends personal data) is kept in step, its state is left alone ──
    for (const entry of INTERFACES) {
      await client.query(
        `INSERT INTO interface_connections (id, interface_key, unit_id, core, sends_personal_data, processor_id)
         VALUES ($1, $2, NULL, $3, $4, (SELECT id FROM processors WHERE core_key = $5))
         ON CONFLICT (interface_key, coalesce(unit_id, '00000000-0000-0000-0000-000000000000'::uuid))
         DO UPDATE SET core = EXCLUDED.core, sends_personal_data = EXCLUDED.sends_personal_data,
           processor_id = coalesce(interface_connections.processor_id, EXCLUDED.processor_id)`,
        [newId(), entry.key, entry.core, entry.sendsPersonalData, entry.processorCoreKey],
      );
    }

    // ── starter document types (slice 2c), once: only while the list has no values ──
    const typed = await client.query(`SELECT count(*)::int AS n FROM master_values WHERE list_key = 'document-type'`);
    if ((typed.rows[0] as { n: number } | undefined)?.n === 0) {
      for (const [index, type] of STARTER_DOCUMENT_TYPES.entries()) {
        const id = newId();
        await client.query(
          `INSERT INTO master_values (id, list_key, unit_id, code, label, labels, is_local, review_status, sort_order, created_by_id, updated_by_id)
           VALUES ($1, 'document-type', NULL, $2, $3, $4::jsonb, false, 'NOT_REQUIRED', $5, $6, $6)`,
          [id, type.code, type.de, JSON.stringify({ en: type.en }), (index + 1) * 10, SYSTEM_USER_ID],
        );
        await client.query(`INSERT INTO document_types (value_id, validity_date_mode, retention_category_key) VALUES ($1, 'NONE', $2)`, [
          id,
          type.retentionCategory,
        ]);
      }
    }

    // ── the personnel file's document types (step 3, part 2), each once, by its code or its name ──
    for (const [index, type] of STARTER_PERSONNEL_TYPES.entries()) {
      const there = await client.query(`SELECT 1 FROM master_values WHERE list_key = 'document-type' AND unit_id IS NULL AND code = $1`, [
        type.code,
      ]);
      if (there.rowCount) continue;
      // Review 05, F-40: a central value of the same name made by hand before is the type: it becomes a
      // personnel type (its other rules stay), and "Abmahnung" is marked disciplinary, so no second value of
      // the same name is tried and the warnings filed under it are protected.
      const named = await client.query<{ id: string }>(
        `SELECT id FROM master_values WHERE list_key = 'document-type' AND unit_id IS NULL AND lower(label) = lower($1) LIMIT 1`,
        [type.de],
      );
      const existing = named.rows[0];
      if (existing) {
        // Review 06, F-16: the portal finds a personnel type by its code (the payroll office's certificate
        // above all), so the value found by its name takes the type's code.
        await client.query(
          `UPDATE master_values SET code = $2 WHERE id = $1 AND NOT EXISTS (
             SELECT 1 FROM master_values WHERE list_key = 'document-type' AND unit_id IS NULL AND code = $2)`,
          [existing.id, type.code],
        );
        await client.query(
          `INSERT INTO document_types (value_id, validity_date_mode, retention_category_key, personnel, sensitivity, required_at_onboarding)
           VALUES ($1, $2::validity_date_mode, 'personnel-file', true, $3::document_sensitivity, $4)
           ON CONFLICT (value_id) DO UPDATE SET personnel = true,
             sensitivity = CASE WHEN $3::document_sensitivity = 'DISCIPLINARY' THEN 'DISCIPLINARY'::document_sensitivity ELSE document_types.sensitivity END`,
          [existing.id, type.validity, type.sensitivity, type.requiredAtOnboarding],
        );
        continue;
      }
      const id = newId();
      await client.query(
        `INSERT INTO master_values (id, list_key, unit_id, code, label, labels, is_local, review_status, sort_order, created_by_id, updated_by_id)
         VALUES ($1, 'document-type', NULL, $2, $3, $4::jsonb, false, 'NOT_REQUIRED', $5, $6, $6)`,
        [id, type.code, type.de, JSON.stringify({ en: type.en }), 500 + (index + 1) * 10, SYSTEM_USER_ID],
      );
      await client.query(
        `INSERT INTO document_types (value_id, validity_date_mode, retention_category_key, personnel, sensitivity, required_at_onboarding)
         VALUES ($1, $2::validity_date_mode, 'personnel-file', true, $3::document_sensitivity, $4)`,
        [id, type.validity, type.sensitivity, type.requiredAtOnboarding],
      );
    }

    // ── starter area types (step 4), once: only while the list has no values ──
    const areas = await client.query(`SELECT count(*)::int AS n FROM master_values WHERE list_key = 'area-type'`);
    if ((areas.rows[0] as { n: number } | undefined)?.n === 0) {
      for (const [index, type] of STARTER_AREA_TYPES.entries()) {
        await client.query(
          `INSERT INTO master_values (id, list_key, unit_id, code, label, labels, is_local, review_status, sort_order, created_by_id, updated_by_id)
           VALUES ($1, 'area-type', NULL, $2, $3, $4::jsonb, false, 'NOT_REQUIRED', $5, $6, $6)`,
          [newId(), type.code, type.de, JSON.stringify({ en: type.en }), (index + 1) * 10, SYSTEM_USER_ID],
        );
      }
    }

    // ── starter working-time models (step 3, part 1), once: only while the list has no values ──
    const models = await client.query(`SELECT count(*)::int AS n FROM master_values WHERE list_key = 'working-time-model'`);
    if ((models.rows[0] as { n: number } | undefined)?.n === 0) {
      for (const [index, model] of STARTER_WORKING_TIME_MODELS.entries()) {
        const id = newId();
        await client.query(
          `INSERT INTO master_values (id, list_key, unit_id, code, label, labels, is_local, review_status, sort_order, created_by_id, updated_by_id)
           VALUES ($1, 'working-time-model', NULL, $2, $3, $4::jsonb, false, 'NOT_REQUIRED', $5, $6, $6)`,
          [id, model.code, model.de, JSON.stringify({ en: model.en }), (index + 1) * 10, SYSTEM_USER_ID],
        );
        await client.query(
          `INSERT INTO working_time_models (value_id, weekly_minutes, workdays_per_week, default_annual_leave_days) VALUES ($1, $2, $3, $4)`,
          [id, model.weeklyMinutes, model.workdays, model.leaveDays],
        );
      }
    }

    // Build step 5: the starter shift models, written once (decision 9); hotels adapt them on ADM-05.
    const shiftModels = await client.query(`SELECT count(*)::int AS n FROM master_values WHERE list_key = 'shift-model'`);
    if ((shiftModels.rows[0] as { n: number } | undefined)?.n === 0) {
      for (const [index, model] of STARTER_SHIFT_MODELS.entries()) {
        const id = newId();
        await client.query(
          `INSERT INTO master_values (id, list_key, unit_id, code, label, labels, is_local, review_status, sort_order, created_by_id, updated_by_id)
           VALUES ($1, 'shift-model', NULL, $2, $3, $4::jsonb, false, 'NOT_REQUIRED', $5, $6, $6)`,
          [id, model.code, model.de, JSON.stringify({ en: model.en }), (index + 1) * 10, SYSTEM_USER_ID],
        );
        await client.query(`INSERT INTO shift_models (value_id, start_time, end_time, colour) VALUES ($1, $2, $3, $4)`, [
          id,
          model.startTime,
          model.endTime,
          model.colour,
        ]);
      }
    }

    // Build step 6, part 2: the starter temporary statuses, written once; hotels add their own on ADM-79.
    const presenceStatuses = await client.query(`SELECT count(*)::int AS n FROM master_values WHERE list_key = 'presence-status'`);
    if ((presenceStatuses.rows[0] as { n: number } | undefined)?.n === 0) {
      for (const [index, status] of STARTER_PRESENCE_STATUSES.entries()) {
        await client.query(
          `INSERT INTO master_values (id, list_key, unit_id, code, label, labels, is_local, review_status, sort_order, created_by_id, updated_by_id)
           VALUES ($1, 'presence-status', NULL, $2, $3, $4::jsonb, false, 'NOT_REQUIRED', $5, $6, $6)`,
          [newId(), status.code, status.de, JSON.stringify({ en: status.en }), (index + 1) * 10, SYSTEM_USER_ID],
        );
      }
    }

    // ── notification event types (platform/notifications/events.ts) ──
    for (const [index, event] of EVENT_TYPES.entries()) {
      await client.query(
        `INSERT INTO notification_event_types (key, group_key, module, mandatory, breaks_quiet_hours, push_kind, email_offices, sort_order)
         VALUES ($1, $2, $3::module_key, $4, $5, $6::notification_push_kind, $7, $8)
         ON CONFLICT (key) DO UPDATE SET group_key = EXCLUDED.group_key, module = EXCLUDED.module, mandatory = EXCLUDED.mandatory,
           breaks_quiet_hours = EXCLUDED.breaks_quiet_hours, push_kind = EXCLUDED.push_kind, email_offices = EXCLUDED.email_offices,
           sort_order = EXCLUDED.sort_order`,
        [
          event.key,
          event.group,
          event.module,
          NOTIFICATION_GROUPS[event.group].mandatory,
          event.breaksQuietHours,
          event.pushKind,
          event.emailOffices,
          (index + 1) * 10,
        ],
      );
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
  return {
    permissions: CATALOGUE.length,
    protectedFields: PROTECTED_FIELDS.length,
    roles: STANDARD_ROLES.length + SEEDED_CUSTOM_ROLES.length,
    rolePermissionsChanged,
    openEndedSensitiveGrants,
  };
}
