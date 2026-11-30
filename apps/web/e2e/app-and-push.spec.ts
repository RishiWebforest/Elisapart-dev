// Slice 2b part 2 in a real browser: COM-08 notification settings (switches, the mandatory lock), the
// "bundle pending" card on the Info Board, the app files (manifest, service worker), the offline band
// and page (COM-05, COM-23), and the install card on Home, once per device. Push itself cannot reach a
// test browser; it is faked at its edge in the core tests (plan, D-8).
import { expect, test, type Page } from '@playwright/test';
import { v7 } from 'uuid';
import { dayFromToday, fixtures, shot, signIn } from './helpers';

const origin = (page: Page) => ({ origin: new URL(page.url()).origin });

test('COM-08: delivery and group switches are saved; mandatory messages cannot be switched off', async ({ page }) => {
  const { employee } = fixtures();
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.getByRole('button', { name: 'Konto-Menü' }).click();
  await page.getByRole('link', { name: /Benachrichtigungen/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Benachrichtigungen' })).toBeVisible();
  // The test portal has no push keys: push is "not set up", the Info Board still works.
  await expect(page.locator('[data-push-state="no-key"]')).toContainText('noch nicht eingerichtet');
  await expect(page.getByRole('radio', { name: /Gebündelt alle 3 Stunden/ })).toBeChecked();
  await expect(page.getByText(/Ruhezeit 00:00–06:00 Uhr/)).toBeVisible();
  const account = page.locator('[data-group="account"]');
  await expect(account).toContainText('Pflicht');
  await expect(account.getByRole('switch')).toHaveCount(0);
  await shot(page, 'com08');

  const tasks = page.locator('[data-group="tasks"]');
  const saved = () =>
    page.waitForResponse((r) => r.url().endsWith('/api/v1/account/notification-settings') && r.request().method() === 'PATCH');
  await Promise.all([saved(), tasks.getByRole('switch', { name: 'Push für Aufgaben' }).click()]);
  await expect(tasks).toContainText('Nur Info Board');
  await Promise.all([saved(), page.getByRole('radio', { name: /Sofort/ }).check()]);
  await page.reload();
  await expect(page.getByRole('radio', { name: /Sofort/ })).toBeChecked();
  await expect(page.locator('[data-group="tasks"]').getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  // The API refuses switching off a mandatory group.
  const refused = await page.request.patch('/api/v1/account/notification-settings', {
    data: { groups: { account: false } },
    headers: origin(page),
  });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error.code).toBe('INVALID_STATE');
  // Back to the start for the other flows.
  await Promise.all([saved(), page.locator('[data-group="tasks"]').getByRole('switch').click()]);
  await Promise.all([saved(), page.getByRole('radio', { name: /Gebündelt/ }).check()]);
});

test('Info Board: with push bundled, a new message shows the "bundle pending" card', async ({ page, browser }) => {
  const { admin, employee, hotel } = fixtures();
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  // A device that allows push (a made-up push address; nothing is sent in this flow).
  const subscribed = await page.request.put(`/api/v1/account/push-subscriptions/${v7()}`, {
    data: { endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${v7()}`, keys: { p256dh: 'BKey', auth: 'secret' } },
    headers: origin(page),
  });
  expect(subscribed.status()).toBe(201);
  const mode = await page.request.patch('/api/v1/account/notification-settings', {
    data: { pushMode: 'BUNDLED', groups: { tasks: true } },
    headers: origin(page),
  });
  expect(mode.status()).toBe(200);

  const other = await browser.newContext({ locale: 'de-DE' });
  const adminPage = await other.newPage();
  await signIn(adminPage, admin.email);
  await expect(adminPage.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const title = `Bündel prüfen ${Date.now().toString(36).slice(-5)}`;
  const made = await adminPage.request.put(`/api/v1/tasks/${v7()}`, {
    data: {
      unitId: hotel,
      title,
      description: null,
      assigneeUserId: employee.id,
      dueOn: dayFromToday(3),
      dueTime: null,
      reviewRequired: false,
    },
    headers: origin(adminPage),
  });
  expect(made.status()).toBe(201);
  await other.close();

  await page.goto('/inbox');
  await expect(async () => {
    await page.reload();
    await expect(page.locator('[data-message]').filter({ hasText: title })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  // Bundled (or held by the quiet period at night): the card says when the push comes.
  await expect(page.locator('[data-bundle-pending]')).toContainText(/warte[nt]? auf die Zustellung um \d\d:\d\d Uhr/);
  await shot(page, 'com07-bundle');
});

test('the app files: the manifest and the service worker are served', async ({ request }) => {
  const manifest = await request.get('/manifest.webmanifest');
  expect(manifest.status()).toBe(200);
  expect(await manifest.json()).toMatchObject({ name: 'Elisapart', display: 'standalone', start_url: '/' });
  const worker = await request.get('/sw.js');
  expect(worker.status()).toBe(200);
  expect(worker.headers()['content-type']).toContain('javascript');
  expect(await worker.text()).toContain("addEventListener('push'");
  expect((await request.get('/icons/icon-192.png')).status()).toBe(200);
});

test('offline: the band while the device has no connection, the offline page for a page that cannot load', async ({ page, context }) => {
  const { employee } = fixtures();
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  // The service worker is installed and controls the page (it keeps the offline page).
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect(async () => {
    await page.reload();
    expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  }).toPass({ timeout: 15_000 });
  await context.setOffline(true);
  await expect(page.locator('[data-offline]')).toContainText('Offline');
  await page.goto('/tasks').catch(() => undefined);
  await expect(page.getByText('Du bist offline')).toBeVisible();
  await shot(page, 'com23-offline');
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Erneut versuchen' }).click();
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await expect(page.locator('[data-offline]')).toHaveCount(0);
});

test('Home: on an iPhone the install card says how to add the app, once per device', async ({ page }) => {
  const { employee } = fixtures();
  await signIn(page, employee.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  const card = page.locator('[data-install-hint]');
  await expect(card).toContainText('Elisapart als App installieren');
  await expect(card).toContainText('Zum Home-Bildschirm');
  await card.getByRole('button', { name: 'Verstanden' }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await expect(page.locator('[data-install-hint]')).toHaveCount(0);
});
