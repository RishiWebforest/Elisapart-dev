// Slice 2e part 3 in a real browser: My Approvals (COM-13, COM-14). A hotel's local list value waits
// for review; the header counts it; My Approvals lists it; the drawer is the review of SA-08 (the same
// rule); merged, it leaves the list, and opened again it reads "already decided".
import { expect, test, type Page } from '@playwright/test';
import { v7 } from 'uuid';
import { fixtures, shot, signIn } from './helpers';

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });

test('a local value waits in My Approvals and is merged from the drawer', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin, hotel } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const tag = Date.now().toString(36).slice(-5);
  const central = v7();
  const madeCentral = await page.request.put(`/api/v1/master-values/${central}`, {
    data: { listKey: 'employee-function', label: `Etagenleitung ${tag}` },
    headers: origin(page),
  });
  expect(madeCentral.status()).toBe(201);
  const local = v7();
  const label = `Etagenchefin ${tag}`;
  const madeLocal = await page.request.put(`/api/v1/master-values/${local}`, {
    data: { listKey: 'employee-function', label, unitId: hotel, centralMappingId: central },
    headers: origin(page),
  });
  expect(madeLocal.status()).toBe(201);

  await page.reload();
  const header = page.locator('[data-approvals-count]');
  await expect(header).toBeVisible();
  expect(Number(await header.getAttribute('data-approvals-count'))).toBeGreaterThan(0);
  await page
    .getByRole('link', { name: /^Meine Freigaben/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Meine Freigaben' })).toBeVisible();
  const row = page.locator('[data-approval]').filter({ hasText: label });
  await expect(row).toContainText('Lokaler Stammdatenwert');
  await shot(page, 'com13');
  const requestId = await row.getAttribute('data-approval');
  await row.getByRole('button', { name: 'Öffnen' }).click();

  const sheet = page.getByRole('dialog', { name: label });
  await sheet.getByLabel('Mit einem zentralen Wert zusammenführen').check();
  await expect(sheet.getByLabel('Zentraler Wert *')).toContainText(`Etagenleitung ${tag}`);
  await sheet.getByLabel('Begründung *').fill('Gleiche Aufgabe wie die zentrale Etagenleitung.');
  await shot(page, 'com14');
  await sheet.getByRole('button', { name: 'Entscheiden' }).click();
  await expect(page.locator('[data-approval]').filter({ hasText: label })).toHaveCount(0);

  // Opened again (as from its message): already decided.
  await page.goto(`/approvals?open=${requestId}`);
  const decided = page.getByRole('dialog', { name: label });
  await expect(decided).toContainText('Bereits entschieden von');
  await expect(decided).toContainText('Mit einem zentralen Wert zusammengeführt');
});
