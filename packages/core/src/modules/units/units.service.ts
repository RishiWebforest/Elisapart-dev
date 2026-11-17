// Units (hotels and Central). Step 1 adds create, setup and code fixing with rights checks; for now
// this module holds only what the scaffold's tenancy tests need.
import type { Tx } from '../../db/scope';

export async function listUnitsInScope(tx: Tx) {
  return tx.unit.findMany({ orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] });
}
