// The client demo (pnpm demo:client-setup; plan docs/plans/gastromatic-demo.md, approved 2 Dec 2026): the
// client's hotel with 16 INVENTED people, shaped like the staff in their GastroMatic export of 1 Dec 2026
// (counts only: 14 employees, an operations manager and the owner; four hour patterns in the export's numbers;
// 25 to 30 days of leave; 14 salaries, 15 bank accounts; one newcomer whose record is nearly empty). No value
// here comes from the export: every name, address, number, salary and IBAN is made up, and this file never
// reads the export. Records are made through the services, as the demo's Super Admin, like `demo-data.ts`; only the
// demo accounts (with their password and active status) and the finished onboarding of the others are written directly
// (review 08, section 8).
import { systemScope, withScope } from '../src/db/scope';
import {
  approveGoLive,
  setModuleRowStage,
  deactivateMasterValue,
  assignRole,
  bootstrap,
  buildAuthContext,
  changeBank,
  changeSalary,
  changeTerms,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  createTask,
  linkAccount,
  newId,
  setDepartmentHead,
  setUnitDepartment,
  setWorkingTimeModelValues,
  startRepresentation,
  type AuthContext,
} from '../src';
import { seedDemoRoster } from './demo-roster';
import { hashPassword } from '../src/modules/auth/crypto';
import { berlinDate } from '../src/platform/dates';

export const CLIENT_DEMO_PASSWORD = 'Elisapart-Demo-2026';
const DOMAIN = 'sommerschloss.example';
const DAY = 86_400_000;
const day = (offset: number) => berlinDate(new Date(Date.now() + offset * DAY));
const system = <T>(fn: Parameters<typeof withScope<T>>[1]) => withScope(systemScope('demo-client-data'), fn);

/** The four hour patterns of the export, as working-time models (weekly hours, workdays, default leave). */
export const CLIENT_MODELS = {
  '40/5': {
    de: 'Vollzeit 40 Std. · 5 Tage',
    en: 'Full time 40 h · 5 days',
    weeklyMinutes: 2400,
    workdaysPerWeek: 5,
    defaultAnnualLeaveDays: 25,
  },
  '36/6': {
    de: 'Teilzeit 36 Std. · 6 Tage',
    en: 'Part time 36 h · 6 days',
    weeklyMinutes: 2160,
    workdaysPerWeek: 6,
    defaultAnnualLeaveDays: 30,
  },
  '48/6': {
    de: 'Vollzeit 48 Std. · 6 Tage',
    en: 'Full time 48 h · 6 days',
    weeklyMinutes: 2880,
    workdaysPerWeek: 6,
    defaultAnnualLeaveDays: 30,
  },
  '48/5': {
    de: 'Vollzeit 48 Std. · 5 Tage',
    en: 'Full time 48 h · 5 days',
    weeklyMinutes: 2880,
    workdaysPerWeek: 5,
    defaultAnnualLeaveDays: 30,
  },
} as const;
export type ClientModel = keyof typeof CLIENT_MODELS;

/** The departments we propose (GastroMatic has none): the existing demo's, for the client to correct. */
export const CLIENT_DEPARTMENTS = [
  ['FO', 'Front Office'],
  ['HK', 'Housekeeping'],
  ['FB', 'Frühstück'],
  ['TECH', 'Technik'],
  ['VERW', 'Verwaltung'],
] as const;
type Department = (typeof CLIENT_DEPARTMENTS)[number][0];

export interface ClientPerson {
  first: string;
  last: string;
  department: Department;
  function: string;
  entry: string;
  /** OWNER: the demo's Super Admin (decision 2); LA: hotel director; HEAD: an employee made head of the department. */
  as: 'OWNER' | 'LA' | 'HEAD' | 'EMP';
  /** null: the newcomer whose record is still nearly empty (no working conditions, salary or bank details yet). */
  model: ClientModel | null;
  leave: 25 | 28 | 30 | null;
  /** Invented round amounts; null where the export had none (the owner, the newcomer). */
  salaryEuros: number | null;
}

