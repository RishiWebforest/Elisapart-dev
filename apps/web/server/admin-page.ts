// Loading an admin page's data: a refusal (403) or an unknown record (404) shows "not found", so a
// page never reveals that a record exists or that the person lacks a right.
import { isAppError } from '@elisapart/core';
import { notFound } from 'next/navigation';

export async function orNotFound<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (isAppError(error) && (error.status === 403 || error.status === 404)) notFound();
    throw error;
  }
}
