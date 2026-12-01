// Review 05 fixes, F-41: build step 3 as the people it is for see it, not as the Super Admin. A person reads
// the documents marked for them under "My documents" and never an internal one; a person back from a
// representation reads the return summary before any other page; a substitute finds the person's open task
// on Home and takes it over. The people are made by `global-setup.ts` (`step3`).
import { expect, test } from '@playwright/test';
import { fixtures, signIn } from './helpers';

test('My documents: the document marked for the person, not the internal one', async ({ page }) => {
  await signIn(page, fixtures().step3.laura);
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.goto('/documents');
  await expect(page.getByText('Arbeitsvertrag-Laura.pdf')).toBeVisible();
  await expect(page.getByText('Interne-Notiz-Laura.pdf')).toHaveCount(0);
});

test('the return summary comes before any other page until it is confirmed', async ({ page }) => {
  await signIn(page, fixtures().step3.paul);
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
  await expect(page.getByText('Lieferung prüfen')).toBeVisible();
  // Another page leads back to the summary while it waits.
  await page.goto('/inbox');
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
  await page.getByRole('button', { name: 'Gelesen, weiter' }).click();
  await expect(page.getByRole('heading', { name: /Willkommen, / })).toBeVisible();
  await page.goto('/inbox');
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toHaveCount(0);
});

test("the substitute's Home: the person's open task, taken over", async ({ page }) => {
  await signIn(page, fixtures().step3.nina);
  await expect(page.getByText('Angebot einholen')).toBeVisible();
  const taken = page.waitForResponse((r) => r.url().includes('/take-over') && r.ok());
  await page.getByRole('button', { name: 'Übernehmen' }).first().click();
  await taken;
  // Now the substitute's own task (due later: under "upcoming").
  await page.goto('/tasks?tab=upcoming');
  await expect(page.getByText('Angebot einholen')).toBeVisible();
});
