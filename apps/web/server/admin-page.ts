// Loading an admin page's data: a refusal (403) or an unknown record (404) shows "not found", so a
// page never reveals that a record exists or that the person lacks a right.
import { isAppError } from '@elisapart/core';
import { forbidden, notFound } from 'next/navigation';

export async function orNotFound<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (isAppError(error) && (error.status === 403 || error.status === 404)) notFound();
    throw error;
  }
}

/**
 * Review 06, F-20: a section page (no record in the address) whose right is missing answers "no access",
 * as the page guard does for the menu's pages; an unknown record still answers "not found".
 */
export async function orNoAccess<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (isAppError(error) && error.status === 403) forbidden();
    if (isAppError(error) && error.status === 404) notFound();
    throw error;
  }
}

/**
 * A part of a page shown only to who holds its own right (a card of ADM-18): a refusal (403) leaves it out; an unknown
 * record still answers "not found".
 */
export async function orHidden<T>(load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    if (isAppError(error) && error.status === 403) return null;
    if (isAppError(error) && error.status === 404) notFound();
    throw error;
  }
}
