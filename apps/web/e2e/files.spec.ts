// Slice 2c part 1 in a real browser: files on a task (COM-18 upload, the files block). The employee adds
// a photo; the worker checks it (memory scanner); it can be downloaded. Too large and a kind not
// allowed are refused in the dialog; the same file again offers the existing one; a 15 MB PDF goes
// through the whole way (the framework buffers request bodies: this proves the size the setting allows).
import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { v7 } from 'uuid';
import { samplePdf } from '../../../packages/core/src/testing/sample-pdf';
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
  // The task's history (COM-16, slice 2d) names the file.
  await page.getByRole('button', { name: 'Verlauf' }).first().click();
  await expect(page.getByRole('dialog').getByText('Datei: dusche.jpg')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Schließen' }).last().click();
  await shot(page, 'com10-files');
  // A tap opens the viewer; its download is the original.
  await block.getByRole('button', { name: /dusche\.jpg/ }).click();
  const link = page.locator('[data-file-viewer]').locator('..').locator('..').getByRole('link', { name: 'Herunterladen' });
  const download = await page.request.get((await link.getAttribute('href')) ?? '');
  expect(download.status()).toBe(200);
  expect(download.headers()['content-disposition']).toContain('attachment');
  expect(Buffer.from(await download.body()).equals(photo)).toBe(true);
  await page.getByRole('button', { name: 'Schließen', exact: true }).click();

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

test('the viewer: pages of a PDF, a new version, an older one, the facts edited, removed from the task', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const taskId = await taskFor(page, `Brandschutz lesen ${Date.now().toString(36).slice(-5)}`);
  await page.goto(`/tasks/${taskId}`);
  await page.getByRole('button', { name: 'Dateien hinzufügen' }).click();
  const dialog = page.locator('[data-upload-dialog]');
  await dialog
    .locator('[data-file-input]')
    .setInputFiles([{ name: 'Brandschutz.pdf', mimeType: 'application/pdf', buffer: samplePdf(3, `Brandschutz ${Date.now()}`) }]);
  await page.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(dialog.locator('[data-upload-item="done"]')).toBeVisible();
  await page.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  const block = page.locator('[data-files-block]');
  // Checked and drawn by the worker: the tile shows the first page small.
  await expect(block.locator('li img')).toBeVisible({ timeout: 30_000 });
  await block.getByRole('button', { name: /Brandschutz\.pdf/ }).click();
  const viewer = page.locator('[data-file-viewer]');
  await expect(viewer.locator('[data-page]')).toHaveText('Seite 1 von 3');
  await viewer.getByRole('button', { name: 'Nächste Seite' }).click();
  await expect(viewer.locator('[data-page]')).toHaveText('Seite 2 von 3');
  await expect
    .poll(() => viewer.locator('[data-preview="ready"] img').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(100);
  await shot(page, 'com17-viewer');

  // A new version, from the viewer.
  await page.getByRole('button', { name: 'Neue Version hochladen' }).click();
  const upload = page.locator('[data-upload-dialog]');
  await upload
    .locator('[data-file-input]')
    .setInputFiles([{ name: 'Brandschutz 2027.pdf', mimeType: 'application/pdf', buffer: samplePdf(2, `Neu ${Date.now()}`) }]);
  await upload.getByLabel('Was hat sich geändert? (optional)').fill('Fluchtwege neu');
  await page.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(upload.locator('[data-upload-item="done"]')).toBeVisible();
  await page.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  const versions = viewer.locator('[data-versions] li');
  await expect(versions).toHaveCount(2);
  await expect(versions.first()).toContainText('Fluchtwege neu');
  await expect(versions.first()).toContainText('Aktuell gültig');
  await versions.last().getByRole('button').click();
  await expect(viewer).toContainText('Du siehst Version 1');
  await shot(page, 'com17-older');
  await page.getByRole('button', { name: 'Zur aktuellen Version' }).click();
  await expect(viewer).not.toContainText('Du siehst Version 1');

  // The facts, then remove from this task (inside the viewer: the task page has its own "Bearbeiten").
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Bearbeiten' }).click();
  await viewer.getByLabel('Titel').fill('Brandschutzordnung Haus 1');
  await viewer.getByLabel('Tags').fill('Sicherheit, Haus 1');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet.getByRole('heading', { name: 'Brandschutzordnung Haus 1' })).toBeVisible();
  await expect(viewer).toContainText('Sicherheit, Haus 1');
  await sheet.getByRole('button', { name: 'Entfernen' }).click();
  await viewer.getByLabel('Grund (optional)').fill('Gilt nicht für diese Aufgabe');
  await sheet.getByRole('button', { name: 'Entfernen' }).click();
  await expect(block).toContainText('Noch keine Dateien.');
  await page.goto(page.url());
  await page.getByRole('button', { name: 'Verlauf' }).first().click();
  await expect(page.getByRole('dialog').getByText('Verknüpfung entfernt')).toBeVisible();
  await expect(page.getByRole('dialog').getByText('Datei: Brandschutzordnung Haus 1').first()).toBeVisible();
});

