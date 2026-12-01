// Slice 2h part 3 in a real browser: backups and restore tests on System status (SA-16). A run is reported
// with the server command, as the hosting side does it; the tile shows it; a failed run and an overdue
// backup show as banners and the failure reaches the Info Board; a restore test is recorded by hand and
// the next one is due the set days later.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { dayFromToday, fixtures, shot, signIn } from './helpers';

const CORE = resolve(import.meta.dirname, '../../../packages/core');
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const shown = (day: string) => day.split('-').reverse().join('.');

/** `pnpm cli ops backup-run …`, against the database of this run. */
function report(args: string[]): string {
  return execFileSync(resolve(CORE, 'node_modules/.bin/tsx'), ['scripts/cli.ts', 'ops', 'backup-run', ...args], {
    cwd: CORE,
    env: process.env,
    encoding: 'utf8',
  });
}

test('a reported backup shows on System status; a failed and an overdue one warn; a restore test is recorded', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/system');
  const tiles = page.getByTestId('status-tiles');
  // Until the hosting side reports a backup, nothing is shown as missing.
  await expect(tiles).toContainText('Datenbanksicherungnoch keine gemeldet');
  await expect(tiles).toContainText('Wiederherstellungstestnoch keiner erfasst');
  await expect(page.locator('[data-backup-banner]')).toHaveCount(0);
  await expect(page.locator('[data-restore-banner]')).toHaveCount(0);

  expect(
    report([
      '--kind',
      'database',
      '--state',
      'succeeded',
      '--started',
      ago(35),
      '--finished',
      ago(30),
      '--location',
      'backups/db/latest.dump',
      '--size',
      '734003200',
    ]),
  ).toContain('Backup run recorded: DATABASE SUCCEEDED');
  await page.reload();
  await expect(page.locator('[data-backup="DATABASE"]')).toContainText('Aktuell');
  await expect(page.locator('[data-backup="DATABASE"]')).toContainText('backups/db/latest.dump');
  await expect(tiles).not.toContainText('Datenbanksicherungnoch keine gemeldet');

  // A failed run: a banner with the reason and the last valid backup, and a message on the Info Board.
  report(['--kind', 'database', '--state', 'failed', '--started', ago(6), '--finished', ago(5), '--error', 'no space left on device']);
  // Documents: the last successful backup is older than its hours.
  report(['--kind', 'files', '--state', 'succeeded', '--started', ago(30 * 60 + 5), '--finished', ago(30 * 60)]);
  await page.reload();
  const failed = page.locator('[data-backup-banner="DATABASE"]');
  await expect(failed).toContainText('Die Datenbanksicherung vom');
  await expect(failed).toContainText('(no space left on device)');
  await expect(failed).toContainText('Die letzte gültige Sicherung ist vom');
  await expect(page.locator('[data-backup="DATABASE"]')).toContainText('Fehlgeschlagen');
  await expect(page.getByRole('status').filter({ hasText: 'Dokumentensicherung überfällig' })).toContainText('Seit mehr als 26 Stunden');
  await shot(page, 'sa16-backups');
  // No sideways scrolling on the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // BK-7 (review 04): a restore test that failed: a red banner, and a new test is due now.
  const sheet = page.getByRole('dialog', { name: 'Wiederherstellungstest erfassen' });
  await page.getByRole('button', { name: 'Wiederherstellungstest erfassen' }).first().click();
  await sheet.getByLabel('Nicht bestanden').check();
  await sheet.getByLabel('Notizen').fill('Die Wiederherstellung brach ab.');
  await sheet.getByRole('button', { name: 'Erfassen' }).click();
  const failedTest = page.locator('[data-restore-banner="FAILED"]');
  await expect(failedTest).toContainText('wurde nicht bestanden. Die Sicherungen sind möglicherweise nicht verwendbar.');
  await expect(page.getByRole('alert').filter({ hasText: 'Der letzte Wiederherstellungstest wurde nicht bestanden' })).toBeVisible();
  await expect(page.getByTestId('restore-next')).toHaveText('Nächster Test: jetzt fällig, bis ein bestandener Test erfasst ist.');
  await shot(page, 'sa16-restore-failed');

  // "Record restore test": today, the reported backup, passed. The red banner goes.
  await page.getByRole('button', { name: 'Wiederherstellungstest erfassen' }).first().click();
  await sheet.getByLabel('Bestanden', { exact: true }).check();
  await expect(sheet.getByLabel('Welche Sicherung *')).toContainText('Datenbank ·');
  await sheet.getByLabel('Notizen').fill('In die Testumgebung zurückgespielt, Anmeldung und drei Dokumente geprüft.');
  await shot(page, 'sa16-restore-test');
  await sheet.getByRole('button', { name: 'Erfassen' }).click();
  const tests = page.getByTestId('restore-tests');
  await expect(tests).toContainText(`${shown(dayFromToday(0))} · Datenbank ·`);
  await expect(tests).toContainText('Bestanden');
  await expect(page.getByTestId('restore-next')).toHaveText(`Nächster Test fällig am ${shown(dayFromToday(90))}`);
  await expect(failedTest).toHaveCount(0);
  await expect(tiles).toContainText(`Wiederherstellungstest${shown(dayFromToday(0))}`);

  await expect(async () => {
    await page.goto('/inbox');
    await expect(page.getByText('Datenbanksicherung fehlgeschlagen').first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });

  // The next backups work again: the warnings go.
  report(['--kind', 'database', '--state', 'succeeded', '--started', ago(2), '--finished', ago(1)]);
  report(['--kind', 'files', '--state', 'succeeded', '--started', ago(2), '--finished', ago(1)]);
  await page.goto('/settings/system');
  await expect(page.locator('[data-backup-banner]')).toHaveCount(0);
  await expect(page.locator('[data-backup="FILES"]')).toContainText('Aktuell');
});
