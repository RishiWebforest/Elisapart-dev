// The demos' roster (build step 5, part 3; docs/plans/roster.md): the hotel plans with the roster. This week and the
// next are published; one front-office person's Wednesday next week was changed and published again, so their
// confirmation waits; the week after next is a draft the head of Housekeeping commented on. Used by the demo
// (Jonas, Ayşe) and the client demo (Svenja, Agnieszka). Everything through the services.
import { systemScope, withScope } from '../src/db/scope';
import { buildAuthContext, commentDraft, newId, publishWeeks, saveShift } from '../src';
import { berlinDate } from '../src/platform/dates';

const DAY = 86_400_000;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const mondayOf = (day: string) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
};
const system = <T>(fn: Parameters<typeof withScope<T>>[1]) => withScope(systemScope('demo: roster'), fn);

type Person = { id: string; userId: string | null };

export async function seedDemoRoster(input: {
  unitId: string;
  approvedBy: string;
  planner: string;
  people: { frontOffice: Person[]; housekeeping: Person[]; changed: Person; commenter: Person };
}): Promise<{ weeks: number; shifts: number }> {
  const { unitId, planner } = input;
  // The roster (and the time module it shares a switch with) live in Potsdam, as an approved go-live would.
  await system(async (tx) => {
    for (const module of ['roster', 'time'] as const) {
      const existing = await tx.unitModule.findFirst({ where: { unitId, module }, select: { id: true } });
      const goLive = await tx.goLiveRecord.create({
        data: {
          id: newId(),
          unitId,
          module,
          approvedById: input.approvedBy,
          effectiveDate: new Date('2026-11-01'),
          releaseVersion: 'demo',
        },
      });
      if (existing) await tx.unitModule.update({ where: { id: existing.id }, data: { stage: 'PRODUCTION', currentGoLiveId: goLive.id } });
      else await tx.unitModule.create({ data: { id: newId(), unitId, module, stage: 'PRODUCTION', currentGoLiveId: goLive.id } });
    }
  });
  const model = async (label: string) =>
    (
      await system((tx) =>
        tx.masterValue.findFirstOrThrow({ where: { listKey: 'shift-model', unitId: null, label }, select: { id: true } }),
      )
    ).id;
  const early = await model('Früh');
  const late = await model('Spät');
  const housekeeping = await model('Housekeeping');
  const times: Record<string, [string, string]> = {
    [early]: ['06:30', '14:30'],
    [late]: ['14:00', '22:00'],
    [housekeeping]: ['08:00', '16:00'],
  };
  const ctx = () => buildAuthContext(planner);
  let shifts = 0;
  const plan = async (person: Person, day: string, modelId: string) => {
    const [startTime, endTime] = times[modelId] as [string, string];
    const saved = await saveShift(await ctx(), newId(), {
      unitId,
      employeeId: person.id,
      shiftDate: day,
      startTime,
      endTime,
      endsNextDay: false,
      shiftModelValueId: modelId,
    });
    shifts += 1;
    return saved.shift;
  };
  const publish = async (monday: string) => {
    const week = await system((tx) =>
      tx.rosterWeek.findUniqueOrThrow({ where: { unitId_weekStart: { unitId, weekStart: new Date(`${monday}T00:00:00Z`) } } }),
    );
    await publishWeeks(await ctx(), newId(), { unitId, weeks: [{ weekId: week.id, version: week.version }] });
  };
  // A week: front office alternating early and late Monday to Friday, housekeeping on weekdays.
  const week = async (monday: string) => {
    const made: Record<string, { id: string; version: number }> = {};
    for (let i = 0; i < 5; i += 1) {
      const day = addDays(monday, i);
      for (const [n, person] of input.people.frontOffice.entries()) {
        const shift = await plan(person, day, (n + i) % 2 === 0 ? early : late);
        made[`${person.id}:${i}`] = { id: shift.id, version: shift.version };
      }
      for (const person of input.people.housekeeping) await plan(person, day, housekeeping);
    }
    return made;
  };
  const thisWeek = mondayOf(berlinDate(new Date()));
  const nextWeek = addDays(thisWeek, 7);
  const afterNext = addDays(thisWeek, 14);
  await week(thisWeek);
  await publish(thisWeek);
  const next = await week(nextWeek);
  await publish(nextWeek);
  // One person starts later on Wednesday next week: published again, their confirmation waits (ADM-06, EMP-03).
  const wednesday = next[`${input.people.changed.id}:2`];
  if (wednesday) {
    const [startTime, endTime] = ['10:00', '18:00'];
    await saveShift(await ctx(), wednesday.id, {
      unitId,
      employeeId: input.people.changed.id,
      shiftDate: addDays(nextWeek, 2),
      startTime,
      endTime,
      endsNextDay: false,
      version: wednesday.version,
    });
    await publish(nextWeek);
  }
  await week(afterNext);
  // The head of Housekeeping comments on the draft (DH-02).
  if (input.people.commenter.userId) {
    const department = await system((tx) =>
      tx.departmentHead.findFirstOrThrow({ where: { unitId, employeeId: input.people.commenter.id }, select: { unitDepartmentId: true } }),
    );
    await commentDraft(await buildAuthContext(input.people.commenter.userId), newId(), {
      unitId,
      weekStart: afterNext,
      unitDepartmentId: department.unitDepartmentId,
      body: 'Freitag bitte eine zweite Person für die Abreisen einplanen.',
    });
  }
  return { weeks: 3, shifts };
}
