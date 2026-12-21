// The demo data (pnpm demo:setup). Everything a person could do through the screens is done through
// the same services, as the Super Admin of the demo, so every rule and every audit entry is real (the demo accounts
// with their password and status are written directly; review 08, section 8).
// Only what no screen offers is written directly: accounts that are already active with a password
// (a real account is invited and sets its own). All names and addresses are invented.
import { systemScope, withScope } from '../src/db/scope';
import {
  addAssignment,
  approveGoLive,
  assignRole,
  bootstrap,
  buildAuthContext,
  cancelTask,
  changeAssignment,
  changeSalary,
  changeTerms,
  clearGrantCache,
  completeTask,
  createDepartment,
  createEmployee,
  addLocationNote,
  createHotel,
  createLocation,
  createMasterValue,
  createTask,
  getEmployee,
  grantRight,
  grantSupportAccess,
  linkAccount,
  newId,
  reviewTask,
  setExitDate,
  setDepartmentHead,
  setModuleRowStage,
  setUnitDepartment,
  startTask,
} from '../src';
import { hashPassword } from '../src/modules/auth/crypto';
import { seedDemoRoster } from './demo-roster';
import { seedDemoTime } from './demo-time';
import { berlinDate } from '../src/platform/dates';
import { STARTER_WORKING_TIME_MODELS } from '../src/platform/files/catalogue';

export const DEMO_PASSWORD = 'Elisapart-Demo-2026';
const DOMAIN = 'elisapart.example';
const DAY = 86_400_000;
const day = (offset: number) => berlinDate(new Date(Date.now() + offset * DAY));
const stepUp = { stepUpAt: new Date() };
const system = <T>(fn: Parameters<typeof withScope<T>>[1]) => withScope(systemScope('demo-data'), fn);

type Kind = 'INTERNAL' | 'PAYROLL_OFFICE' | 'TAX_OFFICE' | 'OWNER_INVESTOR' | 'SUPPORT';

export interface DemoSummary {
  hotels: number;
  accounts: number;
  employees: number;
  tasks: number;
  people: { email: string; what: string }[];
  /** The reception phone's PINs (step 6, part 3), to try the phone. */
  pins: { name: string; pin: string }[];
}

