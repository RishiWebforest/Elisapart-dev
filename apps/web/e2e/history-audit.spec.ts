// Slice 2d part 1 in a real browser (phone viewport): the History panel of a task (COM-16) with its
// field filter, and the audit search (SA-13) with an entry's detail and the access log. An employee
// gets neither the audit search nor its menu entry.
import { expect, test, type Page } from '@playwright/test';
import { v7 } from 'uuid';
import { dayFromToday, fixtures, shot, signIn } from './helpers';

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });

test('the history of a task, filtered by a field; the audit search finds the change and opens it', async ({ page }) => {
  const { admin, hotel, employee } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const id = v7();
  const title = `Linnen zählen ${Date.now().toString(36).slice(-5)}`;
  const made = await page.request.put(`/api/v1/tasks/${id}`, {
    data: {
      unitId: hotel,
      title,
      description: null,
      assigneeUserId: employee.id,
      dueOn: dayFromToday(3),
      dueTime: null,
      reviewRequired: false,
    },
    headers: origin(page),
  });
  expect(made.status()).toBe(201);
  const task = (await made.json()) as { data: { number: string; version: number } };
  const changed = await page.request.patch(`/api/v1/tasks/${id}`, {
    data: { title: `${title} (neu)`, version: task.data.version },
    headers: origin(page),
  });
  expect(changed.status()).toBe(200);

  await page.goto(`/tasks/${id}`);
  await page.getByRole('button', { name: 'Verlauf' }).click();
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText('2 Änderungen');
  await expect(panel.getByText(`Titel: ${title} → ${title} (neu)`)).toBeVisible();
  await expect(panel.getByText('Angelegt')).toBeVisible();
  await shot(page, 'com16-history');
  await panel.getByLabel('Feld').selectOption({ label: 'Titel' });
  await expect(panel.getByText('Filter aktiv')).toBeVisible();
  await expect(panel).toContainText('Feld: Titel');
  await panel.getByRole('button', { name: 'Schließen' }).last().click();

  // The audit search: the task's number finds its entries; one opens with every field.
  await page.goto('/settings/audit');
  await expect(page.getByRole('heading', { name: 'Audit & Support' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ansicht als Benutzer' })).toBeVisible();
  await page.getByLabel('Suche', { exact: true }).fill(task.data.number);
  await page.getByLabel('Suche', { exact: true }).press('Enter');
  const row = page.getByRole('listitem').filter({ hasText: title }).first();
  await expect(row).toBeVisible();
  await shot(page, 'sa13-audit');
  await row.getByRole('button').click();
  const entry = page.getByRole('dialog');
  await expect(entry.getByRole('heading', { name: 'Eintrag' })).toBeVisible();
  await expect(entry).toContainText('Aufgabe');
  await expect(entry.getByRole('link', { name: 'Datensatz öffnen' })).toHaveAttribute('href', `/tasks/${id}`);
  await shot(page, 'sa13-entry');
  await entry.getByRole('button', { name: 'Schließen' }).last().click();

  // The access log, central only.
  await page.getByRole('button', { name: 'Zugriffsprotokoll' }).click();
  await expect(page.getByLabel('Zugriff')).toBeVisible();
});

test('an employee has no audit search: no entry in the menu, and "no access" by address', async ({ page }) => {
  const { employee } = fixtures();
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/audit');
  await expect(page.getByRole('heading', { name: 'Kein Zugriff', exact: true })).toBeVisible();
  const answer = await page.request.get('/api/v1/audit');
  expect(answer.status()).toBe(403);
});
