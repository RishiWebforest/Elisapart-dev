// Slice 2h part 2 in a real browser: Interfaces (SA-12) and the processor register (SA-28). The built
// services with their state and "Check now"; an outage as a banner and, once it works again, "connection
// restored"; a service added to the register, documented with its two documents and its date; an
// interface that sends personal data stays off until then.
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { samplePdf } from '../../../packages/core/src/testing/sample-pdf';
import { fixtures, shot, signIn } from './helpers';

/** A statement as the system: row-level security is forced, so even the owner changes nothing without a scope. */
async function asSystem(sql: string, params: unknown[] = []): Promise<void> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.scope', 'system', true)`);
    const result = await client.query(sql, params);
    await client.query('COMMIT');
    if (result.rowCount !== 1) throw new Error(`expected one row, changed ${result.rowCount}`);
  } finally {
    await client.end();
  }
}

async function upload(page: Page, purpose: 'agreement' | 'privacy', name: string) {
  const sheet = page.getByRole('dialog').filter({ has: page.locator('[data-document]') });
  await sheet.locator(`[data-document="${purpose}"]`).getByRole('button', { name: 'Hochladen' }).click();
  const dialog = page.locator('[data-upload-dialog]');
  await dialog
    .locator('[data-file-input]')
    .setInputFiles([{ name, mimeType: 'application/pdf', buffer: samplePdf(1, `${name} ${Date.now()}`) }]);
  await page.getByRole('button', { name: 'Hochladen (1 Datei)' }).click();
  await expect(dialog.locator('[data-upload-item="done"]')).toBeVisible();
  await page.getByRole('button', { name: 'Schließen', exact: true }).last().click();
  await expect(sheet.locator(`[data-document="${purpose}"]`)).toContainText(name);
}

test('the built services with their state; "Check now"; an outage and "connection restored"', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.getByRole('link', { name: 'Schnittstellen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Schnittstellen' })).toBeVisible();
  for (const name of ['E-Mail-Versand', 'Push-Dienst', 'Dateiablage', 'Virenprüfung']) {
    await expect(page.getByRole('row').filter({ hasText: name })).toContainText('alle Hotels');
  }

  await page.getByRole('button', { name: 'Dateiablage' }).click();
  const drawer = page.getByRole('dialog').filter({ hasText: 'Läuft hier als' });
  await expect(drawer).toContainText('Ohne diesen Dienst läuft das Portal nicht.');
  await expect(drawer.getByRole('switch')).toHaveCount(0);
  await drawer.getByRole('button', { name: 'Jetzt prüfen' }).click();
  await expect(drawer.getByTestId('check-result')).toHaveText('Prüfung erfolgreich');
  await expect(drawer.getByTestId('interface-detail')).toContainText('Aktiv');
  await shot(page, 'sa12-detail');
  await drawer.getByRole('button', { name: 'Schließen' }).last().click();

  // An outage, as the regular check leaves it after the set number of failures.
  await asSystem(
    `UPDATE interface_connections SET health = 'ERROR', consecutive_failures = 3, last_error_at = now(), last_check_at = now(),
            last_error = 'the scanner cannot be reached', outage_notified_at = now() - interval '10 minutes'
      WHERE interface_key = 'email' AND unit_id IS NULL`,
  );
  await page.reload();
  await expect(page.locator('[data-outage="email"]')).toContainText('Die Systemadministration wurde benachrichtigt');
  await expect(page.getByRole('alert').filter({ hasText: 'E-Mail-Versand antwortet nicht' })).toBeVisible();
  await page.getByLabel('Status').selectOption('ERROR');
  await expect(page).toHaveURL(/state=error/);
  await expect(page.getByRole('row').filter({ hasText: 'E-Mail-Versand' })).toContainText('Fehler');
  await expect(page.getByRole('row').filter({ hasText: 'Dateiablage' })).toHaveCount(0);
  await shot(page, 'sa12-error');

  await page.getByRole('button', { name: 'E-Mail-Versand' }).click();
  const failing = page.getByRole('dialog').filter({ hasText: 'Läuft hier als' });
  await expect(failing).toContainText('the scanner cannot be reached');
  await expect(failing).toContainText('Fehlgeschlagene Prüfungen in Folge');
  await failing.getByRole('button', { name: 'Jetzt prüfen' }).click();
  await expect(failing.getByTestId('check-result')).toHaveText('Prüfung erfolgreich');
  await failing.getByRole('button', { name: 'Schließen' }).last().click();
  // It works again: no row with "Error" any more, and the page says the connection is back.
  await expect(page.locator('[data-list-empty]')).toContainText('Keine Schnittstelle mit diesem Status');
  await page.getByLabel('Status').selectOption('');
  await expect(page.locator('[data-restored="email"]')).toContainText('E-Mail-Versand · wieder erreichbar seit');
  await expect(page.locator('[data-outage]')).toHaveCount(0);
});

