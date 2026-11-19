// Database rules of the units-complete migration (area 01).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, newId, withScope } from '../src';
import { createUnit, createUser, system } from './helpers';

let unitA: string;
let unitB: string;
let admin: string;

beforeAll(async () => {
  unitA = await createUnit('UAA');
  unitB = await createUnit('UBB');
  admin = await createUser();
});
afterAll(disconnectDb);

const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

async function goLive(unitId: string, module: 'roster' | 'time' = 'roster') {
  const id = newId();
  await system((tx) =>
    tx.goLiveRecord.create({
      data: { id, unitId, module, effectiveDate: day('2027-01-01'), approvedById: admin, releaseVersion: '1.0.0' },
    }),
  );
  return id;
}

describe('module stages', () => {
  it('Production needs a go-live record', async () => {
    await expect(
      system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: unitA, module: 'roster', stage: 'PRODUCTION' } })),
    ).rejects.toThrow();
    const currentGoLiveId = await goLive(unitA);
    await system((tx) =>
      tx.unitModule.create({ data: { id: newId(), unitId: unitA, module: 'roster', stage: 'PRODUCTION', currentGoLiveId } }),
    );
  });

  it('the go-live record must belong to the same unit', async () => {
    const foreign = await goLive(unitB, 'time');
    await expect(
      system((tx) =>
        tx.unitModule.create({ data: { id: newId(), unitId: unitA, module: 'time', stage: 'PRODUCTION', currentGoLiveId: foreign } }),
      ),
    ).rejects.toThrow();
  });

  it('a module has one row per unit; platform and admin have none; hr and tasks are never off', async () => {
    await system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: unitB, module: 'absence', stage: 'TEST' } }));
    await expect(
      system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: unitB, module: 'absence', stage: 'PILOT' } })),
    ).rejects.toThrow();
    await expect(
      system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: unitB, module: 'admin', stage: 'TEST' } })),
    ).rejects.toThrow();
    await system((tx) => tx.unitModule.create({ data: { id: newId(), unitId: unitB, module: 'hr', stage: 'TEST' } }));
    await expect(
      system((tx) => tx.unitModule.updateMany({ where: { unitId: unitB, module: 'hr' }, data: { stage: 'OFF' } })),
    ).rejects.toThrow(/unit_modules_never_off/);
  });

  it('go-live records are append-only for the app role', async () => {
    await goLive(unitA, 'time');
    await expect(system((tx) => tx.goLiveRecord.updateMany({ data: { note: 'changed' } }))).rejects.toThrow(/permission denied/);
    await expect(system((tx) => tx.goLiveRecord.deleteMany({}))).rejects.toThrow(/permission denied/);
  });

  it("another hotel's module rows are invisible", async () => {
    const rows = await withScope({ kind: 'units', unitIds: [unitB] }, (tx) => tx.unitModule.findMany());
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.unitId === unitB)).toBe(true);
  });
});

describe('parallel runs', () => {
  it('two runs of the same module in one unit cannot overlap', async () => {
    const run = (startsOn: string, plannedEndOn: string, unitId = unitA) =>
      system((tx) =>
        tx.moduleParallelRun.create({
          data: {
            id: newId(),
            unitId,
            module: 'time',
            legacySystem: 'GastroMatic',
            startsOn: day(startsOn),
            plannedEndOn: day(plannedEndOn),
          },
        }),
      );
    await run('2027-01-01', '2027-02-28');
    await expect(run('2027-02-15', '2027-03-31')).rejects.toThrow();
    await run('2027-03-01', '2027-03-31');
    await run('2027-02-15', '2027-03-31', unitB);
  });

  it('the planned end is not before the start', async () => {
    await expect(
      system((tx) =>
        tx.moduleParallelRun.create({
          data: {
            id: newId(),
            unitId: unitA,
            module: 'roster',
            legacySystem: 'x',
            startsOn: day('2027-05-10'),
            plannedEndOn: day('2027-05-01'),
          },
        }),
      ),
    ).rejects.toThrow();
  });
});

describe('group hierarchy', () => {
  it('a group cannot end up below itself', async () => {
    const [top, mid, leaf] = [newId(), newId(), newId()];
    await system(async (tx) => {
      await tx.unitGroup.create({ data: { id: top, name: 'Group A' } });
      await tx.unitGroup.create({ data: { id: mid, name: 'North', parentId: top } });
      await tx.unitGroup.create({ data: { id: leaf, name: 'Potsdam area', parentId: mid } });
    });
    await expect(system((tx) => tx.unitGroup.update({ where: { id: top }, data: { parentId: leaf } }))).rejects.toThrow(/UNIT_GROUP_CYCLE/);
    await expect(system((tx) => tx.unitGroup.update({ where: { id: mid }, data: { parentId: mid } }))).rejects.toThrow(/UNIT_GROUP_CYCLE/);
  });

  it('a name is unique among siblings, also at the top level', async () => {
    const parent = newId();
    await system((tx) => tx.unitGroup.create({ data: { id: parent, name: 'Group B' } }));
    await expect(system((tx) => tx.unitGroup.create({ data: { id: newId(), name: 'Group B' } }))).rejects.toThrow();
    await system((tx) => tx.unitGroup.create({ data: { id: newId(), name: 'South', parentId: parent } }));
    await expect(system((tx) => tx.unitGroup.create({ data: { id: newId(), name: 'South', parentId: parent } }))).rejects.toThrow();
  });

  it('a unit is in a group at most once at any moment', async () => {
    const group = newId();
    await system((tx) => tx.unitGroup.create({ data: { id: group, name: 'Group C' } }));
    const member = (validFrom: string, validTo?: string) =>
      system((tx) =>
        tx.unitGroupMember.create({
          data: { id: newId(), unitGroupId: group, memberUnitId: unitA, validFrom: day(validFrom), validTo: validTo ? day(validTo) : null },
        }),
      );
    await member('2027-01-01', '2027-06-30');
    await expect(member('2027-06-01')).rejects.toThrow();
    await member('2027-06-30');
  });
});

describe('branding', () => {
  it('colours are hex values and a unit has one branding', async () => {
    const data = { unitId: unitA, displayName: 'Elisapart', primaryColor: '#1F3A5F', accentColor: '#C8A35A' };
    await expect(system((tx) => tx.unitBranding.create({ data: { ...data, id: newId(), primaryColor: 'blue' } }))).rejects.toThrow();
    await system((tx) => tx.unitBranding.create({ data: { ...data, id: newId() } }));
    await expect(system((tx) => tx.unitBranding.create({ data: { ...data, id: newId() } }))).rejects.toThrow();
  });
});
