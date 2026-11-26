// Slice 1b-3 in a real browser: the group structure with its dialogs (SA-22), support access from
// grant to end (SA-25), and a view as another person that cannot change anything (SA-14).
import { expect, test } from '@playwright/test';
import { fillMoment, fixtures, openMore, ownerQuery, shot, signIn } from './helpers';

test('group structure: an acting hotel director, a group manager and an extra right for the owner', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

  await page.goto('/settings/users');
  await page.getByRole('link', { name: 'Gruppenstruktur' }).click();
  await expect(page.getByRole('heading', { name: 'Gruppenstruktur', exact: true })).toBeVisible();
  const hotel = page.getByRole('listitem').filter({ hasText: 'Test POT' });
  await expect(hotel.getByText('Tobias Lenz')).toBeVisible();
  await expect(page.getByText('Lohnfreigabe, MAX-Regeln, zentrale Stammdaten')).toBeVisible();
  await shot(page, 'sa22');

  // Change hotel director: Lea Brandt takes over, acting.
  await hotel.getByRole('button', { name: 'Bearbeiten' }).click();
  let sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Hotelleitung ändern' })).toBeVisible();
  await sheet.getByLabel('Hotelleitung *').selectOption({ label: 'Lea Brandt' });
  await sheet.getByRole('checkbox', { name: 'Kommissarisch' }).check();
  await shot(page, 'sa22-director');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(hotel.getByText('Lea Brandt (kommissarisch)')).toBeVisible();
  await expect(hotel.getByText('Tobias Lenz')).toHaveCount(0);

  // Add group manager: selected hotels.
  await page.getByRole('button', { name: 'Gruppenleitung hinzufügen' }).click();
  sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Hinzufügen' }).click();
  await expect(sheet.getByText('Pflichtfeld')).toBeVisible();
  await sheet.getByLabel('Person *').selectOption({ label: 'Mira Vogt' });
  await sheet.getByRole('checkbox', { name: 'Test POT' }).check();
  await shot(page, 'sa22-add-manager');
  await sheet.getByRole('button', { name: 'Hinzufügen' }).click();
  const manager = page.getByRole('listitem').filter({ hasText: 'Mira Vogt' });
  await expect(manager.getByText('POT', { exact: true })).toBeVisible();

  // Edit hotel set: all current and future hotels, with a reason.
  await manager.getByRole('button', { name: 'Bearbeiten' }).click();
  sheet = page.getByRole('dialog');
  await sheet.getByRole('radio', { name: 'Alle aktuellen und künftigen Hotels' }).check();
  await sheet.getByLabel('Grund *').fill('Leitet die Gruppe');
  await shot(page, 'sa22-hotel-set');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(manager.getByText('Alle aktuellen und künftigen Hotels')).toBeVisible();

  // Owner: one right beyond reading, for a time.
  const owner = page.getByRole('listitem').filter({ hasText: 'Henrik Falk' });
  await expect(owner.getByText(/^Lesend · POT · Gruppenansichten$/)).toBeVisible();
  await owner.getByRole('button', { name: 'Bearbeiten' }).click();
  sheet = page.getByRole('dialog');
  await sheet.getByLabel('Recht *').selectOption({ label: 'Verträge ansehen' });
  await sheet.getByRole('checkbox', { name: 'Test POT' }).check();
  await sheet.getByLabel('Grund *').fill('Prüfung der Wartungsverträge');
  await shot(page, 'sa22-owner-right');
  await sheet.getByRole('button', { name: 'Recht erteilen' }).click();
  await expect(owner.getByText(/1 zusätzliches Recht/)).toBeVisible();
});