/** 16 invented people. The counts follow the export; nothing else does. */
export const CLIENT_PEOPLE: readonly ClientPerson[] = [
  {
    first: 'Konrad',
    last: 'Albers',
    department: 'VERW',
    function: 'Inhaber',
    entry: '2019-04-01',
    as: 'OWNER',
    model: '48/5',
    leave: 30,
    salaryEuros: null,
  },
  {
    first: 'Miriam',
    last: 'Seidel',
    department: 'VERW',
    function: 'Betriebsleitung',
    entry: '2021-02-01',
    as: 'LA',
    model: '48/6',
    leave: 30,
    salaryEuros: 4800,
  },
  {
    first: 'Jan',
    last: 'Pohlmann',
    department: 'FO',
    function: 'Rezeption',
    entry: '2021-06-15',
    as: 'HEAD',
    model: '40/5',
    leave: 28,
    salaryEuros: 3400,
  },
  {
    first: 'Svenja',
    last: 'Rau',
    department: 'FO',
    function: 'Rezeption',
    entry: '2023-03-01',
    as: 'EMP',
    model: '40/5',
    leave: 25,
    salaryEuros: 2700,
  },
  {
    first: 'Ole',
    last: 'Mertens',
    department: 'FO',
    function: 'Nachtrezeption',
    entry: '2024-01-15',
    as: 'EMP',
    model: '40/5',
    leave: 25,
    salaryEuros: 2800,
  },
  {
    first: 'Defne',
    last: 'Yıldız',
    department: 'FO',
    function: 'Rezeption',
    entry: '2025-05-01',
    as: 'EMP',
    model: '36/6',
    leave: 30,
    salaryEuros: 2400,
  },
  {
    first: 'Agnieszka',
    last: 'Wójcik',
    department: 'HK',
    function: 'Housekeeping',
    entry: '2020-09-01',
    as: 'HEAD',
    model: '40/5',
    leave: 30,
    salaryEuros: 3300,
  },
  {
    first: 'Tamara',
    last: 'Kuhn',
    department: 'HK',
    function: 'Housekeeping',
    entry: '2022-04-01',
    as: 'EMP',
    model: '40/5',
    leave: 28,
    salaryEuros: 2600,
  },
  {
    first: 'Rosa',
    last: 'Ferreira',
    department: 'HK',
    function: 'Housekeeping',
    entry: '2023-10-01',
    as: 'EMP',
    model: '40/5',
    leave: 25,
    salaryEuros: 2600,
  },
  {
    first: 'Lukas',
    last: 'Brandl',
    department: 'HK',
    function: 'Wäscherei',
    entry: '2024-07-01',
    as: 'EMP',
    model: '40/5',
    leave: 25,
    salaryEuros: 2550,
  },
  {
    first: 'Henrike',
    last: 'Voss',
    department: 'FB',
    function: 'Frühstücksservice',
    entry: '2021-11-01',
    as: 'HEAD',
    model: '40/5',
    leave: 30,
    salaryEuros: 3200,
  },
  {
    first: 'Emil',
    last: 'Sander',
    department: 'FB',
    function: 'Frühstücksservice',
    entry: '2024-03-01',
    as: 'EMP',
    model: '40/5',
    leave: 25,
    salaryEuros: 2600,
  },
  {
    first: 'Noor',
    last: 'Haddad',
    department: 'FB',
    function: 'Frühstücksservice',
    entry: '2025-08-01',
    as: 'EMP',
    model: '40/5',
    leave: 25,
    salaryEuros: 2550,
  },
  {
    first: 'Viktor',
    last: 'Lange',
    department: 'TECH',
    function: 'Haustechnik',
    entry: '2020-01-15',
    as: 'HEAD',
    model: '40/5',
    leave: 28,
    salaryEuros: 3500,
  },
  {
    first: 'Dario',
    last: 'Kessler',
    department: 'TECH',
    function: 'Haustechnik',
    entry: '2023-06-01',
    as: 'EMP',
    model: '40/5',
    leave: 25,
    salaryEuros: 2900,
  },
  {
    first: 'Pia',
    last: 'Engel',
    department: 'HK',
    function: 'Housekeeping',
    entry: day(-3),
    as: 'EMP',
    model: null,
    leave: null,
    salaryEuros: null,
  },
];

