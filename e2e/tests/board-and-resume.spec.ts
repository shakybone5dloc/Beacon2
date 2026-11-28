import path from 'node:path';
import { test as base, expect, type Page } from './fixtures';

// Every test starts signed in as the worker's fresh account, and uses company names unique to
// the test, so nothing depends on (or leaves behind) shared data.
const test = base.extend({
  storageState: async ({ account }, use) => use(account.storageState),
});

async function addApplication(page: Page, company: string): Promise<void> {
  await page.goto('/applications/new');
  await page.getByLabel('Company').fill(company);
  await page.getByLabel('Role', { exact: true }).fill('Staff Engineer');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Board' })).toBeVisible();
  const card = page.getByRole('region', { name: 'Saved column' }).getByRole('article').filter({ hasText: company });
  await expect(card).toBeVisible();
}

function card(page: Page, column: string, company: string) {
  return page.getByRole('region', { name: `${column} column` }).getByRole('article').filter({ hasText: company });
}

test('move an application to Applied with the menu, and it survives a reload', async ({ page }) => {
  const company = `Move ${Date.now()}`;
  await addApplication(page, company);

  await page.getByRole('button', { name: `Actions for ${company}` }).click();
  await page.getByRole('menuitem', { name: 'Applied' }).click();
  await expect(card(page, 'Applied', company)).toBeVisible();

  await page.reload();
  await expect(card(page, 'Applied', company)).toBeVisible();
  await expect(card(page, 'Saved', company)).toHaveCount(0);

  await card(page, 'Applied', company).getByRole('link', { name: company }).click();
  await expect(page.getByRole('heading', { name: 'Timeline' })).toBeVisible();
  await expect(page.locator('.timeline .what', { hasText: 'Moved to Applied' })).toBeVisible();
});

test('drag a card to the Applied column, and it survives a reload', async ({ page }) => {
  const company = `Drag ${Date.now()}`;
  await addApplication(page, company);

  // CDK drag-and-drop ignores the single jump dragTo makes; it needs real pointer moves.
  const from = (await card(page, 'Saved', company).boundingBox())!;
  const to = (await page.getByRole('region', { name: 'Applied column' }).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 20, from.y + from.height / 2 + 20, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + 60, { steps: 15 });
  await page.mouse.up();
  await expect(card(page, 'Applied', company)).toBeVisible();

  await page.reload();
  await expect(card(page, 'Applied', company)).toBeVisible();
  await expect(card(page, 'Saved', company)).toHaveCount(0);
});

test('upload a PDF resume and see it in the resume library', async ({ page }) => {
  await page.goto('/documents');
  await page.getByLabel('Document type').selectOption('RESUME');
  await page.locator('input[type=file]').setInputFiles(path.join(__dirname, '..', 'fixtures', 'resume.pdf'));

  // Listed under the resumes at the top and under Files below.
  await expect(page.getByRole('link', { name: 'resume.pdf' })).toBeVisible();
  await expect(page.locator('app-resume-list .resumes')).toContainText('resume.pdf');
});
