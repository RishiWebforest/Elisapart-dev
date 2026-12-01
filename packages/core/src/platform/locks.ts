// Row locks shared by several modules. The order in which a transaction takes them is fixed, and
// AGENT.md §4 is where it is written down ("One order for locks", with the table of every function that
// checks and then writes): the employee, the hotel, the person (the lower id first when it needs two),
// the session, the role, then a single record of its own (a task, a department, a task series, a master
// list); an approval request comes after the record it is about. Two transactions that follow one order
// wait for each other; they never deadlock.
import type { Tx } from '../db/scope';

/**
 * The lock that stands for one person: changes to their roles and rights, their password, their
 * sessions and devices, and their account happen one after the other, so each sees the other's result.
 * Held until the transaction ends.
 *
 * FOR NO KEY UPDATE, not FOR UPDATE: a row that only refers to the person (a foreign key such as
 * "ended by", "granted by", or the user of a security event) does not wait for this lock. With FOR
 * UPDATE two admins who changed each other's roles at the same moment each waited for the other's own
 * row and ended in a deadlock (review 03, F-19).
 */
export async function lockPerson(tx: Tx, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
}

/**
 * The lock that stands for one role. A change that depends on who holds it (deactivating) takes it
 * `exclusive`; giving the role to someone takes it shared, so many people can be given the same role
 * at once while none of them passes a deactivation (review 03, F-18).
 */
export async function lockRole(tx: Tx, roleId: string, mode: 'shared' | 'exclusive'): Promise<void> {
  if (mode === 'exclusive') await tx.$queryRaw`SELECT 1 AS locked FROM roles WHERE id = ${roleId}::uuid FOR NO KEY UPDATE`;
  else await tx.$queryRaw`SELECT 1 AS locked FROM roles WHERE id = ${roleId}::uuid FOR SHARE`;
}

/**
 * The lock that stands for one master list (slice 2a, rule MD-8): every change to a value of the list
 * takes it first, so two changes to one list happen one after the other. That is what makes "is this
 * name free, and no synonym of a central value?" hold for two requests at the same moment, and it lets
 * a change that touches two values (merge, replacement) read both without a second lock. An advisory
 * lock, because the app role may not lock the rows of `master_lists`, which it only reads.
 */
export async function lockMasterList(tx: Tx, listKey: string, mode: 'exclusive' | 'shared' = 'exclusive'): Promise<void> {
  // Shared: a record takes a value of the list (E-10). Many may at once; none passes a change to the
  // list, such as a merge that moves the records of a value.
  if (mode === 'shared')
    await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`master-list:${listKey}`}, 0))::text AS locked`;
  else await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`master-list:${listKey}`}, 0))::text AS locked`;
}
