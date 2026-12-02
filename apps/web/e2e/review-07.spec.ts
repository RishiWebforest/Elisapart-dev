// Review 07, browser probes (docs/reviews/2026-12-02-review-07-review-06-fixes.md, appendix): each states the
// correct behaviour and is marked as an expected failure until its fix (review 07 decision 10).
// P-RS needs the set-up person Paul with a waiting return summary: this file runs before step-3-people.spec.ts,
// which confirms it.
import { expect, test } from '@playwright/test';
import { fixtures, signIn } from './helpers';

const SAVED = 'Text gespeichert. Er gilt für alle, die das Feld nicht sehen dürfen.';

async function openSheet(page: import('@playwright/test').Page) {
  const { admin, employee } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto(`/settings/users/${employee.id}/rights`);
  await page.getByRole('button', { name: 'Feldrecht bearbeiten' }).click();
  const sheet = page.getByRole('dialog');
  const german = sheet.getByLabel('Ersatztext (Deutsch)', { exact: false });
  await expect(german).not.toHaveValue('');
  await sheet.getByLabel('Text für').selectOption({ index: 1 });
  return { sheet, german };
}

// P-RT (review 06 F-16 R1 fix, part 3): a second save of the person's own hotel text, made before the page's
// refresh has arrived, must not be told "someone else changed this". The refresh (an RSC request) is held
// back 4 s to make the timing that round 3 of the baseline met by chance certain.
// KNOWN-ISSUE: review 07, F-09 (P-RT)
test('P-RT: a second save before the page refreshed is not a conflict', async ({ page }) => {
  test.fail();
  const { sheet, german } = await openSheet(page);
  await page.route('**/*', async (route) => {
    if (route.request().headers()['rsc'] === '1') await new Promise((r) => setTimeout(r, 4000));
    await route.continue();
  });
  await german.fill('Probe R7 eins');
  await sheet.getByRole('button', { name: 'Text speichern' }).click();
  await expect(sheet.getByText(SAVED)).toBeVisible();
  await german.fill('Probe R7 zwei');
  await sheet.getByRole('button', { name: 'Text speichern' }).click();
  const conflict = sheet.getByText('Jemand anderes hat das inzwischen geändert.', { exact: false });
  const outcome = await Promise.race([
    sheet
      .getByText(SAVED)
      .waitFor({ timeout: 3000 })
      .then(() => 'saved'),
    conflict.waitFor({ timeout: 3000 }).then(() => 'conflict'),
  ]).catch(() => 'neither');
  console.log(`[probe] P-RT second save before refresh: ${outcome}`);
  await page.unroute('**/*');
  expect(outcome).toBe('saved');
});

// Control: the same two saves with the refresh let through and awaited in between.
test('P-RT control: a second save after the refresh is saved', async ({ page }) => {
  const { sheet, german } = await openSheet(page);
  await german.fill('Probe R7 drei');
  const refreshed = page.waitForResponse((r) => r.request().headers()['rsc'] === '1');
  await sheet.getByRole('button', { name: 'Text speichern' }).click();
  await expect(sheet.getByText(SAVED)).toBeVisible();
  await refreshed;
  await page.waitForTimeout(500);
  await german.fill('');
  await sheet.getByRole('button', { name: 'Text speichern' }).click();
  await expect(sheet.getByText(SAVED)).toBeVisible();
  console.log('[probe] P-RT control: second save after refresh saved');
});

// P-RS (review 06 F-17, part 5b difference 1): with a waiting return summary, a click in the menu (a page
// change inside the app) must not open another page. The menu link to the Info Board is a client link.
// KNOWN-ISSUE: review 07, F-05 (P-RS)
test('P-RS: a menu click does not pass the return summary', async ({ page }) => {
  test.fail();
  await signIn(page, fixtures().step3.paul);
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
  await page
    .getByRole('link', { name: /ungelesene Mitteilung/ })
    .first()
    .click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  const url = new URL(page.url()).pathname;
  const infoBoard = await page.getByRole('heading', { level: 1, name: 'Info Board' }).count();
  const summary = await page.getByRole('heading', { name: 'Willkommen zurück' }).count();
  console.log(`[probe] P-RS after menu click: path=${url} infoBoardHeading=${infoBoard} summaryHeading=${summary}`);
  expect({ infoBoard, summary }).toEqual({ infoBoard: 0, summary: 1 });
});

// Control: a full load of the Info Board lands on the summary.
test('P-RS control: a new load of the Info Board lands on the summary', async ({ page }) => {
  await signIn(page, fixtures().step3.paul);
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
  await page.goto('/inbox');
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
  console.log('[probe] P-RS control: goto /inbox shows the summary');
});
