// Rebuilds the test database (as the core tests do) and creates the people the flows use.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';

export const FIXTURES = resolve(import.meta.dirname, '.fixtures.json');
export const PASSWORD = 'e2e password long enough';

export default async function setup(): Promise<void> {
  config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });
  const { default: rebuild } = await import('../../../packages/core/tests/global-setup');
  await rebuild();
  const core = await import('@elisapart/core');
  const testing = await import('@elisapart/core/testing');

  const hotel = await testing.createUnit('POT');
  // Every installation has Central (the bootstrap command makes it): the processor register keeps its documents there.
  await testing.createUnit('ZEN', 'CENTRAL');
  const admin = await testing.createUserWithPassword(PASSWORD);
  await testing.assignRole(admin.id, 'SA');
  const employee = await testing.createUserWithPassword(PASSWORD);
  await testing.assignRole(employee.id, 'EMP', hotel);
  const invited = await core.bootstrap({ admin: { email: 'invited@example.test', firstName: 'Ina', lastName: 'Neu' } });

  // The people of slice 1b-3 (group structure, support access, view as user), with names the flows can look for.
  const person = async (firstName: string, lastName: string, kind: 'INTERNAL' | 'OWNER_INVESTOR' = 'INTERNAL') => {
    const id = await testing.createUser({ kind });
    await testing.system((tx) => tx.user.update({ where: { id }, data: { firstName, lastName, displayName: `${firstName} ${lastName}` } }));
    return id;
  };
  await testing.assignRole(await person('Tobias', 'Lenz'), 'LA', hotel);
  await testing.assignRole(await person('Lea', 'Brandt'), 'EMP', hotel);
  await person('Mira', 'Vogt');
  await testing.assignRole(await person('Henrik', 'Falk', 'OWNER_INVESTOR'), 'OWN', hotel);
  const support = await testing.createUserWithPassword(PASSWORD, { kind: 'SUPPORT' });
  await testing.system((tx) =>
    tx.user.update({
      where: { id: support.id },
      data: { firstName: 'Technischer', lastName: 'Support', displayName: 'Technischer Support' },
    }),
  );
  // Someone to view as: an employee who may also see the hotel settings and switch modules.
  const viewed = await person('Jonas', 'Richter');
  await testing.assignRole(viewed, 'EMP', hotel);
  await testing.system((tx) =>
    tx.permissionOverride.createMany({
      data: ['admin.settings_view', 'admin.modules_manage'].map((permissionKey) => ({
        id: core.newId(),
        userId: viewed,
        permissionKey,
        effect: 'GRANT' as const,
        recordScope: 'ALL' as const,
        scopeType: 'UNIT' as const,
        scopeUnitId: hotel,
        // Switching modules is a sensitive right: it needs a reason and an end.
        reason: 'Vertretung',
        validTo: new Date(Date.now() + 30 * 86_400_000),
        grantedById: admin.id,
      })),
    }),
  );

  // The functions the employee flows pick (rule E-10): values of the central list.
  for (const label of ['Rezeption', 'Zimmerreinigung', 'Haustechnik']) await testing.functionValue(label);
  // The name the employee is found under in a picker.
  const employeeName = (
    await testing.system((tx) => tx.user.findUniqueOrThrow({ where: { id: employee.id }, select: { displayName: true } }))
  ).displayName;

  // Review 05 fixes, F-41: the people of the step 3 flows (My documents, the return summary, the substitute's
  // Home), made through the services as the screens would make them.
  const sa = await core.buildAuthContext(admin.id);
  const department = await core.createDepartment(sa, core.newId(), { code: 'E3', name: 'Empfang' });
  const unitDepartmentId = (await core.setUnitDepartment(sa, hotel, department.id, true)).inUnit?.unitDepartmentId as string;
  const functionValueId = await testing.functionValue('Rezeption');
  let number = 300;
  const staff = async (firstName: string, lastName: string, role: string) => {
    const account = await testing.createUserWithPassword(PASSWORD);
    await testing.assignRole(account.id, role, hotel);
    await testing.system((tx) =>
      tx.user.update({ where: { id: account.id }, data: { firstName, lastName, displayName: `${firstName} ${lastName}` } }),
    );
    const record = await core.createEmployee(sa, core.newId(), {
      employeeNumber: String((number += 1)),
      firstName,
      lastName,
      email: account.email,
      phone: '+49 331 555 3000',
      entryDate: '2026-01-01',
      unitId: hotel,
      unitDepartmentId,
      functionValueId,
    });
    await core.linkAccount(sa, record.id, { version: record.version, userId: account.id });
    core.clearGrantCache();
    return { ...account, employeeId: record.id };
  };
  const contract = (
    await testing.system((tx) =>
      tx.masterValue.findFirstOrThrow({ where: { listKey: 'document-type', code: 'arbeitsvertrag' }, select: { id: true } }),
    )
  ).id;
  const { samplePdf } = await import('../../../packages/core/src/testing/sample-pdf');
  const fileDocument = async (employeeId: string, visibility: 'EMPLOYEE_VISIBLE' | 'INTERNAL', fileName: string) => {
    const id = core.newId();
    await core.createPersonnelDocument(sa, employeeId, id, { documentTypeId: contract, visibility });
    const bytes = samplePdf(1, fileName);
    const uploadId = core.newId();
    const { createHash } = await import('node:crypto');
    await core.announceUpload(sa, uploadId, {
      fileName,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      target: { recordType: 'PersonnelDocument', recordId: id, purpose: 'file' },
      documentTypeId: contract,
      onDuplicate: 'new',
    });
    await core.uploadContent(sa, uploadId, bytes);
  };
  const laura = await staff('Laura', 'Akte', 'EMP');
  await fileDocument(laura.employeeId, 'EMPLOYEE_VISIBLE', 'Arbeitsvertrag-Laura.pdf');
  await fileDocument(laura.employeeId, 'INTERNAL', 'Interne-Notiz-Laura.pdf');
  // Back from a representation: Paul's task was taken over by Sarah; the summary waits for Paul.
  const paul = await staff('Paul', 'Rueckkehr', 'LA');
  const sarah = await staff('Sarah', 'Vertretung', 'EMP');
  const ended = core.newId();
  const inThreeWeeks = new Date(Date.now() + 21 * 86_400_000).toISOString();
  // Review 06, F-26: a due day counted from today, not a fixed year.
  const inSixWeeks = new Date(Date.now() + 42 * 86_400_000).toISOString().slice(0, 10);
  await core.startRepresentation(await core.buildAuthContext(admin.id), ended, {
    employeeId: paul.employeeId,
    substituteUserId: sarah.id,
    startsAt: new Date().toISOString(),
    endsAt: inThreeWeeks,
  });
  core.clearGrantCache();
  const paulTask = await core.createTask(await core.buildAuthContext(admin.id), core.newId(), {
    unitId: hotel,
    title: 'Lieferung prüfen',
    assigneeUserId: paul.id,
    dueOn: inSixWeeks,
  });
  await core.takeOverTask(await core.buildAuthContext(sarah.id), ended, paulTask.id);
  const page = await core.representationOf(sa, paul.employeeId);
  await core.endRepresentation(sa, ended, { version: page.representations.find((row) => row.id === ended)?.version ?? 1 });
  // Running now: Nina stands in for Olaf, whose open task waits on her Home.
  const olaf = await staff('Olaf', 'Abwesend', 'LA');
  const nina = await staff('Nina', 'Vertretung', 'EMP');
  await core.startRepresentation(await core.buildAuthContext(admin.id), core.newId(), {
    employeeId: olaf.employeeId,
    substituteUserId: nina.id,
    startsAt: new Date().toISOString(),
    endsAt: inThreeWeeks,
  });
  core.clearGrantCache();
  await core.createTask(await core.buildAuthContext(admin.id), core.newId(), {
    unitId: hotel,
    title: 'Angebot einholen',
    assigneeUserId: olaf.id,
    dueOn: inSixWeeks,
  });

  // Review 06 fixes, F-01: a hotel director who sets a department head without the right to give profiles.
  const hanna = await staff('Hanna', 'Leitung', 'LA');
  // Review 06 fixes, F-20: someone who may see the user list of the hotel, not support access.
  const uwe = await staff('Uwe', 'Benutzer', 'EMP');
  await core.grantRight(sa, { stepUpAt: new Date() }, uwe.id, core.newId(), {
    permissionKey: 'admin.users_view',
    effect: 'GRANT',
    scopeType: 'UNIT',
    scopeUnitId: hotel,
  });
  core.clearGrantCache();
  await staff('Henrik', 'Kopf', 'EMP');

  writeFileSync(
    FIXTURES,
    JSON.stringify({
      hotel,
      admin,
      employee: { ...employee, name: employeeName },
      support,
      invitationLink: invited.admin?.invitationLink,
      step3: { laura: laura.email, paul: paul.email, nina: nina.email, hanna: hanna.email, olafEmployee: olaf.employeeId, uwe: uwe.email },
    }),
  );
  // scripts/e2e.mjs starts the notification worker once this file exists: the database is ready.
  writeFileSync(resolve(import.meta.dirname, '.setup-done'), new Date().toISOString());
  await core.disconnectDb();
}
