// The demos' roster (build step 5, part 3; docs/plans/roster.md): the hotel plans with the roster. This week and the
// next are published; one front-office person's Wednesday next week was changed and published again, so their
// confirmation waits; the week after next is a draft the head of Housekeeping commented on. Last week (step 6, part 3)
// was published before it began, so the time clock's demo week has shifts to belong to (`demo-time.ts`). Used by the demo
// (Jonas, Ayşe) and the client demo (Svenja, Agnieszka). Everything through the services. The roster must be usable in the
// hotel already (review 08, F-10): the usual demo's Potsdam has it in pilot, the client demo approves its go-live first.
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
  planner: string;
  people: { frontOffice: Person[]; housekeeping: Person[]; changed: Person; commenter: Person };
}): Promise<{ weeks: number; shifts: number }> {
  const { unitId, planner } = input;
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
  // Last week is planned and published as on the Friday before it (R-6 keeps a week that is over as it was). The
  // demo's accounts have held their roles in the hotel for weeks: their start is dated back, so that Friday finds them.
  const thisWeek = mondayOf(berlinDate(new Date()));
  const lastWeek = addDays(thisWeek, -7);
  await system(
    (tx) =>
      tx.$executeRaw`UPDATE role_assignments SET valid_from = now() - interval '28 days' WHERE scope_unit_id = ${unitId}::uuid AND valid_from > now() - interval '28 days'`,
  );
  let at: Date | undefined;
  const ctx = () => buildAuthContext(planner, at ? { now: at } : {});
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
  const nextWeek = addDays(thisWeek, 7);
  const afterNext = addDays(thisWeek, 14);
  at = new Date(Date.parse(`${addDays(lastWeek, -3)}T09:00:00Z`));
  await week(lastWeek);
  await publish(lastWeek);
  at = undefined;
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
  return { weeks: 4, shifts };
}
