// Slice 1b-1 in a real browser: a Super Admin adds a hotel, starts a pilot, approves production on
// SA-17 and sees the stage on SA-03; switching a module off asks for a reason.
import { expect, test } from '@playwright/test';
import { fixtures, signIn } from './helpers';

test('a hotel goes from pilot to production through the approval', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

  await page.goto('/settings/hotels');
  await page.getByRole('button', { name: 'Neues Hotel anlegen' }).click();
  await page.getByLabel('Name *', { exact: true }).fill('Testhotel Werder');
  await page.getByLabel('Kurzname *').fill('Werder');
  await page.getByLabel('Code *', { exact: true }).fill('wer');
  await page.getByRole('button', { name: 'Anlegen', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hoteleinstellungen' })).toBeVisible();
  await expect(page.getByText('Testhotel Werder · Code WER').first()).toBeVisible();

  const roster = page.getByRole('listitem').filter({ hasText: 'Dienstplan & Zeit' });
  await page.getByRole('switch', { name: 'Dienstplan & Zeit eingeschaltet' }).click();
  await expect(roster.getByText('Test', { exact: true })).toBeVisible();
  await roster.getByRole('button', { name: 'Pilot starten' }).click();
  await expect(roster.getByText(/^Pilot · seit/)).toBeVisible();
  await expect(page.getByText('Pilot: echte Daten, noch nicht produktiv')).toBeVisible();

  await page.goto('/settings/rollout');
  await page.getByRole('button', { name: 'Produktion freigeben' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Hotel').selectOption({ label: 'Werder' });
  await expect(dialog.getByRole('checkbox', { name: /Dienstplan & Zeit/ })).toBeChecked();
  await dialog.getByRole('button', { name: 'Freigeben', exact: true }).click();
  await expect(page.getByText('Produktion freigegeben')).toBeVisible();

  await page.goto('/settings/hotels');
  await page.getByRole('link', { name: /Testhotel Werder/ }).click();
  await expect(roster.getByText(/^Produktion · seit/)).toBeVisible();
  await expect(page.getByText('Go-live erfasst')).toBeVisible();

  // Switching off asks for a reason first.
  await page.getByRole('switch', { name: 'Dienstplan & Zeit eingeschaltet' }).click();
  const confirm = page.getByRole('dialog');
  await confirm.getByRole('button', { name: 'Ausschalten' }).click();
  await expect(confirm.getByText('Pflichtfeld')).toBeVisible();
  await confirm.getByLabel('Grund *').fill('Test beendet');
  await confirm.getByRole('button', { name: 'Ausschalten' }).click();
  await expect(roster.getByText(/^Aus · ausgeschaltet am/)).toBeVisible();
});