/** A 1×1 PNG: the smallest picture the portal can draw a logo from. */
const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('a hotel logo for the dark sidebar, seen by the hotel’s employee; a document type that needs a validity date', async ({
  page,
  browser,
}) => {
  const { admin, employee, hotel } = fixtures();
  await page.setViewportSize({ width: 1440, height: 1024 });
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

  // The logo on hotel settings (SA-03).
  await page.goto(`/settings/hotels/${hotel}`);
  const dark = page.locator('[data-logo="dark"]');
  await expect(dark).toContainText('Logo der Gruppe (Standard)');
  await dark.getByRole('button', { name: 'Hochladen' }).click();
  const dialog = page.locator('[data-upload-dialog]');
  await dialog.locator('[data-file-input]').setInputFiles([{ name: 'logo-dunkel.png', mimeType: 'image/png', buffer: tinyPng }]);
  await page.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(dialog.locator('[data-upload-item="done"]')).toBeVisible();
  await page.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  await expect(dark.locator('img')).toBeVisible({ timeout: 30_000 });
  await shot(page, 'sa03-logo');

  // The rule of a document type (SA-08): "Nachweis" needs a validity date.
  await page.goto('/settings/master-data?list=document-type');
  await page.getByRole('row').filter({ hasText: 'Nachweis' }).getByRole('button', { name: 'Nachweis' }).click();
  const rule = page.locator('[data-document-type-rules] select');
  await expect(rule).toBeVisible();
  await Promise.all([
    page.waitForResponse((response) => response.url().includes('/api/v1/admin/document-types/') && response.request().method() === 'PUT'),
    rule.selectOption('REQUIRED'),
  ]);

  // The employee: the hotel's logo in the sidebar; a proof with its date.
  const other = await browser.newContext({ locale: 'de-DE', viewport: { width: 1440, height: 1024 } });
  const mine = await other.newPage();
  await signIn(mine, employee.email);
  await expect(mine.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await expect(mine.locator('aside img[data-logo-shown]')).toHaveAttribute('data-logo-shown', 'hotel');
  const taskId = await taskFor(page, `Hygieneschulung ${Date.now().toString(36).slice(-5)}`);
  await mine.goto(`/tasks/${taskId}`);
  await mine.getByRole('button', { name: 'Dateien hinzufügen' }).click();
  const upload = mine.locator('[data-upload-dialog]');
  await upload
    .locator('[data-file-input]')
    .setInputFiles([{ name: 'Bescheinigung.pdf', mimeType: 'application/pdf', buffer: samplePdf(1, 'Bescheinigung') }]);
  await upload.getByLabel('Dokumenttyp').selectOption({ label: 'Nachweis' });
  await mine.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(upload).toContainText('Dieser Dokumenttyp braucht ein Gültigkeitsdatum.');
  const day = dayFromToday(60);
  await upload.getByLabel('Gültig bis *').fill(day.split('-').reverse().join('.'));
  await mine.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(upload.locator('[data-upload-item="done"]')).toBeVisible();
  await mine.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  await mine
    .locator('[data-files-block]')
    .getByRole('button', { name: /Bescheinigung\.pdf/ })
    .click();
  await expect(mine.locator('[data-valid-until]')).toHaveText(day.split('-').reverse().join('.'));
  await other.close();

  // Back to how it was for the other flows.
  await page.goto('/settings/master-data?list=document-type');
  await page.getByRole('row').filter({ hasText: 'Nachweis' }).getByRole('button', { name: 'Nachweis' }).click();
  await Promise.all([
    page.waitForResponse((response) => response.url().includes('/api/v1/admin/document-types/') && response.request().method() === 'PUT'),
    page.locator('[data-document-type-rules] select').selectOption('NONE'),
  ]);
});
