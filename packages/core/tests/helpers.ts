// Factories for integration tests; shared with the other packages through '@elisapart/core/testing'.
import type { EntryView } from '../src/platform/audit/entries';
import { recordHistoryPage } from '../src/platform/audit/history';
import type { AuthContext } from '../src/platform/rights/engine/types';
export {
  assignRole,
  createEmployeeRecord,
  createPasskey,
  createUnit,
  createUser,
  createUserWithPassword,
  dayFromToday,
  functionValue,
  functionValues,
  system,
} from '../src/testing/factories';
export { VirtualAuthenticator } from '../src/testing/virtual-authenticator';

/** A record's history as its History panel shows it to this reader (slice 2d): the newest 30 entries. */
export async function historyOf(ctx: AuthContext, type: string, id: string): Promise<EntryView[]> {
  return (await recordHistoryPage(ctx, type, id)).entries;
}
