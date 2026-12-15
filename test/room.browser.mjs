import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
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
  await host.getByRole('button', { name: 'Auction timings' }).click();
  await host.getByLabel('Timed auction').uncheck();
  await host.getByRole('button', { name: 'Create auction room' }).click();
  await host.getByRole('heading', { name: 'IPL 2027 Mini' }).waitFor();
  await awaitText(host, '0/10 claimed');
  assert.ok(await host.getByRole('button', { name: 'Start auction' }).isDisabled());

  await guest.goto(host.url());
  await guest.getByLabel('Display name').fill('Guest manager');
  await guest.getByRole('button', { name: 'Join auction room' }).click();
  await guest.getByRole('heading', { name: 'IPL 2027 Mini' }).waitFor();
  const roomCode = new URL(host.url()).searchParams.get('room');
  for (const page of [host, guest]) {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await page.bringToFront();
    const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await page.getByRole('button', { name: 'Copy invite link' }).click();
    await awaitText(page, 'Invite copied');
    assert.equal(await readClipboard(), host.url());
    await page.getByRole('button', { name: 'Copy room code' }).click();
    await awaitText(page, 'Code copied');
    assert.equal(await readClipboard(), roomCode);
    assert.ok(await page.locator('.room-top').evaluate(header => header.scrollWidth <= innerWidth));
  }
  await host.locator('.franchise-row').filter({ hasText: 'Chennai Super Kings' }).getByRole('button', { name: 'Claim' }).click();
  await host.getByRole('button', { name: 'Yours', exact: true }).waitFor();
  assert.ok(await host.getByRole('button', { name: 'Start auction' }).isDisabled());
  await guest.locator('.franchise-row').filter({ hasText: 'Gujarat Titans' }).getByRole('button', { name: 'Claim' }).click();

  const chat = page => page.getByRole('button', { name: /^Chat/ });
  const composer = page => page.getByLabel('Chat message');
  await chat(host).click();
  await composer(host).fill('Ready 🏏');
  await composer(host).press('Enter');
  await guest.locator('.chat-count').getByText('1').waitFor();
  await chat(guest).click();
  await awaitText(guest, 'Ready 🏏');
  await composer(guest).fill('Game on!');
  await guest.getByRole('button', { name: 'Send message' }).click();
  await awaitText(host, 'Game on!');
  for (const page of [host, guest]) {
    for (const theme of ['light', 'dark']) {
      if (await page.locator('html').getAttribute('data-theme') !== theme) await page.getByRole('button', { name: 'Dark mode' }).click();
      const rect = await page.locator('#manager-chat').boundingBox();
      assert.ok(rect.x >= 0 && rect.x + rect.width <= page.viewportSize().width);
      if (capture) await page.locator('#manager-chat').screenshot({ path: join(capture, 'chat-' + page.viewportSize().width + '-' + theme + '.png') });
    }
    await page.getByRole('button', { name: 'Close chat' }).click();
  }
  await guest.getByRole('button', { name: 'Dark mode' }).click();
  await guest.reload();
  await chat(guest).click();
  await awaitText(guest, 'Ready 🏏');
  await guest.getByRole('button', { name: 'Close chat' }).click();
  await host.getByText('Auction sets', { exact: true }).click();
  assert.ok(await host.getByRole('list', { name: 'Full set queue' }).getByRole('listitem').count() > 4);
  const setPicker = host.getByLabel('Choose a set');
  await setPicker.selectOption('BA1');
  assert.ok(await host.getByRole('region', { name: 'Players in Capped batters 1' }).getByRole('listitem').count() > 0);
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
  assert.equal(await guest.locator('.franchise-row').count(), 2);
  assert.match(await guest.locator('.stage-top').innerText(), /AL1/);
  await awaitText(guest, 'Next lot · Capped all-rounders 1');
  await guest.getByRole('button', { name: 'Dark mode' }).click();
  assert.equal(await guest.locator('html').getAttribute('data-theme'), 'dark');
  await guest.locator('.manager-seat img').evaluate((image) => image.decode());
  assert.equal(await guest.getByText('Auction sets', { exact: true }).count(), 0);
  const gujaratDesk = guest.locator('.franchise-info').filter({ hasText: 'Gujarat Titans' });
  await gujaratDesk.click();
  const gujaratSquad = guest.getByRole('dialog', { name: 'Gujarat Titans squad' });
  const purchases = gujaratSquad.getByRole('region', { name: 'Gujarat Titans purchases' });
  await purchases.getByText('No players bought yet.', { exact: true }).waitFor();
  await gujaratSquad.locator('.team-badge img').evaluate((image) => image.decode());
  await guest.keyboard.press('Escape');
  const playerName = await guest.locator('.stage h2').innerText();
  const bidLabel = await guest.getByRole('button', { name: /^Bid ₹/ }).textContent();
  assert.match(bidLabel, /₹/);
  await chat(host).click();
  await composer(host).fill('Bidding is open');
  await Promise.all([composer(host).press('Enter'), guest.getByRole('button', { name: /^Bid ₹/ }).click()]);
  await guest.locator('.chat-count').getByText('1').waitFor();
  await host.getByRole('button', { name: 'Close chat' }).click();
  await chat(guest).click();
  await awaitText(guest, 'Bidding is open');
  await guest.getByRole('button', { name: 'You lead' }).scrollIntoViewIfNeeded();
  await guest.getByRole('button', { name: 'Close chat' }).click();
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
  await gujaratDesk.click();
  const purchase = purchases.getByRole('listitem').filter({ hasText: playerName });
  await purchase.getByText(bidLabel.replace(/^Bid\s+/, ''), { exact: true }).waitFor();
  assert.equal(await purchases.getByRole('listitem').count(), 1);
  await gujaratSquad.getByRole('button', { name: 'Close dialog' }).click();
  await guest.locator('.franchise-info').filter({ hasText: 'Chennai Super Kings' }).click();
  await guest.getByRole('region', { name: 'Chennai Super Kings purchases' })
    .getByText('No players bought yet.', { exact: true }).waitFor();
  await guest.keyboard.press('Escape');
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
  await host.keyboard.press('Escape');

  await host.getByText('Auction sets', { exact: true }).click();
  await awaitText(host, 'Next · AL1');
  await setPicker.selectOption('BA1');
  await host.getByRole('button', { name: 'Call this set', exact: true }).click();
  await guest.getByRole('button', { name: /^Bid ₹/ }).waitFor();
  assert.match(await guest.locator('.stage-top').innerText(), /BA1/);
  await host.getByRole('button', { name: 'Close bidding' }).click();
  await awaitText(guest, 'UNSOLD');
  await host.getByRole('button', { name: 'Next player', exact: true }).click();
  await guest.getByRole('button', { name: /^Bid ₹/ }).click();
  await host.getByRole('button', { name: 'Pause auction' }).click();
  await host.getByRole('button', { name: 'Finish auction' }).click();
  await host.getByRole('button', { name: 'End auction now' }).click();
  const simulate = host.getByRole('button', { name: 'Simulate tournament' });
  await simulate.waitFor();
  assert.ok(await simulate.isDisabled());
  const early = await host.request.post(base + '/api/rooms/' + credentials.code + '/commands', {
    headers: { Authorization: 'Bearer ' + credentials.token },
    data: { id: 'blocked-before-ready', type: 'simulate' },
  });
  assert.equal(early.status(), 409);
  assert.match((await early.json()).error, /every franchise manager/i);
  await host.getByRole('button', { name: 'Mark ready', exact: true }).click();
  await host.getByRole('button', { name: 'Edit your lineup' }).waitFor();
  assert.ok(await simulate.isDisabled());
  await guest.getByText(/^4\/4 overseas starters/).waitFor();
  const jason = guest.getByRole('checkbox', { name: /^Jason Holder/ });
  const nationalStarter = guest.getByRole('checkbox', { name: /^Shubman Gill/ });
  await nationalStarter.uncheck();
  await awaitText(guest, '10/11 selected');
  assert.ok(await jason.isDisabled());
  assert.equal(await guest.getByLabel('Impact reserve').locator('option[value="jason-holder"]').getAttribute('disabled'), '');
  const guestCredentials = await guest.evaluate(() => JSON.parse(sessionStorage.getItem('auctionhub-session')));
  const guestHeaders = { Authorization: 'Bearer ' + guestCredentials.token };
  const suggested = await guest.request.get(base + '/api/rooms/' + credentials.code + '/lineup', { headers: guestHeaders });
  const lineup = await suggested.json();
  const invalidXI = lineup.xi.map(id => id === 'shubman-gill' ? 'jason-holder' : id);
  const invalid = await guest.request.post(base + '/api/rooms/' + credentials.code + '/commands', {
    headers: guestHeaders, data: { id: 'blocked-overseas-xi', type: 'ready', lineup: { xi: invalidXI, impact: null } },
  });
  assert.equal(invalid.status(), 409);
  assert.match((await invalid.json()).error, /5 overseas players. The limit is 4/);
  await nationalStarter.check();
  await guest.getByRole('button', { name: 'Mark ready', exact: true }).click();
  await guest.getByRole('button', { name: 'Edit your lineup' }).waitFor();
  await host.locator('.franchise-info').filter({ hasText: 'Gujarat Titans' }).click();
  const squadDialog = host.getByRole('dialog', { name: 'Gujarat Titans squad' });
  await squadDialog.getByText('Impact Player', { exact: true }).waitFor();
  const downloaded = host.waitForEvent('download');
  await squadDialog.getByRole('button', { name: 'Download squad PNG' }).click();
  const image = await downloaded;
  assert.equal(image.suggestedFilename(), 'gt-squad.png');
  assert.equal((await readFile(await image.path())).subarray(1, 4).toString(), 'PNG');
  await host.keyboard.press('Escape');
  await simulate.click();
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

