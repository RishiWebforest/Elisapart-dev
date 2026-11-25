// The sign-in flows of COM-01…04 and SA-07 on a phone, against the real server and database.
import { expect, test } from '@playwright/test';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { fixtures, ownerQuery, PASSWORD, signIn } from './helpers';

config({ path: resolve(import.meta.dirname, '../../../.env.test'), quiet: true });

test('a wrong password says how many attempts are left; the right one opens the portal', async ({ page }) => {
  const { employee } = fixtures();
  await signIn(page, employee.email, 'not the password');
  await expect(page.getByText('E-Mail oder Passwort falsch')).toBeVisible();
  await expect(page.getByText('(Versuch 1 von 5)')).toBeVisible();
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
});

test('a signed-out visitor is sent to sign-in and back to the page afterwards', async ({ page }) => {
  const { employee } = fixtures();
  await page.goto('/account/security');
  await expect(page).toHaveURL(/\/login\?next=%2Faccount%2Fsecurity/);
  await page.locator('#email').fill(employee.email);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page).toHaveURL(/\/account\/security$/);
});

test('the invitation link sets a first password and signs the person in', async ({ page }) => {
  const { invitationLink } = fixtures();
  await page.goto(invitationLink.replace(/^https?:\/\/[^/]+/, ''));
  await expect(page.getByRole('heading', { name: 'Willkommen bei ELISAPART' })).toBeVisible();
  await expect(page).toHaveURL(/\/login\/reset$/); // the secret is gone from the address bar
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#repeat').fill(PASSWORD);
  await page.getByRole('button', { name: 'Passwort speichern' }).click();
  await expect(page.getByRole('heading', { name: /Willkommen, Ina Neu/ })).toBeVisible();
});

test('an idle session locks; the password unlocks it', async ({ page }) => {
  const { employee } = fixtures();
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await ownerQuery(`UPDATE sessions SET last_activity_at = now() - interval '20 minutes' WHERE user_id = $1 AND ended_at IS NULL`, [
    employee.id,
  ]);
  await page.goto('/');
  await expect(page).toHaveURL(/\/lock\?next=/);
  await page.locator('#password').fill('wrong');
  await page.getByRole('button', { name: 'Entsperren', exact: true }).click();
  await expect(page.getByText('Noch 2 Versuche')).toBeVisible();
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entsperren', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
});

test('a passkey is added on the security page and then signs the person in', async ({ page, context }) => {
  const { employee } = fixtures();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await signIn(page, employee.email, PASSWORD, '/login?next=/account/security');
  await expect(page).toHaveURL(/\/account\/security$/);
  await page.getByRole('button', { name: 'Passkey einrichten' }).click();
  await page.getByLabel('Name des Passkeys').fill('Testtelefon');
  await page.getByRole('button', { name: 'Passkey speichern' }).click();
  await expect(page.getByText('Testtelefon')).toBeVisible();

  await page.getByRole('button', { name: 'Konto-Menü' }).click();
  await page.locator('#account-menu').getByRole('button', { name: 'Abmelden' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('button', { name: 'Mit Passkey anmelden' }).click();
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

  // The lock screen names the passkey as the sign-in page does (not one device's "Face ID") and unlocks with it.
  await ownerQuery(`UPDATE sessions SET last_activity_at = now() - interval '20 minutes' WHERE user_id = $1 AND ended_at IS NULL`, [
    employee.id,
  ]);
  await page.goto('/');
  await expect(page).toHaveURL(/\/lock\?next=/);
  await expect(page.getByText('Face ID')).toHaveCount(0);
  await page.getByRole('button', { name: 'Mit Passkey entsperren' }).click();
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
});

test('a Super Admin ends all sessions of a person; that person is signed out', async ({ browser }) => {
  const { admin, employee } = fixtures();
  const employeeContext = await browser.newContext();
  const employeePage = await employeeContext.newPage();
  await signIn(employeePage, employee.email);
  await expect(employeePage.getByRole('heading', { name: /Willkommen/ })).toBeVisible();

  const adminContext = await browser.newContext({ locale: 'de-DE' });
  const adminPage = await adminContext.newPage();
  await signIn(adminPage, admin.email);
  await expect(adminPage.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await adminPage.goto(`/settings/users/${employee.id}/sessions`);
  await adminPage.getByRole('button', { name: 'Alle Sitzungen beenden' }).click();
  await adminPage.getByRole('dialog').getByRole('button', { name: 'Alle Sitzungen beenden' }).click();
  await expect(adminPage.getByText(/Sitzungen? beendet/).first()).toBeVisible();

  await employeePage.goto('/');
  await expect(employeePage).toHaveURL(/\/login\?next=/);
});
