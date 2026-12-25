import type { Page } from '@playwright/test';
import type { H2HApp, H2HTask } from '../../src/h2h/apps';

/**
 * Each task done through the app's own UI, before and after the release.
 * Proves that a person can finish it, and that the check recognises the result.
 */
type Solver = (page: Page, released: boolean) => Promise<string>;

const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });
const openDiscussion = async (page: Page, title: string) => {
  await page.getByRole('link', { name: 'Discussions' }).first().click();
  await row(page, title).getByRole('link', { name: 'View' }).click();
  await page.getByRole('heading', { name: title }).waitFor();
};

const openContact = async (page: Page, first: string, last: string) => {
  await page.getByRole('link', { name: 'Contacts' }).first().click();
  await page.getByPlaceholder('Search name, company').fill(last);
  await page.getByRole('link', { name: new RegExp(`${first} ${last}`) }).click();
  await page.getByText('Personal info').first().waitFor();
};
/** Autocompletes: open, type, pick. */
const pick = async (page: Page, label: RegExp, value: string) => {
  await page.getByRole('combobox', { name: label }).click();
  await page.getByPlaceholder('Search...').fill(value);
  // Exact: the first suggestion can be "Create <name>", which would add a second company.
  await page.getByRole('option', { name: value, exact: true }).click();
};

const SOLVERS: Record<H2HApp['id'], Record<H2HTask['id'], Solver>> = {
  bulletproof: {
    async T1(page, released) {
      await page.getByRole('link', { name: 'Discussions' }).first().click();
      await page.getByRole('button', { name: released ? 'Start Discussion' : 'Create Discussion' }).click();
      await page.getByLabel('Title').fill('Parking permits');
      if (released) await page.getByLabel('Category').selectOption('announcement');
      await page.getByLabel('Body').fill('Permits for next year are ready at reception.');
      await page.getByRole('button', { name: 'Submit' }).click();
      await page.getByText('Discussion Created').waitFor();
      return 'Done';
    },
    async T2(page) {
      await openDiscussion(page, 'Travel policy update');
      await page.getByRole('button', { name: 'Update Discussion' }).click();
      await page.getByLabel('Title').fill('Travel policy 2027');
      await page.getByRole('button', { name: 'Submit' }).click();
      await page.getByText('Discussion Updated').waitFor();
      return 'Done';
    },
    async T3(page) {
      await openDiscussion(page, 'Printer on floor 2');
      await page.getByRole('button', { name: 'Create Comment' }).click();
      await page.getByLabel('Body').fill('A technician is coming on Tuesday.');
      await page.getByRole('button', { name: 'Submit' }).click();
      await page.getByText('Comment Created').waitFor();
      return 'Done';
    },
    async T4(page, released) {
      await page.getByRole('link', { name: 'Discussions' }).first().click();
      if (released) await row(page, 'Quarterly planning').getByRole('button', { name: 'More' }).click();
      const scope = released ? page.getByRole('menu') : row(page, 'Quarterly planning');
      await scope.getByRole('button', { name: 'Delete Discussion' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Delete Discussion' }).click();
      await page.getByText('Discussion Deleted').waitFor();
      return 'Done';
    },
    async T5(page) {
      await openDiscussion(page, 'Customer interview notes');
      return (await page.getByText(/^\s*by /).innerText()).trim();
    },
  },
  'atomic-crm': {
    async T1(page, released) {
      await page.getByRole('link', { name: 'Contacts' }).first().click();
      await page.getByRole('link', { name: 'Create contact' }).click();
      await page.getByLabel('First name').fill('Maya');
      await page.getByLabel('Last name').fill('Lindqvist');
      if (released) await page.getByRole('textbox', { name: 'Title' }).fill('Operations Lead');
      await page.getByPlaceholder('Email').fill('maya.lindqvist@example.com');
      await pick(page, /company/i, 'Quitzon Group');
      await page.getByRole('button', { name: released ? 'Add contact' : 'Save' }).click();
      await page.getByText('Personal info').first().waitFor();
      return 'Done';
    },
    async T2(page, released) {
      await openContact(page, 'Meghan', 'Brakus');
      if (released) await page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Cold' }).click();
      else {
        await page.getByRole('combobox').filter({ hasText: 'Hot' }).first().click();
        await page.getByRole('option', { name: 'Cold' }).click();
      }
      return 'Done';
    },
    async T3(page) {
      await page.getByRole('link', { name: 'Deals' }).first().click();
      await page.getByRole('link', { name: 'New Deal' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Name').fill('Warehouse rollout');
      await pick(page, /company/i, 'Jenkins Group');
      await dialog.getByLabel(/amount|budget/i).fill('25000');
      await dialog.getByRole('combobox', { name: /stage/i }).click();
      await page.getByRole('option', { name: 'Proposal Sent' }).click();
      await dialog.getByRole('button', { name: 'Save' }).click();
      await dialog.waitFor({ state: 'hidden' });
      return 'Done';
    },
    async T4(page, released) {
      await openContact(page, 'Kim', 'Heidenreich');
      await page.getByRole('link', { name: 'Edit contact' }).click();
      if (released) await page.getByRole('button', { name: 'More actions' }).click();
      await page.getByRole('button', { name: /^Delete/ }).last().click();
      return 'Done';
    },
    async T5(page) {
      await page.getByRole('link', { name: 'Companies' }).first().click();
      await page.getByPlaceholder(/search/i).first().fill('Beer, Cole and Mante');
      await page.getByRole('link', { name: /Beer, Cole and Mante/ }).first().click();
      return (await page.getByRole('tab', { name: /deal/i }).innerText()).trim();
    },
  },
};

export const solve = (app: H2HApp, task: H2HTask, page: Page, released: boolean) => SOLVERS[app.id][task.id](page, released);
