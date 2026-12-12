import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { makeServer } from '../server/index.mjs';

async function awaitText(page, text) {
  await page.getByText(text, { exact: true }).first().waitFor();
}

test('two browsers share a sale, resume their seats and get the same tournament champion', { timeout: 55_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'auctionhub-browser-'));
  const database = join(directory, 'rooms.sqlite');
  let app = makeServer({ database });
  await once(app.server.listen(0, '127.0.0.1'), 'listening');
  const port = app.server.address().port;
  const base = 'http://127.0.0.1:' + port;
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const host = await browser.newPage({ viewport: { width: 1365, height: 900 } });
  const guest = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, colorScheme: 'light' });
  const runtimeErrors = [];
  for (const page of [host, guest]) {
    page.setDefaultTimeout(9_000);
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
  }
  await host.goto(base);
  const capture = process.env.AUCTIONHUB_TEST_SCREENSHOTS;
  if (capture) {
    await mkdir(capture, { recursive: true });
    await host.screenshot({ path: join(capture, 'home.png') });
  }
  const directoryPage = await browser.newPage({ viewport: { width: 1024, height: 900 } });
  directoryPage.on('pageerror', (error) => runtimeErrors.push(error.message));
  // Keep the UI test independent of the IPL image CDN.
  await directoryPage.route('https://www.iplt20.com/_next/image?*', (route) => route.fulfill({
    contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
  }));
  await directoryPage.goto(base + '/?players=1');
  await directoryPage.getByRole('heading', { name: 'Player directory' }).waitFor();
  await directoryPage.getByRole('textbox', { name: 'Search players' }).fill('Virat Kohli');
  await directoryPage.getByRole('heading', { name: 'Virat Kohli', exact: true }).waitFor();
  const portrait = directoryPage.getByRole('img', { name: 'Virat Kohli in the RCB jersey', exact: true });
  await portrait.waitFor();
  const portraitSource = new URL(await portrait.getAttribute('src'));
  assert.equal(portraitSource.hostname, 'www.iplt20.com');
  assert.match(decodeURIComponent(portraitSource.searchParams.get('url')), /player\/8903\/2138\/13144\.png/);
  await directoryPage.getByRole('combobox', { name: 'Stat format' }).selectOption({ label: 'Recent T20' });
  if (capture) await directoryPage.screenshot({ path: join(capture, 'directory.png') });
  await directoryPage.getByRole('textbox', { name: 'Search players' }).fill('Bevon Jacobs');
  const fallback = directoryPage.getByRole('img', { name: 'Bevon Jacobs', exact: true });
  await fallback.waitFor();
  assert.equal(await fallback.getAttribute('src'), '/portraits/bevon-jacobs.webp');
  await directoryPage.getByRole('textbox', { name: 'Search players' }).fill('Jitender Pal');
  await directoryPage.getByRole('heading', { name: 'Jitender Pal', exact: true }).waitFor();
  await directoryPage.getByText('Photo unavailable', { exact: true }).waitFor();
  await directoryPage.close();
  const offlinePortraitPage = await browser.newPage();
  await offlinePortraitPage.route((url) => url.hostname === 'www.iplt20.com' && url.pathname === '/_next/image', (route) => route.abort());
  await offlinePortraitPage.goto(base + '/?players=1');
  await offlinePortraitPage.getByRole('textbox', { name: 'Search players' }).fill('Virat Kohli');
  const afterFailure = offlinePortraitPage.getByRole('img', { name: 'Virat Kohli', exact: true });
  await afterFailure.waitFor({ timeout: 9000 });
  assert.equal(await afterFailure.getAttribute('src'), '/portraits/virat-kohli.webp');
  await offlinePortraitPage.close();
  await host.getByLabel('Display name').fill('Auctioneer');
  await host.getByRole('button', { name: /2027 Mini/ }).click();
  await host.getByRole('button', { name: 'Mumbai Indians', exact: true }).click();
  await host.getByRole('button', { name: 'Gujarat Titans', exact: true }).click();
  await host.getByRole('button', { name: 'Auction timings' }).click();
  await host.getByLabel('Timed auction').uncheck();
  await host.getByRole('button', { name: 'Create auction room' }).click();
  await host.getByRole('heading', { name: 'IPL 2027 Mini' }).waitFor();

  await guest.goto(host.url());
  await guest.getByLabel('Display name').fill('Guest manager');
  await guest.getByRole('button', { name: 'Join auction room' }).click();
  await guest.getByRole('heading', { name: 'IPL 2027 Mini' }).waitFor();
  await host.getByRole('button', { name: 'Claim', exact: true }).first().click();
  await host.getByRole('button', { name: 'Yours', exact: true }).waitFor();
  await guest.getByRole('button', { name: 'Claim', exact: true }).click();

  await host.getByText('Auction sets', { exact: true }).click();
  assert.ok(await host.getByRole('list', { name: 'Full set queue' }).getByRole('listitem').count() > 4);
  const setPicker = host.getByLabel('Choose a set');
  await setPicker.selectOption('BA1');
  await host.getByRole('button', { name: 'Move down', exact: true }).click();
  await awaitText(host, 'Next · AL1');
  await host.getByRole('button', { name: 'Move up', exact: true }).click();
  await awaitText(host, 'Next · BA1');
  await host.getByRole('button', { name: 'Skip set', exact: true }).click();
  await awaitText(host, 'Next · AL1');
  await host.getByRole('button', { name: 'Restore set', exact: true }).click();
  await awaitText(host, 'Next · BA1');
  await setPicker.selectOption('AL1');
  await host.getByRole('button', { name: 'Make next', exact: true }).click();
  await awaitText(host, 'Next · AL1');
  await host.getByRole('button', { name: 'Start auction' }).click();
  await guest.getByRole('button', { name: /^Bid ₹/ }).waitFor();
  assert.match(await guest.locator('.stage-top').innerText(), /AL1/);
  await awaitText(guest, 'Next lot · Capped all-rounders 1');
  await guest.getByRole('button', { name: 'Dark mode' }).click();
  assert.equal(await guest.locator('html').getAttribute('data-theme'), 'dark');
  await guest.locator('.manager-seat img').evaluate((image) => image.decode());
  assert.equal(await guest.getByText('Auction sets', { exact: true }).count(), 0);
  const purchases = guest.getByRole('region', { name: 'Gujarat Titans purchases' });
  await purchases.getByText('No players bought yet.', { exact: true }).waitFor();
  const playerName = await guest.locator('.stage h2').innerText();
  const bidLabel = await guest.getByRole('button', { name: /^Bid ₹/ }).textContent();
  assert.match(bidLabel, /₹/);
  await guest.getByRole('button', { name: /^Bid ₹/ }).click();
  await host.locator('.lead-label').filter({ hasText: 'Leading · Gujarat Titans' }).waitFor();
  await guest.getByRole('button', { name: 'You lead' }).waitFor();
  assert.equal(await purchases.getByRole('listitem').count(), 0);
  if (capture) {
    await host.screenshot({ path: join(capture, 'live-desktop.png'), fullPage: true });
    await guest.screenshot({ path: join(capture, 'live-mobile.png'), fullPage: true });
  }
  assert.equal(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await host.getByRole('button', { name: 'Close bidding' }).click();
  await guest.getByRole('heading', { name: /auction ledger/i }).waitFor();
  await awaitText(guest, 'SOLD');
  const purchase = purchases.getByRole('listitem').filter({ hasText: playerName });
  await purchase.getByText(bidLabel.replace(/^Bid\s+/, ''), { exact: true }).waitFor();
  assert.equal(await purchases.getByRole('listitem').count(), 1);
  await guest.locator('.franchise-info').filter({ hasText: 'Chennai Super Kings' }).click();
  await guest.getByRole('region', { name: 'Chennai Super Kings purchases' })
    .getByText('No players bought yet.', { exact: true }).waitFor();
  const savedUrl = host.url();
  const credentials = await host.evaluate(() => JSON.parse(sessionStorage.getItem('auctionhub-session')));

  await app.close();
  app = makeServer({ database });
  await once(app.server.listen(port, '127.0.0.1'), 'listening');
  await host.goto(savedUrl);
  await awaitText(host, 'SOLD');
  const recovered = await host.request.get(base + '/api/rooms/' + credentials.code, {
    headers: { Authorization: 'Bearer ' + credentials.token },
  });
  assert.equal(recovered.status(), 200);
  const { results } = await recovered.json();
  assert.equal(results[0].teamId, 'GT');
  await host.locator('.franchise-info').filter({ hasText: 'Gujarat Titans' }).click();
  await host.getByRole('region', { name: 'Gujarat Titans purchases' })
    .getByRole('listitem').filter({ hasText: playerName }).waitFor();

  await host.getByText('Auction sets', { exact: true }).click();
  await awaitText(host, 'Next · AL1');
  await setPicker.selectOption('BA1');
  await host.getByRole('button', { name: 'Call this set', exact: true }).click();
  await guest.getByRole('button', { name: /^Bid ₹/ }).waitFor();
  assert.match(await guest.locator('.stage-top').innerText(), /BA1/);
  await host.getByRole('button', { name: 'Close bidding' }).click();
  await awaitText(guest, 'UNSOLD');
  await host.getByRole('button', { name: 'Finish auction' }).click();
  await host.getByRole('button', { name: 'Simulate tournament' }).click();
  await awaitText(host, '2,000 seasons');
  await awaitText(guest, '2,000 seasons');
  assert.equal(await guest.locator('.trophy-result').innerText(), await host.locator('.trophy-result').innerText());

  const megaHost = await browser.newPage();
  const formerManager = await browser.newPage();
  for (const page of [megaHost, formerManager]) {
    page.setDefaultTimeout(9_000);
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
  }
  await megaHost.goto(base);
  await megaHost.getByLabel('Display name').fill('Mega auctioneer');
  await megaHost.getByRole('button', { name: 'Mumbai Indians', exact: true }).click();
  await megaHost.getByRole('button', { name: 'Royal Challengers Bengaluru', exact: true }).click();
  await megaHost.getByRole('button', { name: 'Auction timings' }).click();
  await megaHost.getByLabel('Timed auction').uncheck();
  await megaHost.getByRole('button', { name: 'Create auction room' }).click();
  await megaHost.getByRole('heading', { name: 'Fantasy Mega 2027' }).waitFor();
  await formerManager.goto(megaHost.url());
  await formerManager.getByLabel('Display name').fill('Former team manager');
  await formerManager.getByRole('button', { name: 'Join auction room' }).click();
  await megaHost.locator('.franchise-row').filter({ hasText: 'Chennai Super Kings' }).getByRole('button', { name: 'Claim' }).click();
  await formerManager.locator('.franchise-row').filter({ hasText: 'Royal Challengers Bengaluru' }).getByRole('button', { name: 'Claim' }).click();
  await megaHost.getByRole('button', { name: 'Start auction' }).click();
  await megaHost.getByRole('heading', { name: 'Virat Kohli', exact: true }).waitFor();
  await megaHost.getByRole('button', { name: /^Bid ₹/ }).click();
  await megaHost.getByRole('button', { name: 'Close bidding' }).click();
  await formerManager.getByRole('button', { name: 'Signal RTM' }).click();
  await megaHost.getByLabel('Final offer (₹ lakh)').fill('125');
  await megaHost.getByRole('button', { name: 'Raise', exact: true }).click();
  await formerManager.getByRole('button', { name: 'Match ₹1.25 Cr', exact: true }).click();
  await awaitText(megaHost, 'SOLD');
  const rtmRoom = await formerManager.evaluate(() => JSON.parse(sessionStorage.getItem('auctionhub-session')));
  const rtmResponse = await formerManager.request.get(base + '/api/rooms/' + rtmRoom.code, {
    headers: { Authorization: 'Bearer ' + rtmRoom.token },
  });
  assert.equal(rtmResponse.status(), 200);
  const rtmState = await rtmResponse.json();
  const rcb = rtmState.teams.find((team) => team.id === 'RCB');
  assert.equal(rcb.rtmLeft, 5);
  assert.equal(rcb.purse, 1_187_500_000);
  assert.equal(rtmState.results.at(-1).rtm, true);
  assert.equal(rtmState.results.at(-1).teamId, rcb.id);
  assert.deepEqual(runtimeErrors, []);
});
