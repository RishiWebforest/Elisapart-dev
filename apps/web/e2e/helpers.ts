import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import pg from 'pg';

export const PASSWORD = 'e2e password long enough';

export interface Fixtures {
  hotel: string;
  admin: { id: string; email: string };
  employee: { id: string; email: string; name: string };
  support: { id: string; email: string };
  invitationLink: string;
  /** Review 05 fixes, F-41: the people of the step 3 flows (`e2e/step-3-people.spec.ts`). */
  step3: { laura: string; paul: string; nina: string; hanna: string; olafEmployee: string; uwe: string };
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

/** One statement in the system scope (row-level security as the services' own setup has it), as the owner. */
export async function systemQuery(sql: string, params: unknown[] = []): Promise<void> {
  await systemRows(sql, params);
}

/** The same, answering the rows. */
export async function systemRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.scope', 'system', true)`);
    const result = await client.query(sql, params);
    await client.query('COMMIT');
    return result.rows as T[];
  } finally {
    await client.end();
  }
}

/**
 * With E2E_SHOTS set to a folder, saves the page at phone width and at desktop width, for comparing a
 * screen with its design. Does nothing otherwise.
 */
export async function shot(page: Page, name: string): Promise<void> {
  const folder = process.env.E2E_SHOTS;
  if (!folder) return;
  const phone = page.viewportSize();
  await page.screenshot({ path: `${folder}/${name}-mobile.png`, fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.screenshot({ path: `${folder}/${name}-desktop.png`, fullPage: true });
  if (phone) await page.setViewportSize(phone);
}

/**
 * The calendar day (YYYY-MM-DD, Berlin) a number of days from today, counted on the calendar. A flow
 * takes its dates from here and never writes one out that the clock will pass.
 */
export function dayFromToday(offset: number): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
  const day = new Date(`${today}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

/**
 * The phone's menu (COM-05): Home and Tasks are in the bottom bar, every other entry is in the "More"
 * sheet. Opens the sheet and returns it; a person with nothing beyond the bar has no "More" button.
 */
export async function openMore(page: Page) {
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  return page.getByRole('dialog', { name: 'Mehr' });
}

/** A stored day (YYYY-MM-DD) as a person types it into a date field: DD.MM.YYYY (rule DT-1). */
export const typedDay = (day: string): string => day.slice(0, 10).split('-').reverse().join('.');

/**
 * Fills a day-and-time field (U-11) from a value like 2026-12-01T14:30: the day goes into the field
 * the label names, the clock time into the one beside it.
 */
export async function fillMoment(scope: Page | Locator, label: string, value: string): Promise<void> {
  const day = scope.getByLabel(label);
  await day.fill(typedDay(value));
  const id = await day.getAttribute('id');
  await scope.locator(`#${id}-time`).fill(value.slice(11, 16));
}

/**
 * Picks a person or a value in a picker field (U-13): opens the field, types the search text into the
 * sheet and takes the first result that carries it. `field` is the field's button, e.g.
 * `page.getByLabel('Zuständig *')`.
 */
export async function pick(page: Page, field: Locator, text: string): Promise<void> {
  await field.click();
  const sheet = page
    .locator('dialog[open]')
    .filter({ has: page.locator('[data-picker]') })
    .last();
  await sheet.getByRole('searchbox').fill(text);
  await sheet.locator('[data-pick]').filter({ hasText: text }).first().click();
  await sheet.waitFor({ state: 'hidden' });
}
