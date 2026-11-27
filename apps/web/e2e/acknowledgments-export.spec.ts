// Slice 2d part 3 in a real browser (phone viewport): "read and understood" for a file on a task
// (COM-31): the admin asks the employee from the file viewer; the employee confirms from "Open
// actions" on Home; the admin sees "1 of 1". Then the audit export to CSV, downloaded.
import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { v7 } from 'uuid';
import { samplePdf } from '../../../packages/core/src/testing/sample-pdf';
import { dayFromToday, fixtures, shot, signIn } from './helpers';

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });

async function taskWithFile(page: Page, title: string): Promise<{ taskId: string; fileName: string }> {
  const { hotel, employee } = fixtures();
  const taskId = v7();
  const made = await page.request.put(`/api/v1/tasks/${taskId}`, {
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
  const fileName = `Reinigungsstandards ${Date.now().toString(36).slice(-5)}.pdf`;
  const bytes = samplePdf(1, fileName);
  const upload = v7();
  const announced = await page.request.put(`/api/v1/uploads/${upload}`, {
    data: {
      fileName,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      target: { recordType: 'Task', recordId: taskId, purpose: 'attachment' },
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
  return { taskId, fileName };
}

test('a file on a task to read and understand: asked in the viewer, confirmed from Home, seen as confirmed', async ({ page, browser }) => {
  const { admin, employee } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const { taskId, fileName } = await taskWithFile(page, `Standards lesen ${Date.now().toString(36).slice(-5)}`);
  await page.goto(`/tasks/${taskId}`);
  const block = page.locator('[data-files-block]');
  await expect(block.locator('[data-file="ready"]').filter({ hasText: fileName.replace('.pdf', '') })).toBeVisible({ timeout: 20_000 });
  await block.getByRole('button', { name: new RegExp(fileName.replace('.pdf', '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  const section = page.locator('[data-file-acknowledgments]');
  await section.getByRole('button', { name: 'Bestätigung anfordern' }).click();
  const ask = page.locator('[data-ask-dialog]');
  await ask.getByLabel('Personen').click();
  await page.getByRole('dialog', { name: 'Person wählen' }).getByRole('button', { name: employee.name }).click();
  await expect(ask).toContainText(employee.name);
  await ask.getByLabel('Hinweis (optional)').fill('Bitte bis Freitag lesen');
  await shot(page, 'com31-ask');
  await page
    .getByRole('dialog', { name: 'Gelesen und verstanden anfordern' })
    .getByRole('button', { name: 'Anfordern', exact: true })
    .click();
  await expect(section.locator('[data-asked="PENDING"]')).toContainText(employee.name);
  await expect(section).toContainText('0 von 1 bestätigt');

  // The employee confirms from Home.
  const other = await browser.newContext({ locale: 'de-DE', viewport: page.viewportSize() ?? undefined });
  const mine = await other.newPage();
  await signIn(mine, employee.email);
  const actions = mine.locator('[data-open-actions]');
  await expect(actions).toContainText(`„${fileName}“ bestätigen`);
  await actions.getByRole('listitem').filter({ hasText: fileName }).getByRole('button', { name: 'Öffnen' }).click();
  const dialog = mine.locator('[data-confirm-dialog]');
  await expect(dialog).toContainText('Bitte bis Freitag lesen');
  const confirm = mine.getByRole('button', { name: 'Bestätigen' });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Ich habe das Dokument gelesen und verstanden').check();
  await shot(mine, 'com31');
  await confirm.click();
  await expect(actions.getByRole('listitem').filter({ hasText: fileName })).toHaveCount(0);
  await other.close();

  // The admin sees it confirmed.
  await page.reload();
  await block.getByRole('button', { name: new RegExp(fileName.replace('.pdf', '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  await expect(page.locator('[data-file-acknowledgments]')).toContainText('1 von 1 bestätigt');
  await expect(page.locator('[data-asked="ACKNOWLEDGED"]')).toContainText(employee.name);
});

test('the audit export: the filters on screen to CSV, made in the background, downloaded', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/audit');
  await page.getByRole('button', { name: 'Exportieren' }).click();
  const dialog = page.locator('[data-export-dialog]');
  await expect(dialog).toContainText('Änderungen');
  await dialog.getByLabel('CSV').check();
  await shot(page, 'sa13-export');
  await page.getByRole('dialog', { name: 'Audit exportieren' }).getByRole('button', { name: 'Exportieren' }).click();
  const ready = page.locator('[data-export="ready"]');
  await expect(ready).toBeVisible({ timeout: 30_000 });
  await shot(page, 'sa13-export-ready');
  const href = await ready.getByRole('link', { name: 'Herunterladen' }).getAttribute('href');
  const file = await page.request.get(href ?? '');
  expect(file.status()).toBe(200);
  expect(file.headers()['content-disposition']).toContain('attachment');
  expect((await file.text()).startsWith('﻿"Datum";"Uhrzeit"')).toBe(true);
});
