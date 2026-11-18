import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import pg from 'pg';

export const PASSWORD = 'e2e password long enough';

export interface Fixtures {
  hotel: string;
  admin: { id: string; email: string };
  employee: { id: string; email: string };
  invitationLink: string;
}

export const fixtures = (): Fixtures => JSON.parse(readFileSync(resolve(import.meta.dirname, '.fixtures.json'), 'utf8')) as Fixtures;

export async function signIn(page: Page, email: string, password = PASSWORD, path = '/login'): Promise<void> {
  await page.goto(path);
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
}

/** A query as the database owner, for what a person can't do through the screens (time passing). */
export async function ownerQuery(sql: string, params: unknown[] = []): Promise<void> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
  await client.connect();
  try {
    await client.query(sql, params);
  } finally {
    await client.end();
  }
}
