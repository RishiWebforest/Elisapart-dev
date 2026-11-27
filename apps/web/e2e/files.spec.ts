// Slice 2c part 1 in a real browser: files on a task (COM-18 upload, the files block). The employee adds
// a photo; the worker checks it (memory scanner); it can be downloaded. Too large and a kind not
// allowed are refused in the dialog; the same file again offers the existing one; a 15 MB PDF goes
// through the whole way (the framework buffers request bodies: this proves the size the setting allows).
import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { v7 } from 'uuid';
import { dayFromToday, fixtures, shot, signIn } from './helpers';

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2048)]);

async function taskFor(page: Page, title: string): Promise<string> {
  const { hotel, employee } = fixtures();
  const id = v7();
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
  return id;
}

test('a photo on a task: added from the phone, checked, downloaded; refusals and the same file again', async ({ page, browser }) => {
  const { admin, employee } = fixtures();
  const other = await browser.newContext({ locale: 'de-DE' });
  const adminPage = await other.newPage();
  await signIn(adminPage, admin.email);
  await expect(adminPage.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const title = `Duschköpfe Haus 2 ${Date.now().toString(36).slice(-5)}`;
  const taskId = await taskFor(adminPage, title);
  await other.close();

  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto(`/tasks/${taskId}`);
  const block = page.locator('[data-files-block]');
  await expect(block).toContainText('Noch keine Dateien.');
  await page.getByRole('button', { name: 'Dateien hinzufügen' }).click();
  const dialog = page.locator('[data-upload-dialog]');
  await expect(dialog).toContainText('PDF, JPG, PNG, WEBP, DOCX, XLSX, CSV · max. 20 MB');
  const photo = jpeg();
  await dialog.locator('[data-file-input]').setInputFiles([
    { name: 'dusche.jpg', mimeType: 'image/jpeg', buffer: photo },
    { name: 'setup.exe', mimeType: 'application/octet-stream', buffer: randomBytes(100) },
    { name: 'riesig.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(21 * 1024 * 1024, 1) },
  ]);
  await expect(dialog.locator('[data-upload-item="error"]').filter({ hasText: 'setup.exe' })).toContainText('nicht erlaubt');
  await expect(dialog.locator('[data-upload-item="error"]').filter({ hasText: 'riesig.pdf' })).toContainText('Zu groß');
  await shot(page, 'com18-too-large');
  await page.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(dialog.locator('[data-upload-item="done"]')).toContainText('dusche.jpg');
  await page.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  // The worker checks it; the block looks again by itself.
  await expect(block.locator('li').filter({ hasText: 'dusche.jpg' })).toBeVisible();
  await expect(block.locator('[data-file="ready"]').filter({ hasText: 'dusche.jpg' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Datei hinzugefügt: dusche.jpg')).toBeVisible();
  await shot(page, 'com10-files');
  const link = block.locator('a').filter({ hasText: 'dusche.jpg' });
  const download = await page.request.get((await link.getAttribute('href')) ?? '');
  expect(download.status()).toBe(200);
  expect(download.headers()['content-disposition']).toContain('attachment');
  expect(Buffer.from(await download.body()).equals(photo)).toBe(true);

  // The same photo again: the dialog offers the file that is there.
  await page.getByRole('button', { name: 'Dateien hinzufügen' }).click();
  await dialog.locator('[data-file-input]').setInputFiles([{ name: 'nochmal.jpg', mimeType: 'image/jpeg', buffer: photo }]);
  await page.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(dialog.locator('[data-duplicate]')).toContainText('Die gleiche Datei gibt es schon.');
  await shot(page, 'com18-duplicate');
  await dialog.getByRole('button', { name: 'Vorhandene Datei verknüpfen' }).click();
  await expect(dialog.locator('[data-upload-item="done"]')).toBeVisible();
  await page.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  await expect(block.locator('li')).toHaveCount(1);
});

test('a 15 MB PDF travels the whole way', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const taskId = await taskFor(page, `Großes Handbuch ${Date.now().toString(36).slice(-5)}`);
  await page.goto(`/tasks/${taskId}`);
  await page.getByRole('button', { name: 'Dateien hinzufügen' }).click();
  const big = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(15 * 1024 * 1024)]);
  const dialog = page.locator('[data-upload-dialog]');
  await dialog.locator('[data-file-input]').setInputFiles([{ name: 'Handbuch.pdf', mimeType: 'application/pdf', buffer: big }]);
  await page.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(dialog.locator('[data-upload-item="done"]')).toContainText('Handbuch.pdf', { timeout: 60_000 });
});
