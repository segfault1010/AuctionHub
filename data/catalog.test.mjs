import { existsSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogAsOf, players, roomPlayerProfiles, teams } from './catalog.mjs';

const playersById = new Map(players.map(player => [player.id, player]));

test('the 2027 shortlist matches the official set, category and purse breakdowns', () => {
  const shortlist = players.filter(player => player.mini);
  assert.equal(shortlist.length, 282);
  assert.equal(playersById.size, players.length);
  assert.deepEqual(shortlist.map(player => player.lot), Array.from({ length: 282 }, (_, index) => index + 1));
  assert.equal(new Set(shortlist.map(player => player.setNumber)).size, 39);
  assert.equal(shortlist.filter(player => player.overseas).length, 74);
  const reservePrices = Object.groupBy(shortlist, player => player.reserve / 100_000);
  assert.deepEqual(Object.fromEntries(Object.entries(reservePrices).map(([price, entries]) => [price, entries.length])),
    { 30: 196, 40: 4, 50: 6, 75: 26, 100: 16, 125: 2, 150: 7, 200: 25 });
});

test('every franchise reconciles against ₹130 crore after trade fees and deductions', () => {
  const ids = teams.flatMap(team => team.roster);
  assert.equal(teams.length, 10);
  assert.equal(ids.length, 184);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.filter(id => playersById.get(id).overseas).length, 55);
  for (const team of teams) {
    const roster = team.roster.map(id => playersById.get(id));
    assert.ok(roster.every(player => player.formerTeam === team.id && !player.mini));
    assert.equal(team.purse + team.deduction + roster.reduce((total, player) => total + player.contract, 0), 1_300_000_000);
  }
  assert.equal(playersById.get('suryansh-shedge').formerTeam, 'GT');
  assert.equal(playersById.get('suryansh-shedge').contract, 10_000_000);
  assert.equal(playersById.get('gurnoor-brar').formerTeam, 'PBKS');
  assert.equal(teams.find(team => team.id === 'GT').purse, 90_500_000);
  assert.equal(teams.find(team => team.id === 'PBKS').purse, 176_000_000);
});

test('IPL career, domestic debutant and current form records carry source coverage', () => {
  const virat = playersById.get('virat-kohli');
  const forrester = playersById.get('dian-forrester');
  assert.equal(virat.stats.format, 'IPL');
  assert.ok(virat.stats.runs > 8_000);
  assert.equal(forrester.iplMatches, 0);
  assert.equal(forrester.stats.format, 'Domestic T20');
  assert.ok(forrester.stats.matches > 0);
  assert.ok(forrester.form.matches > 0);
  for (const player of players) {
    for (const record of [player.stats, player.form].filter(Boolean)) {
      assert.ok(record.to <= catalogAsOf);
      assert.ok(record.from <= record.to);
      assert.ok(record.source.startsWith('https://cricsheet.org/'));
    }
    if (player.photo) assert.ok(player.photoCredit.artist && player.photoCredit.source);
  }
});

test('the player directory covers every catalog identity and publishes real formats and photo credits', () => {
  assert.equal(new Set(players.map(player => player.id)).size, players.length);
  const shortlist = players.filter(player => player.mini);
  assert.ok(shortlist.every(player => Number.isSafeInteger(player.publishedIpl?.career)
    && Number.isSafeInteger(player.publishedIpl?.previousSeason)));
  const formats = new Set(players.flatMap(player => (player.additionalStats ?? []).map(record => record.format)));
  assert.ok(formats.has('First-class') && formats.has('List A') && formats.has('T20I'));
  assert.ok(players.filter(player => player.photo).length > 29);
  for (const player of players.filter(candidate => candidate.photo)) {
    assert.ok(player.photoCredit?.artist && player.photoCredit?.source);
  }
});

test('credited portraits are bundled in the public directory', () => {
  const portraits = JSON.parse(readFileSync(new URL('portraits.json', import.meta.url), 'utf8'));
  for (const [id, portrait] of Object.entries(portraits)) {
    assert.equal(portrait.photo, '/portraits/' + id + '.webp');
    assert.ok(existsSync(new URL('../public' + portrait.photo, import.meta.url)), id);
    assert.ok(portrait.originalPhoto?.startsWith('https://'));
    assert.ok(portrait.photoCredit?.licenseUrl);
  }
  for (const player of players.filter(candidate => candidate.photo?.startsWith('/'))) {
    assert.equal(player.photo, portraits[player.id]?.photo, player.name);
  }
  const linked = JSON.parse(readFileSync(new URL('linked-portraits.json', import.meta.url), 'utf8'));
  const playersById = new Map(players.map(player => [player.id, player]));
  const imageUrls = new Set();
  for (const [id, [provider, url, source]] of Object.entries(linked)) {
    const player = playersById.get(id);
    assert.equal(player?.photo, url, id);
    assert.equal(player.photoCredit.artist, provider);
    assert.equal(player.photoCredit.source, source);
    assert.match(source, /^https:\/\/(www\.cricbuzz\.com\/(profiles|cricket-news)|www\.espncricinfo\.com\/cricketers)\//);
    assert.match(url, /^https:\/\/(static\.cricbuzz\.com|a\.espncdn\.com)\//);
    assert.ok(!imageUrls.has(url), id);
    imageUrls.add(url);
  }
});

test('jersey portraits resolve to official IPL assets and keep the previous club across a trade', () => {
  const jerseys = players.filter(player => player.jerseyPortrait);
  const teamIds = new Set(teams.map(team => team.id));
  const clubsBeforeTrade = { 'suryansh-shedge': 'PBKS', 'gurnoor-brar': 'GT' };
  assert.deepEqual(new Set(jerseys.map(player => player.jerseyPortrait.team)), teamIds);
  for (const { id, name, formerTeam, jerseyPortrait } of jerseys) {
    if (formerTeam) assert.equal(jerseyPortrait.team, clubsBeforeTrade[id] ?? formerTeam, name);
    const image = new URL(jerseyPortrait.photo);
    assert.equal(image.origin, 'https://www.iplt20.com', name);
    assert.equal(image.pathname, '/_next/image', name);
    const asset = new URL(image.searchParams.get('url'), image.origin);
    assert.match(asset.searchParams.get('pathname'), /^player\/\d+\/\d+\/\d+\.png$/, name);
    assert.match(jerseyPortrait.source, /^https:\/\/www\.iplt20\.com\/(players|matches)\//, name);
  }
  const traded = playersById.get('suryansh-shedge');
  assert.equal(traded.jerseyPortrait.team, 'PBKS');
  const { jerseyPortrait, ...olderRoomPlayer } = traded;
  assert.deepEqual(roomPlayerProfiles({ [traded.id]: olderRoomPlayer }), [traded]);
  assert.equal(olderRoomPlayer.jerseyPortrait, undefined);
});
