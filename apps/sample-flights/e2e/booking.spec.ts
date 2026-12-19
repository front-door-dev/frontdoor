import { expect, test, type Page } from '@playwright/test';

async function search(page: Page) {
  await page.goto('/');
  await page.getByLabel('From').selectOption('TLV');
  await page.getByRole('combobox', { name: 'To', exact: true }).selectOption('JFK');
  await page.getByLabel('Date').fill('2027-02-01');
  await page.getByLabel('Passengers').fill('2');
  await page.getByRole('button', { name: 'Search flights' }).click();
  await expect(page.getByRole('heading', { name: 'Flights from Tel Aviv to New York' })).toBeVisible();
}

test('human books a nonstop flight end to end', async ({ page }) => {
  await search(page);
  await expect(page.getByText(/^\d+ flights found$/)).toBeVisible();

  await page.getByLabel('Max stops').selectOption('0');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/maxStops=0/);
  const flights = page.getByRole('list', { name: 'Flights' }).getByRole('listitem');
  await expect(flights.first()).toContainText('Nonstop');
  const firstCount = await flights.count();
  for (let i = 0; i < firstCount; i++) await expect(flights.nth(i)).toContainText('Nonstop');

  await flights.first().getByRole('button', { name: 'View details' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /Standard/ }).click();
  await dialog.getByRole('button', { name: 'Continue to checkout' }).click();

  await expect(page).toHaveURL(/\/checkout\/TLV-JFK-20270201-\d+\?fare=standard&passengers=2/);
  await page.getByLabel('First name').fill('Ada');
  await page.getByLabel('Last name').fill('Lovelace');
  await page.getByLabel('Date of birth').fill('1990-12-10');
  await page.getByLabel('Email').fill('ada@example.com');
  await page.getByLabel('Phone').fill('+972501234567');
  await page.getByLabel('Name on card').fill('Ada Lovelace');
  await page.getByLabel('Card number').fill('4242 4242 4242 4242');
  await page.getByLabel('Expiry (MM/YY)').fill('12/30');
  await page.getByLabel('CVC').fill('123');
  await page.getByRole('button', { name: 'Review booking' }).click();

  await expect(page.getByRole('heading', { name: 'Review your booking' })).toBeVisible();
  await expect(page.getByText('Card ending 4242')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm and pay' }).click();

  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
  await expect(page).toHaveURL(/\/confirmation\/BK-[A-Z0-9]{6}$/);
  await expect(page.getByText(/BK-[A-Z0-9]{6}/)).toBeVisible();
});

test('filters survive a page reload', async ({ page }) => {
  await search(page);
  await page.getByLabel('Sort by').selectOption('duration');
  await page.getByLabel('Max price (USD)').fill('700');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/sort=duration/);
  await page.reload();
  await expect(page.getByLabel('Sort by')).toHaveValue('duration');
  await expect(page.getByLabel('Max price (USD)')).toHaveValue('700');
});

test('checkout blocks invalid card details', async ({ page }) => {
  await search(page);
  await page.getByRole('list', { name: 'Flights' }).getByRole('listitem').first().getByRole('button', { name: 'View details' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Basic/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Continue to checkout' }).click();
  await page.getByLabel('Card number').fill('1234 5678 9012 3456');
  await page.getByRole('button', { name: 'Review booking' }).click();
  await expect(page.getByText('Card number is invalid')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Review your booking' })).toHaveCount(0);
});
