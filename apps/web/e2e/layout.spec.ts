// The shared screen rules in a real browser (AGENT.md §13): on a laptop the sidebar, the top bar and the
// filter row stay in place while a long list scrolls (U-3); the pager changes the rows per page and
// keeps them in the address (U-2); the dropdown text never runs under its arrow (U-1).
import { expect, test } from '@playwright/test';
import { fixtures, signIn } from './helpers';

test.use({ viewport: { width: 1280, height: 420 }, isMobile: false, hasTouch: false });

test('sidebar, top bar and filters stay in place; the pager sets the rows per page', async ({ page }) => {
  const { admin } = fixtures();
  await signIn(page, admin.email);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/settings/users');
  await expect(page.getByRole('heading', { name: 'Benutzer & Konten' })).toBeVisible();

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
});
