// Rule X-19 (review 04, decision 7): a record made under an id from the page answers plainly when that id
// exists already. The service reads first ("is it there?") and answers; the database is what holds when
// two requests arrive at the same moment, or when the id belongs to a record the caller's scope hides.
// Then the insert is refused, and this turns the refusal into the answer the read would have given:
// the record, if this caller made it or may see it; otherwise "not found". Never a database error, and
// never "this name is taken" for an id.
import { isSameId } from '../db/conflicts';
import { AppError } from './errors';

/**
 * For the `.catch` of a create: `reread` looks again, in a transaction of its own, and returns what the
 * first read returns for this caller, or null when the record is not theirs to get. Any other error is
 * thrown on unchanged.
 */
export async function sameIdAgain<T>(error: unknown, reread: () => Promise<T | null>): Promise<T> {
  if (!isSameId(error)) throw error;
  const found = await reread();
  if (found === null) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  return found;
}
