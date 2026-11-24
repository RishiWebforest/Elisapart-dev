// The shared screen rules in a real browser (AGENT.md §13): on a laptop the sidebar, the top bar, the
// filter row and the column headings stay in place while a long list scrolls (U-3); the pager changes the rows per page and
// keeps them in the address (U-2); the dropdown text never runs under its arrow (U-1); a row's arrow
// opens it (U-4).
import { expect, test } from '@playwright/test';
import { fixtures, signIn } from './helpers';

test.use({ viewport: { width: 1280, height: 420 }, isMobile: false, hasTouch: false });

test('sidebar, top bar and filters stay in place; the pager sets the rows per page', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/users');
  await expect(page.getByRole('heading', { name: 'Benutzer & Konten' })).toBeVisible();

  // U-2: on a list longer than the screen, the pager is in sight at the bottom before any scrolling.
  const longerThanScreen = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 200);
  if (longerThanScreen) {
    const pagerBottom = await page.locator('[data-pager]').evaluate((e) => Math.round(e.getBoundingClientRect().bottom));
    expect(pagerBottom).toBeLessThanOrEqual(420);
  }

  await page.mouse.wheel(0, 2000);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const top = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((e) => Math.round(e.getBoundingClientRect().top));
  expect(await top('header')).toBe(0);
  expect(await top('aside')).toBe(0);
  const headerHeight = await page.locator('header').evaluate((e) => Math.round(e.getBoundingClientRect().height));
  expect(await top('[data-list-toolbar]')).toBe(headerHeight);
  // The column headings stop right below the filter row while the table goes on under them.
  const toolbarHeight = await page.locator('[data-list-toolbar]').evaluate((e) => Math.round(e.getBoundingClientRect().height));
  const table = await page
    .locator('table')
    .first()
    .evaluate((e) => {
      const head = e.querySelector('thead')?.getBoundingClientRect();
      return {
        bottom: Math.round(e.getBoundingClientRect().bottom),
        headTop: Math.round(head?.top ?? -1),
        headHeight: Math.round(head?.height ?? 0),
      };
    });
  if (table.bottom > headerHeight + toolbarHeight + 2 * table.headHeight) expect(table.headTop).toBe(headerHeight + toolbarHeight);

  // U-1: the arrow has room of its own on every dropdown.
  const padding = await page
    .locator('[data-list-toolbar] select')
    .first()
    .evaluate((e) => Number.parseFloat(getComputedStyle(e).paddingInlineEnd));
  expect(padding).toBeGreaterThanOrEqual(32);

  // U-2: rows per page goes into the address and back to page 1.
  await page.getByLabel('Zeilen pro Seite').selectOption('10');
  await page.waitForURL(/limit=10/);
  await expect(page.getByLabel('Zeilen pro Seite')).toHaveValue('10');
  await expect(page.getByText(/^1–\d+ von \d+$/)).toBeVisible();

  // U-4: the arrow at the end of a row opens the record, like the name does.
  await page.locator('table tbody tr').first().locator('td').last().click();
  await page.waitForURL(/\/settings\/users\/[0-9a-f-]+\/rights/);
});