test('timed rooms play each bid and result cue for listeners who enable sound', { timeout: 30_000 }, async (t) => {
  const app = makeServer({ database: ':memory:' });
  await once(app.server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  async function post(path, body, token) {
    const response = await fetch(base + '/api/rooms' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: JSON.stringify(body),
    });
    const value = await response.json();
    assert.ok(response.ok, value.error);
    return value;
  }

  const { code, token } = await post('', {
    name: 'Host', mode: 'mini',
    settings: { openSeconds: 5, bidSeconds: 4 },
  });
  const { token: guest } = await post('/' + code + '/join', { name: 'Guest' });
  await post('/' + code + '/commands', { id: 'claim-host-test', type: 'claim', teamId: 'RCB' }, token);
  await post('/' + code + '/commands', { id: 'claim-guest-test', type: 'claim', teamId: 'GT' }, guest);

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const hostContext = await browser.newContext();
  const page = await hostContext.newPage();
  const duplicate = await hostContext.newPage();
  const guestPage = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(8_000);
  duplicate.setDefaultTimeout(8_000);
  guestPage.setDefaultTimeout(8_000);
  for (const viewer of [page, duplicate, guestPage]) {
    await viewer.addInitScript(() => {
      window.auctionCues = [];
      window.disconnectedOutputs = 0;
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        window.auctionCues.push(Math.round(this.buffer.duration * 1_000));
        return start.apply(this, args);
      };
      const disconnect = GainNode.prototype.disconnect;
      GainNode.prototype.disconnect = function (...args) {
        window.disconnectedOutputs += 1;
        return disconnect.apply(this, args);
      };
    });
  }
  for (const viewer of [page, duplicate]) {
    await viewer.addInitScript(session => sessionStorage.setItem('auctionhub-session', JSON.stringify(session)), { code, token });
  }
  await guestPage.addInitScript(session => sessionStorage.setItem('auctionhub-session', JSON.stringify(session)), { code, token: guest });
  await Promise.all([page, duplicate, guestPage].map(viewer => viewer.goto(base + '/?room=' + code)));
  const hostSound = page.getByRole('button', { name: 'Sound effects', exact: true });
  const duplicateSound = duplicate.getByRole('button', { name: 'Sound effects', exact: true });
  const guestSound = guestPage.getByRole('button', { name: 'Sound effects', exact: true });
  await duplicateSound.and(duplicate.locator('[aria-pressed="false"]')).waitFor();
  assert.equal(await hostSound.getAttribute('aria-pressed'), 'false');
  await hostSound.click();
  assert.equal(await hostSound.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => localStorage.getItem('auctionhub-sound-effects')), 'on');
  await duplicateSound.and(duplicate.locator('[aria-pressed="true"]')).waitFor();
  await duplicate.getByRole('heading', { name: 'IPL 2027 Mini' }).click();
  await page.getByRole('button', { name: 'Start auction' }).click();
  const progress = page.getByRole('progressbar', { name: 'Time remaining' });
  await progress.waitFor();
  await page.locator('.lot-timing.urgent').waitFor();
  const beforeBid = Number(await progress.getAttribute('aria-valuenow'));
  assert.ok(beforeBid > 0 && beforeBid <= 60);
  await page.getByRole('button', { name: /^Bid ₹/ }).click();
  await page.getByRole('button', { name: 'You lead' }).waitFor();
  assert.ok(Number(await progress.getAttribute('aria-valuenow')) > beforeBid);
  await page.waitForFunction(() => window.auctionCues.length >= 1);
  await guestPage.locator('.lead-label').filter({ hasText: 'Leading · Royal Challengers Bengaluru' }).waitFor();
  assert.deepEqual(await guestPage.evaluate(() => window.auctionCues), []);
  await guestSound.click();
  assert.deepEqual(await guestPage.evaluate(() => window.auctionCues), []);

  await guestPage.getByRole('button', { name: 'Bid ₹2.25 Cr', exact: true }).click();
  await page.locator('.lead-label').filter({ hasText: 'Leading · Gujarat Titans' }).waitFor();
  await page.getByRole('button', { name: /^Bid ₹/ }).click();
  await page.getByRole('button', { name: 'You lead' }).waitFor();
  const soldPlayer = await page.locator('.stage h2').innerText();
  await page.getByRole('button', { name: 'Close bidding' }).click();
  for (const viewer of [page, duplicate, guestPage]) {
    await viewer.locator('.stage-top').getByText('Lot 2', { exact: true }).waitFor({ timeout: 2_500 });
    const sold = viewer.locator('.lot-result.sold');
    await sold.getByText('SOLD', { exact: true }).waitFor();
    assert.match(await sold.innerText(), /Lot 1/);
    assert.ok((await sold.innerText()).includes(soldPlayer));
    await viewer.getByRole('progressbar', { name: 'Time remaining' }).waitFor();
  }
  await page.locator('.ledger summary').filter({ hasText: /RCB · ₹/ }).waitFor();
  await awaitText(page, 'Royal Challengers Bengaluru has filled all 8 overseas squad slots.');
  assert.ok(await page.getByRole('button', { name: /^Bid ₹/ }).isDisabled());
  await page.waitForFunction(() => window.auctionCues.length >= 4);
  await guestPage.waitForFunction(() => window.auctionCues.length >= 3);
  assert.deepEqual(await page.evaluate(() => window.auctionCues), [120, 120, 120, 260]);
  assert.deepEqual(await duplicate.evaluate(() => window.auctionCues), []);
  assert.deepEqual(await guestPage.evaluate(() => window.auctionCues), [120, 120, 260]);
  await duplicateSound.click();
  await hostSound.and(page.locator('[aria-pressed="false"]')).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('auctionhub-sound-effects')), 'off');
  assert.equal(await page.evaluate(() => window.disconnectedOutputs), 1);
  const unsoldPlayer = await page.locator('.stage h2').innerText();
  await page.getByRole('button', { name: 'Close bidding' }).click();
  for (const viewer of [page, duplicate, guestPage]) {
    await viewer.locator('.stage-top').getByText('Lot 3', { exact: true }).waitFor({ timeout: 2_500 });
    const unsold = viewer.locator('.lot-result.unsold');
    await unsold.getByText('UNSOLD', { exact: true }).waitFor();
    assert.match(await unsold.innerText(), /Lot 2/);
    assert.ok((await unsold.innerText()).includes(unsoldPlayer));
    assert.equal(await viewer.locator('.lot-result.sold').count(), 0);
    await viewer.getByRole('progressbar', { name: 'Time remaining' }).waitFor();
  }
  await page.locator('.ledger').getByText('Unsold', { exact: true }).waitFor();
  await guestPage.waitForFunction(() => window.auctionCues.length >= 4);
  assert.deepEqual(await page.evaluate(() => window.auctionCues), [120, 120, 120, 260]);
  assert.deepEqual(await duplicate.evaluate(() => window.auctionCues), []);
  assert.deepEqual(await guestPage.evaluate(() => window.auctionCues), [120, 120, 260, 320]);
  assert.equal(await guestPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
