// Slice 2f part 1 in a real browser: search (COM-06) and the archive (COM-24). The employee searches
// from the top bar and opens a PDF at the page where the word is; a cancelled task is found in the
// Archive and reopened by the admin.
import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { v7 } from 'uuid';
import { samplePdf } from '../../../packages/core/src/testing/sample-pdf';
import { dayFromToday, fixtures, shot, signIn } from './helpers';

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });

async function newTask(page: Page, title: string, assigneeUserId: string) {
  const { hotel } = fixtures();
  const id = v7();
  const made = await page.request.put(`/api/v1/tasks/${id}`, {
    data: { unitId: hotel, title, description: null, assigneeUserId, dueOn: dayFromToday(2), dueTime: null, reviewRequired: false },
    headers: origin(page),
  });
  expect(made.status()).toBe(201);
  return (await made.json()).data as { id: string; version: number; number: string };
}

test('search from the top bar: a task and a word inside a PDF, opened at its page', async ({ page, browser }) => {
  const { admin, employee } = fixtures();
  const tag = Date.now().toString(36).slice(-5);
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const task = await newTask(page, `Duschköpfe ${tag} entkalken`, employee.id);
  const bytes = samplePdf(3, `Entkalkung${tag} quartalsweise`);
  const upload = v7();
  const announced = await page.request.put(`/api/v1/uploads/${upload}`, {
    data: {
      fileName: `SOP Duschen ${tag}.pdf`,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      target: { recordType: 'Task', recordId: task.id, purpose: 'attachment' },
      onDuplicate: 'new',
    },
    headers: origin(page),
  });
  expect(announced.status()).toBe(200);
  const sent = await page.request.put(`/api/v1/uploads/${upload}/content`, {
    data: bytes,
    headers: { ...origin(page), 'content-type': 'application/octet-stream' },
  });
  expect(sent.status()).toBe(201);

  const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mine = await other.newPage();
  await signIn(mine, employee.email);
  await expect(mine.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  // On the phone the top bar has the search icon.
  await mine.getByRole('link', { name: 'Suche' }).click();
  await expect(mine.getByRole('heading', { level: 1, name: 'Suche' })).toBeVisible();
  const field = mine.getByLabel('Suchbegriff');
  await field.fill(`duschen ${tag}`);
  // The worker indexes the new task in the background: the search answers once it has.
  const hit = mine.locator('[data-hit="task"]').filter({ hasText: `Duschköpfe ${tag}` });
  await expect(async () => {
    await field.fill(`duschen ${tag} `);
    await field.fill(`duschen ${tag}`);
    await expect(hit).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await shot(mine, 'com06');
  // A word inside the PDF, on its third page.
  const fileHit = mine.locator('[data-hit="file"]');
  await expect(async () => {
    await field.fill(`entkalkung${tag} 3 `);
    await field.fill(`entkalkung${tag} 3`);
    await expect(fileHit).toContainText('Seite 3 öffnen', { timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await expect(fileHit).toContainText(`Entkalkung${tag} quartalsweise 3`);
  await shot(mine, 'com06-document-hit');
  await fileHit.click();
  await expect(mine.getByText('Seite 3 von 3').first()).toBeVisible();
  // Nothing found: the filters can be reset.
  await mine.goto(`/search?q=gibtesnicht${tag}&kind=hotel`);
  await expect(mine.getByText(`Keine Treffer für „gibtesnicht${tag}“`)).toBeVisible();
  await mine.getByRole('button', { name: 'Filter zurücksetzen' }).click();
  await other.close();
});

test('a completed task is in the Archive, opens marked archived, and can be reopened', async ({ page }) => {
  const { admin, employee } = fixtures();
  const tag = Date.now().toString(36).slice(-5);
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const task = await newTask(page, `Fenster ${tag} abdichten`, employee.id);
  const done = await page.request.post(`/api/v1/tasks/${task.id}/complete`, { data: { version: task.version }, headers: origin(page) });
  expect(done.status()).toBe(200);
  // On the phone "Archiv" is under "More".
  await page.goto('/archive');
  await expect(page.getByRole('heading', { level: 1, name: 'Archiv' })).toBeVisible();
  await page.getByLabel('Stichwort oder Nummer').fill(tag);
  await page.getByLabel('Stichwort oder Nummer').press('Enter');
  const row = page.locator('[data-archived]').filter({ hasText: `Fenster ${tag}` });
  await expect(row).toContainText('Erledigt');
  await shot(page, 'com24');
  await row.click();
  await expect(page.getByText(/^Archiviert · abgeschlossen am/)).toBeVisible();
  await page.getByRole('button', { name: 'Wieder öffnen' }).click();
  await page.getByLabel('Grund *').fill('Doch nötig');
  await page.getByRole('button', { name: 'Wieder öffnen' }).last().click();
  await expect(page.getByText(/^Archiviert · abgeschlossen am/)).toHaveCount(0);
});