export async function seedDemo(): Promise<DemoSummary> {
  const hash = await hashPassword(DEMO_PASSWORD);
  const people: DemoSummary['people'] = [];

  // ── Central, the first hotel and the Super Admin ───────────────────────────
  const start = await bootstrap({
    central: { code: 'ZEN', name: 'Elisapart Zentrale' },
    hotel: { code: 'POT', name: 'Elisapart – Apartments am Sommerschloss', shortName: 'Potsdam' },
    admin: { email: `marlene.vogt@${DOMAIN}`, firstName: 'Marlene', lastName: 'Vogt' },
  });
  const potsdam = start.hotelId as string;
  const marlene = start.admin?.userId as string;
  const activate = (userId: string) =>
    system(async (tx) => {
      await tx.passwordCredential.create({ data: { userId, hash } });
      await tx.user.update({ where: { id: userId }, data: { status: 'ACTIVE' } });
    });
  await activate(marlene);
  people.push({ email: `marlene.vogt@${DOMAIN}`, what: 'Super Admin, all hotels and Central' });
  const sa = () => buildAuthContext(marlene);

  const werder = (await createHotel(await sa(), newId(), { code: 'WER', name: 'Elisapart Werder', shortName: 'Werder' })).id;
  const brandenburg = (await createHotel(await sa(), newId(), { code: 'BRB', name: 'Elisapart Brandenburg', shortName: 'Brandenburg' })).id;
  clearGrantCache();

  // ── Rollout: Potsdam furthest, Werder behind it, Brandenburg in set-up with a planned go-live ──
  await approveGoLive(await sa(), potsdam, { rows: ['hr', 'tasks'], effectiveDate: day(0), note: 'Start mit Mitarbeitern und Aufgaben' });
  await approveGoLive(await sa(), werder, { rows: ['hr', 'tasks'], effectiveDate: day(0), note: 'Start mit Mitarbeitern und Aufgaben' });
  await approveGoLive(await sa(), brandenburg, { rows: ['hr', 'tasks'], effectiveDate: day(21), note: 'Eröffnung' });
  for (const [unitId, rows] of [
    [potsdam, { 'roster-time': 'PILOT', absence: 'PILOT', 'notices-knowledge': 'TEST', technology: 'TEST' }],
    [werder, { 'roster-time': 'TEST' }],
  ] as const) {
    for (const [row, to] of Object.entries(rows)) {
      if (to === 'PILOT') await setModuleRowStage(await sa(), unitId, row, { from: 'OFF', to: 'TEST' });
      await setModuleRowStage(await sa(), unitId, row, { from: to === 'PILOT' ? 'TEST' : 'OFF', to });
    }
  }

  // ── Accounts ───────────────────────────────────────────────────────────────
  const roles = new Map((await system((tx) => tx.role.findMany({ select: { id: true, key: true } }))).map((r) => [r.key, r.id]));
  const account = async (firstName: string, lastName: string, kind: Kind = 'INTERNAL', organisationName?: string) => {
    const id = newId();
    const email = `${firstName}.${lastName}`
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/ş/g, 's')
      .replace(/[^a-z.]/g, '');
    await system(async (tx) => {
      await tx.user.create({
        data: {
          id,
          kind,
          email: `${email}@${DOMAIN}`,
          firstName,
          lastName,
          displayName: `${firstName} ${lastName}`,
          organisationName: organisationName ?? null,
          status: 'ACTIVE',
          // Review 05 fixes (the open point of 25 Nov): office accounts need a passkey, as "Add external
          // account" marks them (setting auth.external.passkeyRequired), so they land on Security first.
          passkeyRequired: kind === 'PAYROLL_OFFICE' || kind === 'TAX_OFFICE',
          invitedById: marlene,
        },
      });
      await tx.passwordCredential.create({ data: { userId: id, hash } });
    });
    return { id, email: `${email}@${DOMAIN}` };
  };
  const role = async (userId: string, key: string, unitId: string) => {
    await assignRole(await sa(), stepUp, userId, newId(), { roleId: roles.get(key) as string, scopeType: 'UNIT', scopeUnitId: unitId });
  };

  // ── Departments ────────────────────────────────────────────────────────────
  const departments = new Map<string, string>();
  for (const [code, name] of [
    ['FO', 'Front Office'],
    ['HK', 'Housekeeping'],
    ['TECH', 'Technik'],
    ['FB', 'Frühstück'],
    ['VERW', 'Verwaltung'],
  ] as const) {
    departments.set(code, (await createDepartment(await sa(), newId(), { code, name })).id);
  }
  const inHotel = new Map<string, string>();
  for (const [unitId, codes] of [
    [potsdam, ['FO', 'HK', 'TECH', 'FB', 'VERW']],
    [werder, ['FO', 'HK', 'TECH']],
    [brandenburg, ['FO', 'HK']],
  ] as const) {
    for (const code of codes) {
      const row = await setUnitDepartment(await sa(), unitId, departments.get(code) as string, true);
      inHotel.set(`${unitId}:${code}`, row.inUnit?.unitDepartmentId as string);
    }
  }

  // ── Functions: central values of the list `employee-function` (E-10), made as they are first used ──
  const functions = new Map<string, string>();
  const ENGLISH: Record<string, string> = {
    Rezeption: 'Reception',
    Nachtrezeption: 'Night reception',
    Haustechnik: 'Maintenance',
    Abteilungsleitung: 'Department head',
    Hoteldirektor: 'Hotel director',
    Frühstücksservice: 'Breakfast service',
    Wäscherei: 'Laundry',
  };
  const SYNONYMS: Record<string, string[]> = { Rezeption: ['Empfang', 'Front Desk'], Haustechnik: ['Hausmeister', 'Technik'] };
  const functionValue = async (label: string): Promise<string> => {
    const known = functions.get(label);
    if (known) return known;
    const made = await createMasterValue(await sa(), newId(), {
      listKey: 'employee-function',
      label,
      labelEn: ENGLISH[label] ?? null,
      synonyms: SYNONYMS[label] ?? [],
    });
    functions.set(label, made.id);
    return made.id;
  };

  // ── Employees, each with the account and the profile that fits ─────────────
  // The two starter working-time models (seeded with the rights, OQ-20), by their code.
  const models: Record<string, string> = {};
  for (const starter of STARTER_WORKING_TIME_MODELS) {
    const value = await system((tx) =>
      tx.masterValue.findFirst({ where: { listKey: 'working-time-model', unitId: null, label: starter.de } }),
    );
    if (value) models[starter.code] = value.id;
  }
  let number = 1000;
  const employees = new Map<string, { id: string; userId: string | null }>();
  const employee = async (
    unitId: string,
    name: string,
    department: string,
    functionTitle: string,
    entryDate: string,
    profile: 'LA' | 'DH' | 'EMP' | null,
    city = 'Potsdam',
  ) => {
    const [firstName, ...rest] = name.split(' ');
    const lastName = rest.join(' ');
    const id = newId();
    number += 1;
    const user = profile ? await account(firstName as string, lastName) : null;
    if (user && profile) await role(user.id, profile, unitId);
    // A department head is an employee as well: the two profiles add up (the head's alone holds no "create tasks").
    if (user && profile === 'DH') await role(user.id, 'EMP', unitId);
    const created = await createEmployee(await sa(), id, {
      employeeNumber: String(number),
      firstName: firstName as string,
      lastName,
      email: user?.email ?? `${(firstName as string).toLowerCase()}.${lastName.toLowerCase().replace(/[^a-z]/g, '')}@${DOMAIN}`,
      phone: `+49 331 555 ${number}`,
      addressStreet: `${['Lindenstraße', 'Seestraße', 'Am Kanal', 'Gartenweg', 'Brandenburger Straße'][number % 5]} ${(number % 40) + 1}`,
      addressPostalCode: city === 'Potsdam' ? '14467' : '14542',
      addressCity: city,
      addressCountry: 'DE',
      entryDate,
      unitId,
      unitDepartmentId: inHotel.get(`${unitId}:${department}`) as string,
      functionValueId: await functionValue(functionTitle),
    });
    if (user) await linkAccount(await sa(), id, { version: created.version, userId: user.id });
    // Step 3, part 1: working conditions from the entry date (full time 40 h, the 48 h model for the
    // directors), a salary, and the head of the department for a department head, from today.
    const director = profile === 'LA';
    await changeTerms(await sa(), id, newId(), {
      effectiveFrom: entryDate,
      workingTimeModelId: director ? (models.vz48 as string) : (models.vz40 as string),
      jobTicket: number % 3 === 0,
      jobBike: number % 4 === 0,
    });
    await changeSalary(await sa(), id, newId(), {
      effectiveFrom: entryDate,
      monthlyGrossCents: (director ? 520_000 : profile === 'DH' ? 360_000 : 265_000) + (number % 7) * 5_000,
    });
    // Step 3, part 3: the demo's people finished their onboarding long ago; one newcomer is still in it.
    if (name !== 'Luca Bianchi')
      await system((tx) =>
        tx.employee.update({ where: { id }, data: { lifecycleStatus: 'ACTIVE', onboardedAt: new Date(`${entryDate}T09:00:00Z`) } }),
      );
    if (profile === 'DH')
      await setDepartmentHead(await sa(), newId(), {
        unitDepartmentId: inHotel.get(`${unitId}:${department}`) as string,
        employeeId: id,
        effectiveFrom: berlinDate(new Date()),
      });
    employees.set(name, { id, userId: user?.id ?? null });
    return { id, userId: user?.id ?? null, email: user?.email };
  };

  const tobias = await employee(potsdam, 'Tobias Lenz', 'VERW', 'Hoteldirektor', '2022-03-01', 'LA');
  people.push({ email: tobias.email as string, what: 'Hotel director, Potsdam' });
  const ayse = await employee(potsdam, 'Ayşe Demir', 'HK', 'Abteilungsleitung', '2022-06-01', 'DH');
  people.push({ email: ayse.email as string, what: 'Department head Housekeeping, Potsdam' });
  const jonas = await employee(potsdam, 'Jonas Richter', 'FO', 'Rezeption', '2024-04-01', 'EMP');
  people.push({ email: jonas.email as string, what: 'Employee Front Office, Potsdam' });
  const fatima = await employee(potsdam, 'Fatima Haidari', 'HK', 'Housekeeping', '2023-09-15', 'EMP');
  people.push({ email: fatima.email as string, what: 'Employee Housekeeping, Potsdam' });
  const karim = await employee(potsdam, 'Karim Nasser', 'TECH', 'Haustechnik', '2021-11-01', 'EMP');
  const lea = await employee(potsdam, 'Lea Brandt', 'FO', 'Rezeption (Springer)', '2025-02-01', 'EMP');
  const nina = await employee(potsdam, 'Nina Hartmann', 'FO', 'Abteilungsleitung', '2022-08-15', 'DH');
  await employee(potsdam, 'Paul Winter', 'FO', 'Nachtrezeption', '2025-07-01', 'EMP');
  await employee(potsdam, 'Elif Kaya', 'HK', 'Housekeeping', '2024-10-01', 'EMP');
  await employee(potsdam, 'Marta Nowak', 'HK', 'Housekeeping', '2025-05-12', null);
  await employee(potsdam, 'Ivana Petrović', 'HK', 'Wäscherei', '2023-01-09', null);
  await employee(potsdam, 'Stefan Albrecht', 'TECH', 'Haustechnik', '2024-01-15', 'EMP');
  await employee(potsdam, 'Hanna Scholz', 'FB', 'Frühstücksservice', '2025-03-01', 'EMP');
  await employee(potsdam, 'Luca Bianchi', 'FB', 'Frühstücksservice', '2026-09-01', null);
  await employee(potsdam, 'Greta Lindner', 'VERW', 'Assistenz der Hotelleitung', '2023-04-01', 'EMP');

  const clara = await employee(werder, 'Clara Sommer', 'FO', 'Hoteldirektorin', '2024-02-01', 'LA', 'Werder (Havel)');
  people.push({ email: clara.email as string, what: 'Hotel director, Werder' });
  await employee(werder, 'Milan Horvat', 'FO', 'Rezeption', '2024-06-01', 'EMP', 'Werder (Havel)');
  await employee(werder, 'Sophie Krüger', 'FO', 'Rezeption', '2025-09-01', 'EMP', 'Werder (Havel)');
  await employee(werder, 'Dilara Aydın', 'HK', 'Abteilungsleitung', '2024-03-01', 'DH', 'Werder (Havel)');
  await employee(werder, 'Oksana Melnyk', 'HK', 'Housekeeping', '2025-01-15', null, 'Werder (Havel)');
  await employee(werder, 'Ben Schuster', 'TECH', 'Haustechnik', '2024-11-01', 'EMP', 'Werder (Havel)');
  const employeeCount = employees.size;

  // A floater, a planned change of department, a scheduled exit.
  await addAssignment(await sa(), lea.id, newId(), {
    unitId: werder,
    unitDepartmentId: inHotel.get(`${werder}:FO`) as string,
    functionValueId: await functionValue('Rezeption (Springer)'),
    effectiveFrom: day(-60),
  });
  {
    const detail = await getEmployee(await sa(), fatima.id);
    const [row] = detail.assignments;
    await changeAssignment(await sa(), fatima.id, row?.id as string, {
      version: row?.version as number,
      effectiveFrom: day(14),
      unitDepartmentId: inHotel.get(`${potsdam}:HK`) as string,
      functionValueId: await functionValue('Stellv. Abteilungsleitung'),
    });
    // Master data to try (SA-08, ADM-79): a central value nobody uses yet, and a hotel's own value that
    // waits for Central's review, mapped to "Rezeption".
    await functionValue('Hausdame');
    await createMasterValue(await sa(), newId(), {
      listKey: 'employee-function',
      label: 'Schlossführung',
      labelEn: 'Palace tours',
      unitId: potsdam,
      centralMappingId: await functionValue('Rezeption'),
    });
    const leaving = await getEmployee(await sa(), karim.id);
    await setExitDate(await sa(), karim.id, { version: leaving.version, exitDate: day(45) });
  }
  // ── Owner, external offices, support ───────────────────────────────────────
  const henrik = await account('Henrik', 'Falk', 'OWNER_INVESTOR');
  await role(henrik.id, 'OWN', potsdam);
  people.push({ email: henrik.email, what: 'Owner (read-only), Potsdam' });
  const payroll = await account('Sabine', 'Petersen', 'PAYROLL_OFFICE', 'Lohnbüro Petersen');
  await role(payroll.id, 'PO', potsdam);
  await role(payroll.id, 'PO', werder);
  const tax = await account('Jörg', 'Mertens', 'TAX_OFFICE', 'Steuerkanzlei Mertens');
  await role(tax.id, 'TO', potsdam);
  const support = await account('Technischer', 'Support', 'SUPPORT');
  await grantSupportAccess(await sa(), stepUp, newId(), {
    supportUserId: support.id,
    unitId: potsdam,
    areas: ['tasks', 'hr'],
    endsAt: new Date(Date.now() + 2 * DAY),
    reason: 'Rückfrage zur Aufgabenliste (Ticket 2311)',
  });
  // A time-limited right: the front-office head stands in for the hotel director's settings.
  await grantRight(await sa(), stepUp, nina.userId as string, newId(), {
    permissionKey: 'admin.settings_view',
    effect: 'GRANT',
    recordScope: 'ALL',
    scopeType: 'UNIT',
    scopeUnitId: potsdam,
    validTo: day(14),
    reason: 'Vertretung der Hotelleitung während des Urlaubs',
  });
  clearGrantCache();

  // ── Tasks in every state ───────────────────────────────────────────────────
  const as = (who: { userId: string | null }) => buildAuthContext(who.userId as string);
  let tasks = 0;
  const task = async (
    creator: { userId: string | null },
    assignee: { userId: string | null },
    title: string,
    dueOffset: number | null,
    options: { description?: string; review?: { userId: string | null }; unitId?: string; time?: string } = {},
  ) => {
    tasks += 1;
    return createTask(await as(creator), newId(), {
      unitId: options.unitId ?? potsdam,
      title,
      description: options.description ?? null,
      assigneeUserId: assignee.userId as string,
      dueOn: dueOffset === null ? null : day(dueOffset),
      dueTime: options.time ?? null,
      reviewRequired: Boolean(options.review),
      reviewerUserId: options.review?.userId ?? null,
    });
  };
  const paul = employees.get('Paul Winter') as { id: string; userId: string };
  const elif = employees.get('Elif Kaya') as { id: string; userId: string };
  const stefan = employees.get('Stefan Albrecht') as { id: string; userId: string };
  const hanna = employees.get('Hanna Scholz') as { id: string; userId: string };
  const greta = employees.get('Greta Lindner') as { id: string; userId: string };
  const milan = employees.get('Milan Horvat') as { id: string; userId: string };

  // Today
  await task(tobias, jonas, 'Schlüsselkasten Rezeption prüfen', 0, {
    description: 'Alle Schlüssel gegen die Liste prüfen, fehlende sofort melden.',
  });
  // ── Step 4: apartments and areas of Potsdam, with a pinned note ───────────
  {
    const floors: Array<[string, number, string[]]> = [
      ['EG', 0, ['0.01', '0.02', '0.03']],
      ['1. OG', 1, ['1.01', '1.02', '1.03', '1.04']],
      ['2. OG', 2, ['2.01', '2.02', '2.03', '2.07']],
    ];
    for (const [floorLabel, floorOrder, numbers] of floors)
      for (const number of numbers)
        await createLocation(await sa(), newId(), {
          unitId: potsdam,
          kind: 'APARTMENT',
          number,
          floorLabel,
          floorOrder,
          apartmentCategory: number.endsWith('1') ? 'Superior' : 'Studio',
        });
    const areaType = async (code: string) =>
      (await system((tx) => tx.masterValue.findFirstOrThrow({ where: { listKey: 'area-type', code }, select: { id: true } }))).id;
    for (const [name, code, floorLabel] of [
      ['Lobby', 'lobby', 'EG'],
      ['Technikraum UG', 'technikraum', 'UG'],
      ['Garage', 'garage', 'UG'],
      ['Wäscherei', 'waescherei', 'UG'],
    ] as const)
      await createLocation(await sa(), newId(), { unitId: potsdam, kind: 'AREA', name, areaTypeId: await areaType(code), floorLabel });
    const studio = await system((tx) => tx.location.findFirstOrThrow({ where: { unitId: potsdam, number: '2.07' }, select: { id: true } }));
    await addLocationNote(await sa(), studio.id, newId(), {
      body: 'Abfluss im Bad läuft langsam ab – bekannt, Rohrreinigung bestellt.',
      pinned: true,
    });
  }

  await task(nina, jonas, 'Anreiseliste für das Wochenende abgleichen', 0);
  await task(ayse, fatima, 'Bestandscheck Wäsche 3. OG', 0, { description: 'Handtücher, Bademäntel und Bettwäsche zählen.', review: ayse });
  await task(ayse, elif, 'Apartment 2.07 Endreinigung nach Auszug', 0);
  await task(tobias, tobias, 'Budgetentwurf Dezember gegenlesen', 0);
  await task(tobias, greta, 'Angebote Winterdienst einholen', 0);
  // Upcoming
  await task(tobias, nina, 'Dienstplan-Entwurf KW 49 vorbereiten', 3, { time: '12:00' });
  await task(nina, paul, 'Übergabebuch Nachtrezeption neu anlegen', 2);
  await task(ayse, fatima, 'Wäschewagen 2. OG auffüllen', 1);
  await task(tobias, stefan, 'Rauchmelder Flur 1. OG tauschen', 4, { review: tobias });
  await task(tobias, hanna, 'Allergenkarte Frühstück aktualisieren', 6);
  await task({ userId: marlene }, tobias, 'Tourismusstatistik November melden', 9);
  // Overdue
  await task(tobias, stefan, 'Duschkopf Apartment 1.04 ersetzen', -2);
  await task(nina, jonas, 'Fundsachen-Liste Oktober abschließen', -4);
  // In progress
  const walk = await task(tobias, stefan, 'Brandschutz-Rundgang EG', 2, {
    description: 'Fluchtwege, Feuerlöscher und Notbeleuchtung prüfen.',
  });
  await startTask(await as(stefan), walk.id, { version: walk.version });
  const plants = await task(nina, jonas, 'Lobby-Pflanzen gießen und Liste abzeichnen', 0);
  await startTask(await as(jonas), plants.id, { version: plants.version });
  // For review
  const linen = await task(ayse, elif, 'Wäschebestand 2. OG zählen', 0, { review: ayse });
  await completeTask(await as(elif), linen.id, { version: linen.version });
  const minibar = await task(tobias, greta, 'Preisliste Minibar prüfen', 1, { review: tobias });
  await completeTask(await as(greta), minibar.id, { version: minibar.version });
  // Returned from review
  const keys = await task(nina, paul, 'Generalschlüssel-Protokoll unterschreiben lassen', 1, { review: nina });
  const handedIn = await completeTask(await as(paul), keys.id, { version: keys.version });
  await reviewTask(await as(nina), keys.id, {
    version: handedIn.version,
    decision: 'RETURN',
    comment: 'Die Unterschrift der Nachtschicht fehlt noch.',
  });
  // History: completed, reviewed and completed, cancelled
  for (const [creator, assignee, title] of [
    [tobias, jonas, 'Begrüßungsmappen in den Apartments austauschen'],
    [ayse, fatima, 'Fensterreinigung Treppenhaus abnehmen'],
    [nina, paul, 'Kassenabschluss Nachtschicht gegenzeichnen'],
  ] as const) {
    const done = await task(creator, assignee, title, -1);
    await completeTask(await as(assignee), done.id, { version: done.version });
  }
  const reviewed = await task(ayse, elif, 'Inventur Reinigungsmittel', -1, { review: ayse });
  const submitted = await completeTask(await as(elif), reviewed.id, { version: reviewed.version });
  await reviewTask(await as(ayse), reviewed.id, { version: submitted.version, decision: 'APPROVE' });
  const dropped = await task(tobias, hanna, 'Angebot Kaffeemaschine vergleichen', 5);
  await cancelTask(await as(tobias), dropped.id, {
    version: dropped.version,
    reason: 'Der Vertrag mit dem bisherigen Lieferanten wurde verlängert.',
  });
  // Werder
  await task(clara, milan, 'Schlüsselkarten neu codieren', 0, { unitId: werder });
  await task(clara, milan, 'Parkplatzliste aktualisieren', 3, { unitId: werder });

  // Build step 5: Potsdam plans with the roster (two published weeks, an open confirmation, a commented draft).
  await seedDemoRoster({
    unitId: potsdam,
    planner: tobias.userId as string,
    people: {
      frontOffice: [jonas, lea, nina, paul].map((p) => ({ id: p.id, userId: p.userId })),
      housekeeping: [ayse, fatima, elif].map((p) => ({ id: p.id, userId: p.userId })),
      changed: { id: jonas.id, userId: jonas.userId },
      commenter: { id: ayse.id, userId: ayse.userId },
    },
  });
  // Build step 6, part 3: the reception phone, PINs and the past week clocked (a late start, a forgotten pause, an open
  // correction). Ayşe decides her department's corrections (DH-04): the right with DEPARTMENT, given by hand.
  await grantRight(await sa(), stepUp, ayse.userId as string, newId(), {
    permissionKey: 'time.correction_decide',
    effect: 'GRANT',
    recordScope: 'DEPARTMENT',
    scopeType: 'UNIT',
    scopeUnitId: potsdam,
    reason: 'Abteilungsleitung entscheidet die Zeitkorrekturen ihrer Abteilung',
  });
  clearGrantCache();
  const { pins } = await seedDemoTime({
    unitId: potsdam,
    director: tobias.userId as string,
    staff: (
      [
        [jonas, 'Jonas Richter'],
        [lea, 'Lea Brandt'],
        [nina, 'Nina Hartmann'],
        [paul, 'Paul Winter'],
        [ayse, 'Ayşe Demir'],
        [fatima, 'Fatima Haidari'],
        [elif, 'Elif Kaya'],
      ] as const
    ).map(([p, name]) => ({ id: p.id, name })),
    late: lea.id,
    forgetsPause: fatima.id,
    asks: { id: jonas.id, userId: jonas.userId as string },
    homeOffice: nina.id,
  });
  const accounts = await system((tx) => tx.user.count({ where: { kind: { not: 'SYSTEM' } } }));
  return { hotels: 3, accounts, employees: employeeCount, tasks, people, pins };
}