/** An invented German IBAN with valid check digits (ISO 13616) from a test bank code. */
export function clientIban(n: number): string {
  const bban = `37040044${String(9_000_000_000 + n).padStart(10, '0')}`;
  const digits = `${bban}DE00`.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let rest = 0;
  for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97;
  return `DE${String(98 - rest).padStart(2, '0')}${bban}`;
}

const emailOf = (person: Pick<ClientPerson, 'first' | 'last'>, suffix: string) =>
  `${person.first}.${person.last}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i')
    .replace(/ó/g, 'o')
    .replace(/[^a-z.]/g, '')
    .concat(suffix ? `.${suffix}` : '', `@${DOMAIN}`);

export interface ClientHotelResult {
  employees: number;
  tasks: number;
  people: { email: string; what: string }[];
}

/**
 * The hotel's part of the client demo, for a hotel that exists, as the Super Admin `admin`. `suffix` makes the
 * department codes, list values and e-mail addresses unique when a test runs this on the shared test database.
 */
export async function seedClientHotel(
  admin: { userId: string; email: string },
  hotelId: string,
  options: { suffix?: string; activate?: (userId: string) => Promise<void> } = {},
): Promise<ClientHotelResult> {
  const suffix = options.suffix ?? '';
  const sa = () => buildAuthContext(admin.userId);
  const as = (userId: string): Promise<AuthContext> => buildAuthContext(userId);
  const people: ClientHotelResult['people'] = [];
  const hash = await hashPassword(CLIENT_DEMO_PASSWORD);

  // Working-time models: central values of the list with their values.
  const models = new Map<ClientModel, string>();
  for (const [key, model] of Object.entries(CLIENT_MODELS) as [ClientModel, (typeof CLIENT_MODELS)[ClientModel]][]) {
    const value = await createMasterValue(await sa(), newId(), {
      listKey: 'working-time-model',
      label: suffix ? `${model.de} ${suffix}` : model.de,
      labelEn: suffix ? `${model.en} ${suffix}` : model.en,
    });
    await setWorkingTimeModelValues(await sa(), value.id, {
      weeklyMinutes: model.weeklyMinutes,
      workdaysPerWeek: model.workdaysPerWeek,
      defaultAnnualLeaveDays: model.defaultAnnualLeaveDays,
      version: 0,
    });
    models.set(key, value.id);
  }

  // Departments (our proposal) switched on in the hotel.
  const inHotel = new Map<Department, string>();
  for (const [code, name] of CLIENT_DEPARTMENTS) {
    const department = await createDepartment(await sa(), newId(), {
      code: `${code}${suffix}`.slice(0, 10),
      name: suffix ? `${name} ${suffix}` : name,
    });
    inHotel.set(code, (await setUnitDepartment(await sa(), hotelId, department.id, true)).inUnit?.unitDepartmentId as string);
  }

  // Functions: central values of the list `employee-function`, made as they are first used.
  const functions = new Map<string, string>();
  const functionValue = async (label: string) => {
    const known = functions.get(label);
    if (known) return known;
    const made = await createMasterValue(await sa(), newId(), {
      listKey: 'employee-function',
      label: suffix ? `${label} ${suffix}` : label,
    });
    functions.set(label, made.id);
    return made.id;
  };

  const roles = new Map((await system((tx) => tx.role.findMany({ select: { id: true, key: true } }))).map((r) => [r.key, r.id]));
  const stepUp = { stepUpAt: new Date() };
  const accountFor = async (person: ClientPerson) => {
    if (person.as === 'OWNER') return admin;
    const id = newId();
    const email = emailOf(person, suffix);
    await system(async (tx) => {
      await tx.user.create({
        data: {
          id,
          kind: 'INTERNAL',
          email,
          firstName: person.first,
          lastName: person.last,
          displayName: `${person.first} ${person.last}`,
          status: 'ACTIVE',
          invitedById: admin.userId,
        },
      });
      await tx.passwordCredential.create({ data: { userId: id, hash } });
    });
    await assignRole(await sa(), stepUp, id, newId(), {
      roleId: roles.get(person.as === 'LA' ? 'LA' : 'EMP') as string,
      scopeType: 'UNIT',
      scopeUnitId: hotelId,
    });
    return { userId: id, email };
  };

  const made = new Map<string, { employeeId: string; userId: string }>();
  let number = 4000;
  for (const person of CLIENT_PEOPLE) {
    number += 1;
    const account = await accountFor(person);
    const employeeId = newId();
    const created = await createEmployee(await sa(), employeeId, {
      employeeNumber: suffix ? `${number}-${suffix}` : String(number),
      firstName: person.first,
      lastName: person.last,
      email: account.email,
      phone: `+49 331 555 ${number}`,
      addressStreet: person.model
        ? `${['Lindenallee', 'Am Neuen Garten', 'Schopenhauerstraße', 'Gutenbergstraße'][number % 4]} ${(number % 30) + 1}`
        : null,
      addressPostalCode: person.model ? '14469' : null,
      addressCity: person.model ? 'Potsdam' : null,
      addressCountry: person.model ? 'DE' : null,
      entryDate: person.entry,
      unitId: hotelId,
      unitDepartmentId: inHotel.get(person.department) as string,
      functionValueId: await functionValue(person.function),
    });
    await linkAccount(await sa(), employeeId, { version: created.version, userId: account.userId });
    if (person.model) {
      const model = CLIENT_MODELS[person.model];
      await changeTerms(await sa(), employeeId, newId(), {
        effectiveFrom: person.entry,
        workingTimeModelId: models.get(person.model) as string,
        annualLeaveDays: person.leave === model.defaultAnnualLeaveDays ? null : person.leave,
        jobTicket: number % 3 === 0,
        jobBike: false,
        reason: 'Übernommen in der Vorführung',
      });
      await changeBank(await sa(), employeeId, newId(), { accountHolder: `${person.first} ${person.last}`, iban: clientIban(number) });
    }
    if (person.salaryEuros !== null)
      await changeSalary(await sa(), employeeId, newId(), {
        effectiveFrom: person.entry,
        monthlyGrossCents: person.salaryEuros * 100,
        reason: 'Übernommen in der Vorführung',
      });
    // Everyone but the newcomer finished onboarding long ago.
    if (person.model)
      await system((tx) =>
        tx.employee.update({
          where: { id: employeeId },
          data: { lifecycleStatus: 'ACTIVE', onboardedAt: new Date(`${person.entry}T09:00:00Z`) },
        }),
      );
    if (person.as === 'HEAD')
      await setDepartmentHead(await sa(), newId(), {
        unitDepartmentId: inHotel.get(person.department) as string,
        employeeId,
        effectiveFrom: day(0),
      });
    made.set(person.first, { employeeId, userId: account.userId });
    const what =
      person.as === 'OWNER'
        ? 'Owner: Super Admin'
        : person.as === 'LA'
          ? 'Operations manager: hotel director'
          : person.as === 'HEAD'
            ? `Department head ${person.department}`
            : person.model
              ? `Employee ${person.department}`
              : 'Newcomer, still in onboarding';
    if (person.as !== 'OWNER' && ['LA', 'HEAD'].includes(person.as)) people.push({ email: account.email, what });
    if (person.first === 'Svenja' || person.first === 'Pia') people.push({ email: account.email, what });
  }
  clearGrantCache();

  // A few tasks across the departments, and the front office head on leave with a stand-in.
  const id = (first: string) => made.get(first) as { employeeId: string; userId: string };
  let tasks = 0;
  const task = async (creator: string, assignee: string, title: string, dueOffset: number) => {
    tasks += 1;
    await createTask(await as(id(creator).userId), newId(), {
      unitId: hotelId,
      title,
      description: null,
      assigneeUserId: id(assignee).userId,
      dueOn: day(dueOffset),
      dueTime: null,
      reviewRequired: false,
      reviewerUserId: null,
    });
  };
  await task('Miriam', 'Jan', 'Dienstplan Rezeption für Januar abstimmen', 3);
  await task('Jan', 'Svenja', 'Anreiseliste für das Wochenende prüfen', 1);
  await task('Agnieszka', 'Tamara', 'Wäschebestand Apartments 2.01 bis 2.08 zählen', 2);
  await task('Henrike', 'Emil', 'Bestellung Frühstücksbuffet für die Feiertage', 4);
  await task('Viktor', 'Dario', 'Heizung Apartment 3.04 entlüften', 0);
  await task('Miriam', 'Pia', 'Einarbeitung: Hausrundgang mit der Leitung Housekeeping', 1);
  await startRepresentation(await sa(), newId(), {
    employeeId: id('Jan').employeeId,
    substituteUserId: id('Svenja').userId,
    startsAt: new Date().toISOString(),
    endsAt: new Date(Date.now() + 7 * DAY).toISOString(),
  });

  // Build step 5: the roster, as in the demo: this and next week published, Svenja's changed Wednesday waits for
  // her confirmation, the week after next a draft that Agnieszka (head of Housekeeping) commented on.
  // Review 08, F-10: Jan (head of Front Office) is away this week with a stand-in, so he is not on the roster.
  const staffOf = (department: Department) =>
    CLIENT_PEOPLE.filter((person) => person.department === department && person.model && person.first !== 'Jan').map((person) => ({
      id: id(person.first).employeeId,
      userId: id(person.first).userId,
    }));
  // Review 08, F-10: Roster & Time goes live through the go-live service, dated today, with its history line.
  const rosterStage = await system((tx) =>
    tx.unitModule.findFirst({ where: { unitId: hotelId, module: 'roster' }, select: { stage: true } }),
  );
  if (rosterStage?.stage !== 'PRODUCTION') {
    if (!rosterStage || rosterStage.stage === 'OFF')
      await setModuleRowStage(await sa(), hotelId, 'roster-time', { from: 'OFF', to: 'TEST' });
    await approveGoLive(await sa(), hotelId, { rows: ['roster-time'], effectiveDate: day(0), note: 'Vorführung: Dienstplan' });
    clearGrantCache();
  }
  await seedDemoRoster({
    unitId: hotelId,
    planner: id('Miriam').userId,
    people: {
      frontOffice: staffOf('FO'),
      housekeeping: staffOf('HK'),
      changed: { id: id('Svenja').employeeId, userId: id('Svenja').userId },
      commenter: { id: id('Agnieszka').employeeId, userId: id('Agnieszka').userId },
    },
  });

  return { employees: CLIENT_PEOPLE.length, tasks, people: [{ email: admin.email, what: 'Owner: Super Admin' }, ...people] };
}

/** The whole client demo on an empty database: Central, the hotel, its owner as Super Admin, then the hotel's part. */
export async function seedClientDemo(): Promise<ClientHotelResult & { accounts: number }> {
  const hash = await hashPassword(CLIENT_DEMO_PASSWORD);
  const owner = CLIENT_PEOPLE[0] as ClientPerson;
  const email = emailOf(owner, '');
  const start = await bootstrap({
    central: { code: 'ZEN', name: 'Elisapart Zentrale' },
    hotel: { code: 'POT', name: 'Elisapart – Apartments am Sommerschloss', shortName: 'Potsdam' },
    admin: { email, firstName: owner.first, lastName: owner.last },
  });
  const adminId = start.admin?.userId as string;
  await system(async (tx) => {
    await tx.passwordCredential.create({ data: { userId: adminId, hash } });
    await tx.user.update({ where: { id: adminId }, data: { status: 'ACTIVE' } });
  });
  const hotelId = start.hotelId as string;
  await approveGoLive(await buildAuthContext(adminId), hotelId, {
    rows: ['hr', 'tasks'],
    effectiveDate: day(0),
    note: 'Vorführung mit erfundenen Personen',
  });
  clearGrantCache();
  const result = await seedClientHotel({ userId: adminId, email }, hotelId);
  // Review 08, F-10: the two starter working-time models would sit beside the client's own four (two look alike);
  // in the client demo's own database nobody uses them, so they are taken out of the list.
  for (const label of ['Vollzeit 40 h · 5 Tage', 'Vollzeit 48 h · 6 Tage']) {
    const starter = await system((tx) =>
      tx.masterValue.findFirst({
        where: { listKey: 'working-time-model', unitId: null, label, active: true },
        select: { id: true, version: true },
      }),
    );
    if (starter) await deactivateMasterValue(await buildAuthContext(adminId), starter.id, { version: starter.version });
  }
  const accounts = await system((tx) => tx.user.count({ where: { kind: { not: 'SYSTEM' } } }));
  return { ...result, accounts };
}
