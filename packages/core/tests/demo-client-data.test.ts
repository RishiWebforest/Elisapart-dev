// The client demo (docs/plans/gastromatic-demo.md): its invented people have the shape of the client's
// GastroMatic export (counts only), and the hotel's part runs through the real services. The test reads no
// export either; the counts below are the ones written in docs/gastromatic-data-takeover.md.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearGrantCache, disconnectDb, normalIban } from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { CLIENT_MODELS, CLIENT_PEOPLE, clientIban, seedClientHotel } from '../scripts/demo-client-data';
import { assignRole, createUnit, createUser, system } from './helpers';

const count = <T>(items: readonly T[], key: (item: T) => string) =>
  items.reduce<Record<string, number>>((all, item) => ({ ...all, [key(item)]: (all[key(item)] ?? 0) + 1 }), {});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('the client demo: invented people shaped like the export', () => {
  it('has the export counts: 16 current people, the roles, the hour patterns, the leave, salaries and bank details', () => {
    expect(CLIENT_PEOPLE).toHaveLength(16);
    expect(count(CLIENT_PEOPLE, (p) => (p.as === 'HEAD' ? 'EMP' : p.as))).toEqual({ OWNER: 1, LA: 1, EMP: 14 });
    expect(count(CLIENT_PEOPLE, (p) => p.model ?? 'none')).toEqual({ '40/5': 12, '36/6': 1, '48/6': 1, '48/5': 1, none: 1 });
    expect(
      count(
        CLIENT_PEOPLE.filter((p) => p.model === '40/5'),
        (p) => String(p.leave),
      ),
    ).toEqual({ 25: 7, 28: 3, 30: 2 });
    expect(CLIENT_PEOPLE.filter((p) => p.salaryEuros !== null)).toHaveLength(14);
    expect(CLIENT_PEOPLE.filter((p) => p.model !== null)).toHaveLength(15);
    for (const [key, model] of Object.entries(CLIENT_MODELS)) {
      const [hours, days] = key.split('/').map(Number);
      expect(model.weeklyMinutes / 60, key).toBe(hours);
      expect(model.workdaysPerWeek, key).toBe(days);
    }
    for (let n = 4001; n <= 4016; n += 1) expect(normalIban(clientIban(n))).toBe(clientIban(n));
  });

  describe('the hotel part through the services', () => {
    let hotel: string;
    let admin: { userId: string; email: string };
    beforeAll(async () => {
      hotel = await createUnit('RDC');
      const id = await createUser();
      await assignRole(id, 'SA');
      clearGrantCache();
      admin = { userId: id, email: (await system((tx) => tx.user.findUniqueOrThrow({ where: { id }, select: { email: true } }))).email };
    });

    it('makes every person with a department and a function, the newcomer still in onboarding, heads, a representation and the roster', async () => {
      const suffix = `T${Date.now().toString(36).slice(-4)}`.toUpperCase();
      const result = await seedClientHotel(admin, hotel, { suffix });
      expect(result.employees).toBe(16);
      const rows = await system((tx) =>
        tx.employee.findMany({
          where: { assignments: { some: { unitId: hotel } } },
          select: {
            lifecycleStatus: true,
            assignments: { select: { unitDepartmentId: true, functionValueId: true } },
            terms: { select: { id: true } },
            salaries: { select: { id: true } },
            bankAccounts: { select: { id: true } },
          },
        }),
      );
      expect(rows).toHaveLength(16);
      expect(rows.every((row) => row.assignments.every((a) => a.unitDepartmentId && a.functionValueId))).toBe(true);
      expect(rows.filter((row) => row.terms.length > 0)).toHaveLength(15);
      expect(rows.filter((row) => row.salaries.length > 0)).toHaveLength(14);
      expect(rows.filter((row) => row.bankAccounts.length > 0)).toHaveLength(15);
      expect(rows.filter((row) => row.lifecycleStatus === 'ONBOARDING')).toHaveLength(1);
      const heads = await system((tx) => tx.departmentHead.count({ where: { unitId: hotel } }));
      expect(heads).toBe(4);
      const representations = await system((tx) => tx.representation.count({ where: { unitId: hotel, status: 'ACTIVE' } }));
      expect(representations).toBe(1);
      expect(result.tasks).toBe(15);
      // 4 Dec 2026, for showing everything as the owner: tasks in every state, two list values waiting in
      // "My approvals", the apartments and areas with a pinned note, and two templates.
      const states = await system((tx) => tx.task.groupBy({ by: ['status'], where: { unitId: hotel }, _count: true }));
      expect(Object.fromEntries(states.map((row) => [row.status, row._count]))).toEqual({
        OPEN: 10,
        IN_PROGRESS: 2,
        FOR_REVIEW: 1,
        COMPLETED: 1,
        CANCELLED: 1,
      });
      expect(await system((tx) => tx.task.count({ where: { unitId: hotel, templateId: { not: null } } }))).toBe(1);
      expect(
        await system((tx) =>
          tx.approvalRequest.count({ where: { unitId: hotel, status: 'FOR_APPROVAL', requestedById: { not: admin.userId } } }),
        ),
      ).toBe(2);
      expect(result.locations).toBe(27);
      expect(await system((tx) => tx.location.count({ where: { unitId: hotel } }))).toBe(27);
      expect(await system((tx) => tx.locationNote.count({ where: { unitId: hotel, pinned: true } }))).toBe(1);
      expect(await system((tx) => tx.template.count({ where: { name: { endsWith: suffix } } }))).toBe(2);
      // Build step 5: the roster, two published weeks, one change waiting, a draft with a head's comment.
      expect(await system((tx) => tx.rosterVersion.count({ where: { unitId: hotel } }))).toBe(3);
      expect(
        await system((tx) => tx.shiftChange.count({ where: { unitId: hotel, requiresAcknowledgment: true, acknowledgedAt: null } })),
      ).toBe(1);
      expect(await system((tx) => tx.rosterDraftComment.count({ where: { unitId: hotel } }))).toBe(1);
    });
  });
});