test('support access is granted for a time, lets the support account in, and ends at once', async ({ page, browser }) => {
  const { admin, support } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/support');
  await expect(page.getByRole('heading', { name: 'Support-Zugang', exact: true })).toBeVisible();
  await expect(page.getByText('Kein aktiver Support-Zugang.')).toBeVisible();
  await shot(page, 'sa25');

  await page.getByRole('button', { name: 'Support-Zugang gewähren' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Zugang gewähren' }).click();
  await expect(sheet.getByText('Bitte mindestens einen Bereich wählen.')).toBeVisible();
  await sheet.getByLabel('Hotel *').selectOption({ label: 'Test POT' });
  await sheet.getByRole('checkbox', { name: 'Dienstplan & Zeit lesen' }).check();
  // The fields take the hotel's clock time (Berlin), whatever the browser's own time zone is.
  const until = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' })
    .format(new Date(Date.now() + 2 * 3_600_000))
    .replace(' ', 'T');
  await fillMoment(sheet, 'Bis *', until);
  await sheet.getByLabel('Grund *').fill('Fehler beim Wochenkopieren prüfen');
  await shot(page, 'sa25-grant');
  await sheet.getByRole('button', { name: 'Zugang gewähren' }).click();

  await expect(page.getByText('Support-Zugang aktiv')).toBeVisible();
  const running = page.getByRole('listitem').filter({ hasText: 'Grund: Fehler beim Wochenkopieren prüfen' });
  await expect(running.getByText(/lesend: Dienstplan & Zeit/)).toBeVisible();
  await shot(page, 'sa25-active');

  // The support account can sign in now.
  const other = await browser.newContext({ locale: 'de-DE' });
  const supportPage = await other.newPage();
  await signIn(supportPage, support.email);
  await expect(supportPage.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

  await running.getByRole('button', { name: 'Beenden' }).click();
  const confirm = page.getByRole('dialog');
  await expect(confirm.getByRole('heading', { name: 'Supportzugang jetzt beenden?' })).toBeVisible();
  await shot(page, 'sa25-confirm-end');
  await confirm.getByRole('button', { name: 'Beenden' }).click();
  await expect(page.getByText('Kein aktiver Support-Zugang.')).toBeVisible();
  await expect(page.getByText(/vorzeitig beendet/)).toBeVisible();

  // …and is signed out the moment the access ends.
  await supportPage.goto('/');
  await expect(supportPage).toHaveURL(/\/login/);
  await other.close();
});

test('view as a user: their menu, nothing can be changed, and the view is logged', async ({ page }) => {
  const { admin, hotel } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/view-as');
  await expect(page.getByRole('heading', { name: 'Ansicht als Benutzer' })).toBeVisible();
  await shot(page, 'sa14');

  await page.getByRole('button', { name: 'Ansicht starten' }).click();
  await expect(page.getByText('Pflichtfeld').first()).toBeVisible();
  await page.getByLabel('Person *').selectOption({ label: 'Jonas Richter · Mitarbeiter · POT' });
  await page.getByLabel('Grund *').fill('Frage zur Anzeige der Hoteleinstellungen');
  await page.getByRole('button', { name: 'Ansicht starten' }).click();

  const banner = page.getByText('Sie sehen das Portal als Jonas Richter · nur ansehen · wird protokolliert');
  await expect(banner).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Was Jonas Richter sieht' })).toBeVisible();
  await shot(page, 'sa14-active');

  // The menu is the person's: the hotel settings they were given, not the admin's user administration.
  const more = await openMore(page);
  await expect(more.getByRole('link', { name: 'Hotels & Zentrale' })).toBeVisible();
  await expect(more.getByRole('link', { name: 'Benutzer & Rechte' })).toHaveCount(0);
  await page.goto(`/settings/hotels/${hotel}`);
  await expect(page.getByRole('heading', { name: 'Hoteleinstellungen' })).toBeVisible();
  await expect(banner).toBeVisible();
  // The admin sees the buttons the person has (the module switches), not the ones they lack.
  await expect(page.getByRole('button', { name: 'Einstellungen bearbeiten' })).toHaveCount(0);
  const roster = page.getByRole('listitem').filter({ hasText: 'Dienstplan & Zeit' });
  await page.getByRole('switch', { name: 'Dienstplan & Zeit eingeschaltet' }).click();
  // Pressing one changes nothing: the refusal is shown, the banner stays, the module is still off.
  await expect(page.getByText('In der Ansicht als andere Person lässt sich nichts ändern.')).toBeVisible();
  await expect(banner).toBeVisible();
  await shot(page, 'sa14-refused');
  await page.reload();
  await expect(roster.getByText('Test', { exact: true })).toHaveCount(0);
  await page.goto('/settings/users');
  await expect(page.getByRole('heading', { name: 'Benutzer & Konten' })).toHaveCount(0);

  // A change sent past the screen is refused by the server as well, whatever the admin's own rights are.
  await page.goto('/');
  const refusal = await page.evaluate(async (unitId) => {
    const response = await fetch(`/api/v1/admin/units/${unitId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Geändert', version: 1 }),
    });
    return { status: response.status, code: ((await response.json()) as { error?: { code?: string } }).error?.code };
  }, hotel);
  expect(refusal).toEqual({ status: 403, code: 'VIEW_AS_READ_ONLY' });
  await expect(banner).toBeVisible();

  await page.getByRole('button', { name: 'Ansicht beenden' }).click();
  await expect(page.getByText('Ansicht beendet')).toBeVisible();
  await expect(banner).toHaveCount(0);
  await expect(page.getByText(/Jonas Richter · .*Grund: Frage zur Anzeige der Hoteleinstellungen · protokolliert\./)).toBeVisible();
  // The admin's own menu is back (on the phone in the "More" sheet).
  await expect((await openMore(page)).getByRole('link', { name: 'Benutzer & Rechte' })).toBeVisible();
  await page.keyboard.press('Escape');
  await shot(page, 'sa14-ended');
});

// Review 02, rule V-11: a button pressed on a page that still shows a view which has run out must
// not be carried out with the admin's own rights.
test('view as a user: a button pressed after the view has run out changes nothing and leads to "view ended"', async ({ page }) => {
  const { admin, hotel } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/view-as');
  await page.getByLabel('Person *').selectOption({ label: 'Jonas Richter · Mitarbeiter · POT' });
  await page.getByLabel('Grund *').fill('Ablauf der Ansicht');
  await page.getByRole('button', { name: 'Ansicht starten' }).click();
  const banner = page.getByText('Sie sehen das Portal als Jonas Richter · nur ansehen · wird protokolliert');
  await expect(banner).toBeVisible();
  await page.goto(`/settings/hotels/${hotel}`);
  const toggle = page.getByRole('switch', { name: 'Dienstplan & Zeit eingeschaltet' });
  await expect(toggle).toBeVisible();
  const before = await toggle.getAttribute('aria-checked');

  // The time limit passes while the page stays open.
  await ownerQuery(`UPDATE view_as_sessions SET started_at = now() - interval '61 minutes' WHERE ended_at IS NULL AND reason = $1`, [
    'Ablauf der Ansicht',
  ]);
  await toggle.click();

  // Not carried out as the admin: the overview opens as the admin's own page and says the view ended.
  await expect(page).toHaveURL(/\/settings\/view-as\?ended=/);
  await expect(page.getByText('Ansicht beendet')).toBeVisible();
  await expect(banner).toHaveCount(0);
  await page.goto(`/settings/hotels/${hotel}`);
  await expect(page.getByRole('switch', { name: 'Dienstplan & Zeit eingeschaltet' })).toHaveAttribute('aria-checked', before ?? 'false');
});
