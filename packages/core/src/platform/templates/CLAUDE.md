# platform/templates: task and checklist templates (slice 2e part 1, from 27 Nov 2026)

Plan: `../../../../../../docs/plans/shared-services-2e.md` (rules TP-1 to TP-6; decisions D-2 to D-4). Screen: SA-09 Templates, a tab of "Master data" (`/settings/templates`, central) and of "Hotel settings" (`/admin/templates`, a hotel's own). Flow: `docs/flows/11-tasks-and-approvals.md`.

## What it is

`templates.service.ts`: `listTemplates` (who keeps central ones sees all; a hotel director the central ones and his hotels' own), `getTemplate` (with a version), `createTemplate` (under the id the page made), `updateTemplate` (name, lock; new content is a new version with a note; the same content again is no version), `copyTemplate` (a hotel copies an adjustable central template as its own; the copy names its source), `setTemplateActive`, `usableTemplates(tx, unitId, kind)` (for "New task": the active central ones and the hotel's own, with the current version's content), `checkContent` (the content of a kind, checked).

Kinds in this slice: `TASK` and `CHECKLIST` (D-2). Use: `LOCKED` (hotels use it as it is), `ADJUSTABLE` (hotels may also copy it), `LOCAL` (a hotel's own) (D-3). Content (JSON in `template_versions.content`): title, description, `reviewRequired`, `proofRequired`, `compliance`; a checklist also `items` (label, kind `CHECK` / `PASS_FAIL` / `NUMBER` / `TEXT`, `photoRequired`, `target` for a number), 1 to `tasks.checklist.maxItems` (100).

Rights: `admin.templates_central` (group) for central templates, `admin.templates_local` in the hotel for its own and for copies. No new right.

## Tables and their protection

`templates`: central (no hotel) or a hotel's; read by everyone for the central ones and the reader's hotels, written at group level for central ones and in the hotel for its own (row-level security as master data); a name once per kind and hotel (`templates_name_once`, case and spaces ignored); a check that only central templates are locked or adjustable and only a hotel's are copies; never deleted. `template_versions`: append-only (trigger `app.template_versions_append_only`, `TEMPLATE_VERSION_LOCKED`; no update or delete grant). What a task is made from is the version; a later change never reaches it (PLAT-64).

## Rules

| Rule | Where | Error |
|---|---|---|
| TP-1: central with the central right, a hotel's with the hotel right | `createTemplate`, `keeps` | `PERMISSION_DENIED` 403 |
| TP-2: task and checklist; a name once per kind and hotel | `createTemplate`, index | `VALIDATION_ERROR` 400, `DUPLICATE` 409 |
| TP-3: locked is used as it is; adjustable can be copied by a hotel | `copyTemplate` | `TEMPLATE_LOCKED` 409 |
| TP-4: new content is a new version; the old one never changes | `updateTemplate`, trigger | `VERSION_CONFLICT` 409 |
| TP-5: deactivated, not offered; reactivated | `setTemplateActive` | `INVALID_STATE` 409 |
| TP-6: a checklist has 1 to `tasks.checklist.maxItems` items | `checkContent` | `VALIDATION_ERROR` 400 (field `content.…`) |

## Tests

`packages/core/tests/templates.test.ts`; `apps/web/e2e/templates.spec.ts`.
