// The first accounts of an environment (foundation plan B1 "Bootstrap"). There is no screen to
// create the first Super Admin, so a command does it once: Central, the first hotel, and an invited
// Super Admin with a single-use link. Until the new-hotel assistant exists (decision 2), the same
// command adds further hotels. Names and addresses are arguments, never code (PLAT-80).
import { systemScope, withScope } from '../../db/scope';
import { SYSTEM_ACTOR, SYSTEM_USER_ID } from '../../platform/actor';
import { writeAudit } from '../../platform/audit/audit.service';
import { newId } from '../../platform/ids';
import { accountLink, issueAccountToken } from './tokens.service';

export interface BootstrapInput {
  central?: { code: string; name: string };
  hotel?: { code: string; name: string; shortName?: string };
  admin?: { email: string; firstName: string; lastName: string };
}

export interface BootstrapResult {
  centralId?: string;
  hotelId?: string;
  admin?: { userId: string; created: boolean; invitationLink?: string; validUntil?: Date };
  notes: string[];
}

export async function bootstrap(input: BootstrapInput): Promise<BootstrapResult> {
  return withScope(systemScope('bootstrap'), async (tx) => {
    const result: BootstrapResult = { notes: [] };

    const unit = async (type: 'CENTRAL' | 'HOTEL', code: string, name: string, shortName: string) => {
      const existing =
        type === 'CENTRAL' ? await tx.unit.findFirst({ where: { type: 'CENTRAL' } }) : await tx.unit.findUnique({ where: { code } });
      if (existing) {
        result.notes.push(`${type === 'CENTRAL' ? 'Central' : `hotel ${code}`} already exists (${existing.code}); left as it is`);
        return existing.id;
      }
      const id = newId();
      await tx.unit.create({
        data: { id, type, code, name, shortName, status: 'ACTIVE', createdById: SYSTEM_USER_ID, updatedById: SYSTEM_USER_ID },
      });
      // As createHotel does: branding with the group colours; hr and tasks in Test until their go-live (D-2).
      await tx.unitBranding.create({ data: { id: newId(), unitId: id, displayName: name, createdById: SYSTEM_USER_ID } });
      for (const module of ['hr', 'tasks'] as const) {
        await tx.unitModule.create({ data: { id: newId(), unitId: id, module, stage: 'TEST', createdById: SYSTEM_USER_ID } });
      }
      await writeAudit(tx, SYSTEM_ACTOR, {
        unitId: id,
        module: 'admin',
        entityType: 'Unit',
        entityId: id,
        action: 'CREATE',
        changes: [{ field: 'code', old: null, new: code }],
        reason: 'bootstrap',
      });
      return id;
    };
    if (input.central) result.centralId = await unit('CENTRAL', input.central.code, input.central.name, input.central.name);
    if (input.hotel) result.hotelId = await unit('HOTEL', input.hotel.code, input.hotel.name, input.hotel.shortName ?? input.hotel.name);

    if (input.admin) {
      const email = input.admin.email.trim().toLowerCase();
      let user = await tx.user.findUnique({ where: { email } });
      const created = !user;
      if (!user) {
        const displayName = `${input.admin.firstName} ${input.admin.lastName}`;
        user = await tx.user.create({
          data: {
            id: newId(),
            kind: 'INTERNAL',
            email,
            firstName: input.admin.firstName,
            lastName: input.admin.lastName,
            displayName,
            status: 'INVITED',
            invitedAt: new Date(),
            invitedById: SYSTEM_USER_ID,
          },
        });
        const role = await tx.role.findUniqueOrThrow({ where: { key: 'SA' } });
        const assignmentId = newId();
        await tx.roleAssignment.create({
          data: {
            id: assignmentId,
            userId: user.id,
            roleId: role.id,
            scopeType: 'GROUP_WIDE',
            reason: 'First Super Admin (bootstrap)',
            assignedById: SYSTEM_USER_ID,
            source: 'SETUP_ASSISTANT',
          },
        });
        await writeAudit(tx, SYSTEM_ACTOR, {
          unitId: null,
          module: 'admin',
          entityType: 'RoleAssignment',
          entityId: assignmentId,
          root: { entityType: 'User', entityId: user.id },
          action: 'CREATE',
          changes: [{ field: 'role', old: null, new: 'SA (GROUP_WIDE)' }],
          reason: 'bootstrap',
        });
      }
      result.admin = { userId: user.id, created };
      if (user.status === 'INVITED') {
        const token = await issueAccountToken(tx, user.id, 'INVITATION');
        result.admin.invitationLink = accountLink(token.secret);
        result.admin.validUntil = token.expiresAt;
      } else {
        result.notes.push(`${email} is already ${user.status.toLowerCase()}; no invitation link issued`);
      }
    }
    return result;
  });
}