test('on the phone the interfaces are cards; a card opens the detail', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/interfaces');
  const card = page.locator('[data-interface-card="virus-scan"]');
  await expect(card).toContainText('Virenprüfung · alle Hotels');
  await expect(page.getByRole('table')).toBeHidden();
  await shot(page, 'sa12');
  await card.getByRole('button', { name: /^Öffnen/ }).click();
  const drawer = page.getByRole('dialog').filter({ hasText: 'Läuft hier als' });
  await expect(drawer).toContainText('verlassen das Portal nicht');
  // No sideways scrolling on the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('a service is added and documented; an interface that sends personal data stays off until then', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin } = fixtures();
  const tag = Date.now().toString(36).slice(-5);
  const service = `Transkription ${tag}`;
  const key = `probe-${tag}`;
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/interfaces');
  await page.getByRole('link', { name: 'Auftragsverarbeiter' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Auftragsverarbeiter' })).toBeVisible();
  // The three services the portal cannot run without are listed from the start, their documents still missing.
  await expect(page.locator('[data-processor]').filter({ hasText: 'Kerndienst' })).toHaveCount(3);
  await expect(page.getByRole('status').filter({ hasText: 'Dokumentation fehlt' })).toContainText('Kerndienste bleiben eingeschaltet');

  await page.getByRole('button', { name: 'Dienst hinzufügen' }).click();
  const sheet = page.getByRole('dialog', { name: 'Dienst hinzufügen' });
  await sheet.getByRole('button', { name: 'Hinzufügen' }).click();
  await expect(sheet.getByText('Pflichtfeld')).toHaveCount(3);
  await sheet.getByLabel('Name *').fill(service);
  await sheet.getByLabel('Art des Dienstes *').selectOption('transcription');
  await sheet.getByLabel('Zweck *').fill('Protokolle aus Besprechungen und Schulungen');
  await sheet.getByLabel('Welche Daten *').fill('Sprache und Namen der Teilnehmenden');
  await sheet.getByRole('button', { name: 'Hinzufügen' }).click();

  // The new service stays open for its documents.
  const detail = page.getByRole('dialog', { name: service });
  await expect(detail.getByTestId('processor-state')).toContainText('Dokumentation fehlt');
  await expect(detail.getByTestId('processor-state')).toContainText(
    'Der Auftragsverarbeitungsvertrag, das Datum des Vertrags und die Datenschutzinformation',
  );
  await shot(page, 'sa28-service');
  await detail.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(page.getByTestId('missing-documentation')).toContainText(`${service}: Der Auftragsverarbeitungsvertrag`);

  // An interface of a later module, as its deploy writes it: off, sending personal data to this service.
  await asSystem(
    `INSERT INTO interface_connections (id, interface_key, active, core, sends_personal_data, processor_id)
     SELECT gen_random_uuid(), $1, false, false, true, id FROM processors WHERE name = $2`,
    [key, service],
  );
  await page.goto('/settings/interfaces?state=inactive');
  await page.getByRole('button', { name: key }).click();
  const drawer = page.getByRole('dialog').filter({ hasText: 'Schnittstelle aktiv' });
  await expect(drawer).toContainText('Automation nicht verfügbar – manuelle Eingabe erforderlich');
  await expect(drawer.getByTestId('interface-detail')).toContainText(`${service} · Dokumentation fehlt`);
  await drawer.getByRole('switch', { name: 'Schnittstelle aktiv' }).click();
  await expect(drawer.getByRole('alert')).toContainText('Ihr Dienst muss zuerst im Verzeichnis der Auftragsverarbeiter dokumentiert sein');
  await expect(drawer.getByRole('switch', { name: 'Schnittstelle aktiv' })).toHaveAttribute('aria-checked', 'false');
  await shot(page, 'sa12-not-documented');
  await drawer.getByRole('link', { name: service }).click();

  // Both documents and the agreement's date: documented.
  const again = page.getByRole('dialog', { name: service });
  await upload(page, 'agreement', 'AV-Vertrag.pdf');
  await expect(again.getByTestId('processor-state')).toContainText('Das Datum des Vertrags und die Datenschutzinformation');
  await upload(page, 'privacy', 'Datenschutzinformation.pdf');
  await again.getByLabel('Vertrag vom').fill('12.11.2026');
  await again.getByRole('button', { name: 'Speichern' }).click();
  const row = page.locator(`[data-processor="${service}"]`);
  // A document counts once its virus check is done; the list looks again by itself until then.
  await expect(row).toContainText('Dokumentiert', { timeout: 30_000 });
  await expect(row).toContainText('Vertrag 12.11.2026');
  await expect(page.getByTestId('missing-documentation')).not.toContainText(service);
  await shot(page, 'sa28');

  // Now it can be switched on, and set to manual.
  await page.goto('/settings/interfaces?state=inactive');
  await page.getByRole('button', { name: key }).click();
  await drawer.getByRole('switch', { name: 'Schnittstelle aktiv' }).click();
  await expect(drawer.getByRole('switch', { name: 'Schnittstelle aktiv' })).toHaveAttribute('aria-checked', 'true');
  await expect(drawer.getByTestId('interface-detail')).toContainText('Noch nicht geprüft');
  await drawer.getByRole('switch', { name: 'Manueller Modus' }).click();
  await expect(drawer.getByTestId('interface-detail')).toContainText('Manuell');
  await drawer.getByRole('button', { name: 'Schließen' }).last().click();
  await page.goto('/settings/interfaces');
  await expect(page.getByRole('status').filter({ hasText: 'Manueller Modus' })).toContainText(`${key} läuft im manuellen Modus`);

  // Its service is in use now: it cannot be retired.
  await page.goto('/settings/processors');
  await page
    .locator(`[data-processor="${service}"]`)
    .getByRole('button', { name: /^Öffnen/ })
    .click();
  const used = page.getByRole('dialog', { name: service });
  await expect(used).toContainText(`Genutzt von: ${key}`);
  await used.getByRole('button', { name: 'Außer Betrieb nehmen' }).click();
  await expect(used.getByRole('alert')).toContainText('Eine aktive Schnittstelle nutzt diesen Dienst');
});
