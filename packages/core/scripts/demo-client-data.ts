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
  addLocationNote,
  cancelTask,
  completeTask,
  createLocation,
  createMasterValue,
  createTask,
  createTemplate,
  grantRight,
  reviewTask,
  startTask,
  linkAccount,
  newId,
  setDepartmentHead,
  setUnitDepartment,
  setWorkingTimeModelValues,
  startRepresentation,
  type AuthContext,
} from '../src';
import { seedDemoRoster } from './demo-roster';
import { seedDemoTime } from './demo-time';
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
  locations: number;
  people: { email: string; what: string }[];
  pins: { name: string; pin: string }[];
  /** Whose clock-in today came as an offline sending (part 4), if a shift of today had begun in time. */
  offline: string | null;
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
  const departmentIds = new Map<Department, string>();
  for (const [code, name] of CLIENT_DEPARTMENTS) {
    const department = await createDepartment(await sa(), newId(), {
      code: `${code}${suffix}`.slice(0, 10),
      name: suffix ? `${name} ${suffix}` : name,
    });
    departmentIds.set(code, department.id);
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
  const task = async (
    creator: string,
    assignee: string,
    title: string,
    dueOffset: number,
    options: { description?: string; review?: string; time?: string; templateId?: string } = {},
  ) => {
    tasks += 1;
    return createTask(await as(id(creator).userId), newId(), {
      unitId: hotelId,
      title,
      description: options.description ?? null,
      assigneeUserId: id(assignee).userId,
      dueOn: day(dueOffset),
      dueTime: options.time ?? null,
      reviewRequired: Boolean(options.review),
      reviewerUserId: options.review ? id(options.review).userId : null,
      templateId: options.templateId ?? null,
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

  // 4 Dec 2026, for showing everything as the owner (Super Admin): tasks in every state, some his own and some
  // for his review; templates; two of the hotel's own list values waiting in his "My approvals"; the apartments and
  // areas. All through the services, as the person who would do it.
  const named = (label: string) => (suffix ? `${label} ${suffix}` : label);
  const checklist = await createTemplate(await sa(), newId(), {
    kind: 'CHECKLIST',
    name: named('Endkontrolle Apartment'),
    use: 'LOCKED',
    content: {
      title: 'Endkontrolle Apartment',
      description: 'Vor der Freigabe an die Rezeption: jeder Punkt geprüft.',
      reviewRequired: false,
      proofRequired: false,
      compliance: false,
      items: [
        { label: 'Bett bezogen, Tagesdecke glatt', kind: 'CHECK', photoRequired: false, target: null },
        { label: 'Bad: Armaturen und Spiegel ohne Flecken', kind: 'PASS_FAIL', photoRequired: true, target: null },
        { label: 'Handtücher (Anzahl)', kind: 'NUMBER', photoRequired: false, target: 4 },
        { label: 'Minibar aufgefüllt', kind: 'CHECK', photoRequired: false, target: null },
        { label: 'Auffälligkeiten', kind: 'TEXT', photoRequired: false, target: null },
      ],
    },
  });
  await createTemplate(await sa(), newId(), {
    kind: 'TASK',
    name: named('Rauchmelder prüfen'),
    use: 'ADJUSTABLE',
    content: {
      title: 'Rauchmelder prüfen',
      description: 'Testknopf drücken, Batterie und Datum im Protokoll eintragen.',
      reviewRequired: true,
      proofRequired: false,
      compliance: true,
    },
  });
  // The owner's own work.
  await task('Miriam', 'Konrad', 'Investitionsplan 2027 freigeben', 5, {
    description: 'Entwurf mit Fassade, Fenstern im 3. OG und neuer Frühstücksküche.',
  });
  await task('Konrad', 'Konrad', 'Angebot Fassadenreinigung prüfen', 0, { time: '16:00' });
  // Waiting for his review.
  const report = await task('Konrad', 'Miriam', 'Monatsbericht November vorbereiten', 1, { review: 'Konrad' });
  await completeTask(await as(id('Miriam').userId), report.id, { version: report.version });
  // In progress, overdue, returned, done, cancelled, and one from the checklist template.
  const fire = await task('Konrad', 'Viktor', 'Brandschutzbegehung vorbereiten', 2, {
    description: 'Fluchtwege, Feuerlöscher und Notbeleuchtung aller Etagen prüfen.',
  });
  await startTask(await as(id('Viktor').userId), fire.id, { version: fire.version });
  await task('Miriam', 'Svenja', 'Fundsachenliste Oktober abschließen', -3);
  const stairs = await task('Konrad', 'Agnieszka', 'Reinigungsplan Treppenhaus anpassen', 1, { review: 'Konrad' });
  const handedIn = await completeTask(await as(id('Agnieszka').userId), stairs.id, { version: stairs.version });
  await reviewTask(await as(id('Konrad').userId), stairs.id, {
    version: handedIn.version,
    decision: 'RETURN',
    comment: 'Bitte die Samstage mit aufnehmen.',
  });
  const folders = await task('Miriam', 'Tamara', 'Begrüßungsmappen in den Apartments austauschen', -1);
  await completeTask(await as(id('Tamara').userId), folders.id, { version: folders.version });
  const coffee = await task('Konrad', 'Henrike', 'Angebote Kaffeemaschine vergleichen', 6);
  await cancelTask(await as(id('Konrad').userId), coffee.id, {
    version: coffee.version,
    reason: 'Der Vertrag mit dem bisherigen Lieferanten wurde verlängert.',
  });
  await task('Agnieszka', 'Tamara', 'Endkontrolle Apartment 2.03', 0, { templateId: checklist.id });
  // "My approvals": the hotel director proposes two of the hotel's own functions; Central reviews them.
  await createMasterValue(await as(id('Miriam').userId), newId(), {
    listKey: 'employee-function',
    label: named('Nachtportier'),
    labelEn: named('Night porter'),
    unitId: hotelId,
    centralMappingId: await functionValue('Nachtrezeption'),
  });
  await createMasterValue(await as(id('Miriam').userId), newId(), {
    listKey: 'employee-function',
    label: named('Gästebetreuung Schlosspark'),
    labelEn: named('Guest service, palace park'),
    unitId: hotelId,
    centralMappingId: await functionValue('Rezeption'),
  });
  // The apartments by floor and the general areas, with a pinned note.
  const floors: Array<[string, number, string[]]> = [
    ['EG', 0, ['0.01', '0.02', '0.03']],
    ['1. OG', 1, ['1.01', '1.02', '1.03', '1.04', '1.05', '1.06']],
    ['2. OG', 2, ['2.01', '2.02', '2.03', '2.04', '2.05', '2.06', '2.07', '2.08']],
    ['3. OG', 3, ['3.01', '3.02', '3.03', '3.04']],
  ];
  let locations = 0;
  for (const [floorLabel, floorOrder, numbers] of floors)
    for (const apartment of numbers) {
      locations += 1;
      await createLocation(await sa(), newId(), {
        unitId: hotelId,
        kind: 'APARTMENT',
        number: apartment,
        floorLabel,
        floorOrder,
        apartmentCategory: floorOrder === 3 ? 'Suite' : apartment.endsWith('1') ? 'Superior' : 'Studio',
        responsibleDepartmentId: departmentIds.get('HK') ?? null,
      });
    }
  const areaType = async (code: string) =>
    (await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'area-type', code, unitId: null }, select: { id: true } })))
      .id;
  for (const [name, code, floorLabel, department, responsible] of [
    ['Rezeption', 'rezeption', 'EG', 'FO', 'Svenja'],
    ['Lobby', 'lobby', 'EG', 'FO', null],
    ['Wäscherei', 'waescherei', 'UG', 'HK', 'Agnieszka'],
    ['Technikraum', 'technikraum', 'UG', 'TECH', 'Viktor'],
    ['Lager', 'lager', 'UG', 'FB', null],
    ['Schlossgarten', 'aussenbereich', 'EG', 'TECH', null],
  ] as const) {
    locations += 1;
    await createLocation(await sa(), newId(), {
      unitId: hotelId,
      kind: 'AREA',
      name,
      areaTypeId: await areaType(code),
      floorLabel,
      responsibleDepartmentId: departmentIds.get(department) ?? null,
      responsibleUserId: responsible ? id(responsible).userId : null,
    });
  }
  const heating = await system((tx) => tx.location.findFirstOrThrow({ where: { unitId: hotelId, number: '3.04' }, select: { id: true } }));
  await addLocationNote(await sa(), heating.id, newId(), {
    body: 'Heizung gluckert – Entlüften ist beauftragt (Aufgabe bei der Haustechnik).',
    pinned: true,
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

  // Build step 6, part 3: the reception phone, PINs and the past week clocked, as in the demo. Agnieszka decides her
  // department's corrections (DH-04): the right with DEPARTMENT, given by hand.
  await grantRight(await sa(), stepUp, id('Agnieszka').userId, newId(), {
    permissionKey: 'time.correction_decide',
    effect: 'GRANT',
    recordScope: 'DEPARTMENT',
    scopeType: 'UNIT',
    scopeUnitId: hotelId,
    reason: 'Abteilungsleitung entscheidet die Zeitkorrekturen ihrer Abteilung',
  });
  clearGrantCache();
  const { pins, offline } = await seedDemoTime({
    unitId: hotelId,
    director: id('Miriam').userId,
    staff: CLIENT_PEOPLE.filter((p) => (p.department === 'FO' || p.department === 'HK') && p.model && p.first !== 'Jan').map((p) => ({
      id: id(p.first).employeeId,
      name: `${p.first} ${p.last}`,
    })),
    late: id('Ole').employeeId,
    forgetsPause: id('Tamara').employeeId,
    asks: { id: id('Svenja').employeeId, userId: id('Svenja').userId },
    homeOffice: id('Svenja').employeeId,
  });

  return {
    employees: CLIENT_PEOPLE.length,
    tasks,
    locations,
    people: [{ email: admin.email, what: 'Owner: Super Admin' }, ...people],
    pins,
    offline,
  };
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
