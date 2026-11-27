// SA-08 Central master data and ADM-79 Local master data in a real browser (slice 2a part 3): Central
// adds values with synonyms; a hotel adds its own value, mapped and marked for review, and is told when
// its word is a central one; Central reviews it; a value is deactivated and comes back. Nothing is deleted.
import { expect, test } from '@playwright/test';
import { fixtures, pick, shot, signIn } from './helpers';

test('central and local master data: add, the synonym check, review, deactivate and reactivate', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  const { admin } = fixtures();
  const tag = Date.now().toString(36).slice(-5);
  const reception = `Empfangsleitung ${tag}`;
  const housekeeping = `Hausdame ${tag}`;
  const local = `Frontdesk-Chef ${tag}`;
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

  // ── Central: two values, one with synonyms ──────────────────────────────────
  await page.getByRole('link', { name: 'Stammdaten', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Stammdaten' })).toBeVisible();
  await expect(page.getByText('Abteilungen werden auf einer eigenen Seite gepflegt.')).toBeVisible();
  const add = async (name: string, more: { english?: string; synonyms?: string } = {}) => {
    await page.getByRole('button', { name: 'Wert hinzufügen' }).click();
    const sheet = page.getByRole('dialog', { name: 'Wert hinzufügen' });
    await sheet.getByLabel('Name (Deutsch) *').fill(name);
    if (more.english) await sheet.getByLabel('Name (Englisch)').fill(more.english);
    if (more.synonyms) await sheet.getByLabel('Synonyme').fill(more.synonyms);
    await sheet.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
    return sheet;
  };
  // A create form says what is missing.
  await page.getByRole('button', { name: 'Wert hinzufügen' }).click();
  const empty = page.getByRole('dialog', { name: 'Wert hinzufügen' });
  await empty.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await expect(empty.getByText('Pflichtfeld')).toBeVisible();
  await empty.getByRole('button', { name: 'Abbrechen' }).click();
  await add(reception, { english: `Head of reception ${tag}`, synonyms: `FO-Leitung ${tag}\nRezeptionsleitung ${tag}` });
  const receptionRow = page.getByRole('row').filter({ hasText: reception });
  await expect(receptionRow).toContainText(`FO-Leitung ${tag}, Rezeptionsleitung ${tag}`);
  await expect(receptionRow).toContainText('Zentral');
  await expect(receptionRow).toContainText('Aktiv');
  await add(housekeeping);
  await expect(page.getByRole('row').filter({ hasText: housekeeping })).toBeVisible();
  // The same name again, in other letters: refused under the field.
  const again = await add(housekeeping.toUpperCase());
  await expect(again.getByText('Diesen Namen gibt es in der Liste schon.')).toBeVisible();
  await again.getByRole('button', { name: 'Abbrechen' }).click();
  await shot(page, 'sa08');

  // ── A hotel: its own value, checked against the central words ────────────────
  await page.getByRole('link', { name: 'Hotel-Einstellungen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Hotel-Einstellungen' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: reception })).toContainText('Zentral');
  await page.getByRole('button', { name: 'Lokalen Wert hinzufügen' }).click();
  const localSheet = page.getByRole('dialog', { name: 'Lokalen Wert hinzufügen' });
  // A synonym of a central value, in other letters: the answer names the central value.
  await localSheet.getByLabel('Name (Deutsch) *').fill(`fo-leitung ${tag}`);
  await pick(page, localSheet.getByLabel('Zentrale Zuordnung *'), reception);
  await localSheet.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await expect(localSheet.getByText(`Dafür gibt es den zentralen Wert „${reception}“.`, { exact: false })).toBeVisible();
  await shot(page, 'adm79-synonym');
  await localSheet.getByLabel('Name (Deutsch) *').fill(local);
  await localSheet.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  const localRow = page.getByRole('row').filter({ hasText: local });
  await expect(localRow).toContainText('Lokal · zu prüfen');
  await expect(localRow).toContainText(reception);
  await shot(page, 'adm79');
  // A central value cannot be changed here.
  await page.getByRole('button', { name: reception, exact: true }).click();
  const readOnly = page.getByRole('dialog', { name: reception });
  await expect(readOnly.getByLabel('Name (Deutsch)')).toBeVisible();
  await readOnly.getByRole('button', { name: 'Abbrechen' }).click();

  // ── Central reviews the hotel's value: merged into the central one ───────────
  await page.getByRole('link', { name: 'Stammdaten', exact: true }).click();
  await expect(page.getByText(/lokale Ergänzung(en)? warte(t|n) auf Prüfung/)).toBeVisible();
  await page.getByRole('link', { name: 'Anzeigen' }).click();
  await expect(page).toHaveURL(/status=to-review/);
  await page.getByRole('button', { name: local, exact: true }).click();
  const review = page.getByRole('dialog', { name: local });
  await expect(review.getByText('Lokaler Wert · POT')).toBeVisible();
  await review.getByRole('button', { name: 'Entscheiden' }).click();
  await expect(review.getByText('Pflichtfeld').first()).toBeVisible();
  await review.getByRole('radio', { name: /Mit einem zentralen Wert zusammenführen/ }).check();
  // The value it is mapped to is proposed; another one can be picked.
  await expect(review.getByLabel('Zentraler Wert *')).toHaveText(reception);
  await review.getByLabel('Begründung *').fill('Dasselbe wie die Empfangsleitung.');
  await shot(page, 'sa08-review');
  await review.getByRole('button', { name: 'Entscheiden' }).click();
  await expect(review).toBeHidden();
  // Nothing waits any more; the hotel's word is a synonym of the central value now, and its own value is out of use.
  await page.goto('/settings/master-data');
  await expect(page.getByRole('row').filter({ hasText: reception }).first()).toContainText(local);
  await page.goto(`/settings/master-data?status=deactivated&q=${encodeURIComponent(local)}`);
  const merged = page.getByRole('row').filter({ hasText: local });
  await expect(merged).toContainText('Deaktiviert');
  await page.getByRole('button', { name: local, exact: true }).click();
  const mergedSheet = page.getByRole('dialog', { name: local });
  await expect(mergedSheet.getByText(`Neue Datensätze stattdessen unter: ${reception}`)).toBeVisible();
  await expect(mergedSheet.getByText('Zusammengeführt.')).toBeVisible();
  // The value's history (COM-16, slice 2d): the review with its reason.
  await mergedSheet.getByRole('button', { name: 'Verlauf' }).click();
  const history = page.getByRole('dialog', { name: 'Verlauf' });
  await expect(history.getByText('Grund: Dasselbe wie die Empfangsleitung.')).toBeVisible();
  await history.getByRole('button', { name: 'Schließen' }).last().click();
  await mergedSheet.getByRole('button', { name: 'Schließen' }).last().click();

  // ── Deactivate and reactivate a central value ────────────────────────────────
  await page.goto(`/settings/master-data?q=${encodeURIComponent(housekeeping)}`);
  await page.getByRole('button', { name: housekeeping, exact: true }).click();
  await page.getByRole('dialog', { name: housekeeping }).getByRole('button', { name: 'Deaktivieren' }).click();
  const confirm = page.getByRole('dialog', { name: 'Wert deaktivieren?' });
  await expect(confirm.getByText('Nichts wird gelöscht.', { exact: false })).toBeVisible();
  await pick(page, confirm.getByLabel('Neue Datensätze stattdessen unter'), reception);
  await shot(page, 'sa08-deactivate');
  await confirm.getByRole('button', { name: 'Deaktivieren' }).click();
  const off = page.getByRole('row').filter({ hasText: housekeeping });
  await expect(off).toContainText('Deaktiviert');
  await page.getByRole('button', { name: housekeeping, exact: true }).click();
  const offSheet = page.getByRole('dialog', { name: housekeeping });
  await expect(offSheet.getByText(`Neue Datensätze stattdessen unter: ${reception}`)).toBeVisible();
  await offSheet.getByRole('button', { name: 'Wieder aktivieren' }).click();
  await expect(page.getByRole('row').filter({ hasText: housekeeping })).toContainText('Aktiv');

  // ── Sorting and the phone's cards ────────────────────────────────────────────
  await page.goto('/settings/master-data');
  await page.getByRole('columnheader', { name: 'Name' }).getByRole('link').click();
  await expect(page).toHaveURL(/sort=-name/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('table')).toBeHidden();
  await expect(page.getByRole('button', { name: new RegExp(reception) })).toBeVisible();
  await shot(page, 'sa08-phone');
});

test('an employee has neither screen: no entry in the menu, and "no access" by address', async ({ page }) => {
  const { employee } = fixtures();
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Stammdaten', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Hotel-Einstellungen' })).toHaveCount(0);
  for (const [address, name] of [
    ['/settings/master-data', 'Stammdaten'],
    ['/admin/master-data', 'Hotel-Einstellungen'],
  ] as const) {
    expect((await page.goto(address))?.status()).toBe(403);
    await expect(page.getByText(`Für „${name}“ fehlt dir die Berechtigung.`)).toBeVisible();
  }
});
