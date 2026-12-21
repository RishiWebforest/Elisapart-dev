// The client demo (docs/plans/gastromatic-demo.md): its invented people have the shape of the client's
// GastroMatic export (counts only), and the hotel's part runs through the real services. The test reads no
// export either; the counts below are the ones written in docs/gastromatic-data-takeover.md.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAuthContext, clearGrantCache, disconnectDb, normalIban } from '../src';
import { unitsWhere } from '../src/platform/rights/engine/authorize';
import { stopSenderBoss } from '../src/platform/jobs';
import { CLIENT_MODELS, CLIENT_PEOPLE, clientIban, seedClientHotel } from '../scripts/demo-client-data';
import { assignRole, createUnit, createUser, dayFromToday, system } from './helpers';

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
          tx.approvalRequest.count({
            where: { unitId: hotel, status: 'FOR_APPROVAL', requestedById: { not: admin.userId }, source: { not: 'time.correction' } },
          }),
        ),
      ).toBe(2);
      expect(result.locations).toBe(27);
      expect(await system((tx) => tx.location.count({ where: { unitId: hotel } }))).toBe(27);
      expect(await system((tx) => tx.locationNote.count({ where: { unitId: hotel, pinned: true } }))).toBe(1);
      expect(await system((tx) => tx.template.count({ where: { name: { endsWith: suffix } } }))).toBe(2);
      // Build step 5: the roster, two published weeks, one change waiting, a draft with a head's comment.
      // Step 6, part 3: last week too, published before it began, for the time clock's demo week.
      expect(await system((tx) => tx.rosterVersion.count({ where: { unitId: hotel } }))).toBe(4);
      expect(
        await system((tx) => tx.shiftChange.count({ where: { unitId: hotel, requiresAcknowledgment: true, acknowledgedAt: null } })),
      ).toBe(1);
      expect(await system((tx) => tx.rosterDraftComment.count({ where: { unitId: hotel } }))).toBe(1);
      // Step 6, part 3 (decision 7): a reception phone, a PIN for each of the seven on the roster, the past week clocked
      // through the clock's writer (one late start), a forgotten pause's automatic correction and Svenja's request, both
      // open in My Approvals; Agnieszka decides her department's (DH-04).
      expect(result.pins).toHaveLength(7);
      expect(await system((tx) => tx.kioskDevice.count({ where: { unitId: hotel, status: 'ACTIVE' } }))).toBe(1);
      const sessions = await system(
        (tx) =>
          tx.$queryRaw<{ late: number; open: number; closed: number }[]>`
          SELECT count(*) FILTER (WHERE late_beyond_tolerance)::int AS late, count(*) FILTER (WHERE end_at IS NULL)::int AS open,
                 count(*) FILTER (WHERE end_at IS NOT NULL)::int AS closed
          FROM time_record_current WHERE unit_id = ${hotel}::uuid AND work_date < current_date`,
      );
      expect(sessions[0]?.late).toBeGreaterThanOrEqual(1);
      expect(sessions[0]?.open).toBe(0);
      expect(sessions[0]?.closed).toBeGreaterThanOrEqual(20);
      const corrections = await system((tx) =>
        tx.correctionRequest.findMany({ where: { unitId: hotel }, select: { origin: true, state: true } }),
      );
      expect(corrections.map((c) => `${c.origin} ${c.state}`).sort()).toEqual(['EMPLOYEE PENDING', 'SYSTEM_FORGOTTEN_PAUSE PENDING']);
      expect(
        await system((tx) => tx.approvalRequest.count({ where: { unitId: hotel, status: 'FOR_APPROVAL', source: 'time.correction' } })),
      ).toBe(2);
      // Part 4 (slice 4e): Heiligabend as the hotel's half day, Svenja allowed to clock from home, and a clock-in of today
      // that came as an offline sending stays "bitte prüfen" (when a shift of today began within the phone's limit).
      const holidays = await system((tx) => tx.publicHoliday.findMany({ where: { unitId: hotel }, select: { name: true, halfDay: true } }));
      expect(holidays).toEqual([{ name: 'Heiligabend', halfDay: true }]);
      const svenja = await system((tx) =>
        tx.user.findFirstOrThrow({
          where: { employee: { firstName: 'Svenja', assignments: { some: { unitId: hotel } } } },
          select: { id: true },
        }),
      );
      clearGrantCache();
      expect(unitsWhere(await buildAuthContext(svenja.id), 'time.clock_home_office').unitIds).toContain(hotel);
      const sendings = await system((tx) =>
        tx.kioskSyncBatch.findMany({ where: { unitId: hotel }, select: { appliedCount: true, reviewedAt: true } }),
      );
      expect(sendings.every((b) => b.appliedCount === 1 && b.reviewedAt === null)).toBe(true);
      expect(sendings.length).toBe(result.offline ? 1 : 0);
      // Review 09 fixes, part 5 (F-13): Roster & Time went live through the go-live service (review 08, F-10): both
      // modules in production, approved for today with the demo's note, and the approval's history line.
      const live = await system((tx) =>
        tx.unitModule.findMany({ where: { unitId: hotel, module: { in: ['roster', 'time'] } }, select: { module: true, stage: true } }),
      );
      const approvals = await system((tx) =>
        tx.goLiveRecord.findMany({
          where: { unitId: hotel, module: { in: ['roster', 'time'] } },
          select: { module: true, effectiveDate: true, note: true },
        }),
      );
      const history = await system((tx) =>
        tx.auditEntry.findMany({ where: { unitId: hotel, entityType: 'GoLiveRecord', action: 'APPROVE' }, select: { changes: true } }),
      );
      const rowsApproved = history.flatMap((entry) =>
        (entry.changes as { field: string; new: unknown }[]).filter((change) => change.field === 'row').map((change) => change.new),
      );
      expect({
        stages: Object.fromEntries(live.map((row) => [row.module, row.stage])),
        approvals: approvals.map((row) => `${row.module} ${row.effectiveDate.toISOString().slice(0, 10)} ${row.note}`).sort(),
        historyLine: rowsApproved.includes('roster-time'),
      }).toEqual({
        stages: { roster: 'PRODUCTION', time: 'PRODUCTION' },
        approvals: [`roster ${dayFromToday(0)} Vorführung: Dienstplan`, `time ${dayFromToday(0)} Vorführung: Dienstplan`],
        historyLine: true,
      });
    });
  });
});
