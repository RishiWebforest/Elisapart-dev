// Slice 2f part 2 in a real browser: saved views (COM-19). The admin hides two columns of Employees and
// saves the view; publishes a view of My Tasks as the hotel's default; the employee's list opens with it
// and the employee's change becomes a personal copy.
import { expect, test, type Page } from '@playwright/test';
import { fixtures, shot, signIn } from './helpers';

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });

test('a saved view of Employees with two columns hidden, opened again from its address', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin } = fixtures();
  const tag = Date.now().toString(36).slice(-5);
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/admin/employees');
  await page.getByRole('button', { name: 'Ansicht', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Ansicht & Spalten' });
  await sheet.getByRole('switch', { name: 'Funktion anzeigen' }).click();
  await sheet.getByRole('switch', { name: 'Hotels anzeigen' }).click();
  await sheet.getByRole('switch', { name: 'Arbeitszeitmodell anzeigen' }).click();
  // Past the hidden Funktion and Arbeitszeitmodell and past Status: Status comes first.
  for (let step = 0; step < 3; step += 1) await sheet.getByRole('button', { name: 'Abteilung nach unten' }).click();
  await sheet.getByLabel('Name der Ansicht').fill(`Front office ${tag}`);
  await shot(page, 'com19');
  await sheet.getByRole('button', { name: 'Als neue Ansicht speichern' }).click();
  await expect(page).toHaveURL(/view=/);
  const headings = page.locator('thead th');
  await expect(headings.filter({ hasText: 'Funktion' })).toHaveCount(0);
  await expect(headings.filter({ hasText: 'Hotels' })).toHaveCount(0);
  await expect(headings.filter({ hasText: 'Arbeitszeitmodell' })).toHaveCount(0);
  await expect(headings.nth(1)).toContainText('Status');
  await expect(headings.nth(2)).toContainText('Abteilung');
  // Opened again by its address alone: the same columns.
  const url = page.url();
  await page.goto('/admin/employees?view=none');
  await expect(page.locator('thead th').filter({ hasText: 'Funktion' })).toHaveCount(1);
  await page.goto(url);
  await expect(page.locator('thead th').filter({ hasText: 'Funktion' })).toHaveCount(0);
  // Deleted: the list's own columns again.
  await page.getByRole('button', { name: 'Ansicht', exact: true }).click();
  await page.getByRole('dialog', { name: 'Ansicht & Spalten' }).getByRole('button', { name: 'Ansicht löschen' }).click();
  await expect(page.locator('thead th').filter({ hasText: 'Funktion' })).toHaveCount(1);
});

test('a view of My Tasks published for the hotel opens for the employee; a change becomes a personal copy', async ({ page, browser }) => {
  const { admin, employee, hotel } = fixtures();
  const tag = Date.now().toString(36).slice(-5);
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/tasks?tab=history');
  await page.getByRole('button', { name: 'Ansicht', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Ansicht & Spalten' });
  await sheet.getByLabel('Name der Ansicht').fill(`Verlauf ${tag}`);
  await sheet.getByLabel('Veröffentlichen für …').selectOption(`unit:${hotel}`);
  await sheet.getByRole('button', { name: /Als Standard veröffentlichen|Bisherigen Standard ersetzen/ }).click();
  // A default from an earlier run: the second press replaces it.
  if (await sheet.getByRole('button', { name: 'Bisherigen Standard ersetzen' }).isVisible()) {
    await sheet.getByRole('button', { name: 'Bisherigen Standard ersetzen' }).click();
  }
  await expect(page).toHaveURL(/view=/);
  const published = new URL(page.url()).searchParams.get('view') as string;
  try {
    const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mine = await other.newPage();
    await signIn(mine, employee.email);
    await expect(mine.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
    await mine.goto('/tasks');
    await expect(mine.getByRole('link', { name: /^Verlauf/ })).toHaveAttribute('aria-current', 'page');
    await mine.getByRole('button', { name: 'Ansicht', exact: true }).click();
    const own = mine.getByRole('dialog', { name: 'Ansicht & Spalten' });
    await expect(own).toContainText('Zentrale Standardansicht');
    await own.getByLabel('Sortierung').selectOption('-updated');
    await own.getByLabel('Name der Ansicht').fill(`Meine ${tag}`);
    await shot(mine, 'com19-copy');
    await own.getByRole('button', { name: 'Als neue Ansicht speichern' }).click();
    await expect(mine).toHaveURL(/view=/);
    await mine.getByRole('button', { name: 'Ansicht', exact: true }).click();
    await expect(mine.getByRole('dialog', { name: 'Ansicht & Spalten' }).getByLabel('Gespeicherte Ansicht')).toContainText(
      `Meine ${tag} · Persönlich`,
    );
    await other.close();
  } finally {
    // The hotel's default must not change what other flows see.
    const views = await page.request.get(`/api/v1/saved-views?list=tasks&unit=${hotel}`);
    const version = ((await views.json()).data.views as { id: string; version: number }[]).find((view) => view.id === published)?.version;
    if (version) await page.request.delete(`/api/v1/saved-views/${published}`, { data: { version }, headers: origin(page) });
  }
});
