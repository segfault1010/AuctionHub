import { existsSync, readFileSync } from 'node:fs';

export const catalogVersion = 'ipl-2027-pre-auction-2026-12-10-r4';
export const catalogAsOf = '2026-12-10';
export const catalogSources = {
  shortlist: 'https://www.iplt20.com/news/article/tata-ipl-2027-player-auction-list-announced',
  retentions: 'https://www.iplt20.com/news/article/tata-ipl-2027-player-retentions-announced',
  balances: 'https://www.iplt20.com/auction/2027/to-be-auctioned',
  trade: 'https://www.iplt20.com/news/article/pbks-gt-complete-player-trade-involving-suryansh-shedge-and-gurnoor-brar',
  stats: 'https://cricsheet.org/downloads/',
  attribution: 'https://cricsheet.org/licensing/',
};

function readRows(filename) {
  const [head, ...rows] = readFileSync(new URL(filename, import.meta.url), 'utf8').trimEnd().split(/\r?\n/);
  const columns = head.split('\t');
  return rows.map(row => {
    const values = row.split('\t');
    return Object.fromEntries(columns.map((key, index) => [key, values[index] ?? '']));
  });
}

function readOptionalJson(filename) {
  const url = new URL(filename, import.meta.url);
  return existsSync(url) ? JSON.parse(readFileSync(url, 'utf8')) : {};
}

export const playerId = name => name.toLowerCase().normalize('NFKD')
  .replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const lakhs = amount => Number(amount) * 100_000;
const metadata = readOptionalJson('player-stats.json');
const photos = readOptionalJson('portraits.json');
const linkedPhotos = readOptionalJson('linked-portraits.json');
const jerseyPortraits = readOptionalJson('jersey-portraits.json');

function portraitFor(id) {
  if (Object.hasOwn(photos, id)) return photos[id];
  if (!Object.hasOwn(linkedPhotos, id)) return {};
  const [artist, photo, source] = linkedPhotos[id];
  return { photo, photoCredit: { artist, source } };
}

export function roomPlayerProfiles(index) {
  return Object.values(index).map(player => ({
    ...player,
    ...(!player.photo && portraitFor(player.id)),
    jerseyPortrait: player.jerseyPortrait ?? jerseyPortraits[player.id],
  }));
}

function enrich(player) {
  const data = metadata[player.id] ?? {};
  return { ...player, ...data, ...portraitFor(player.id), jerseyPortrait: jerseyPortraits[player.id],
    iplMatches: Math.max(player.iplMatches ?? 0, data.iplMatches ?? 0) };
}

const miniPlayers = readRows('shortlist.tsv').map(row => enrich({
  id: playerId(row.name),
  name: row.name,
  country: row.country,
  overseas: row.country !== 'India',
  role: row.role,
  capped: row.status === 'Capped',
  status: row.status,
  reserve: lakhs(row.reserveLakh),
  setNumber: Number(row.setNumber),
  set: row.set,
  lot: Number(row.lot),
  formerTeam: row.formerTeam || null,
  battingHand: row.battingHand,
  bowlingStyle: row.bowlingStyle,
  iplMatches: Number(row.iplMatches),
  publishedIpl: { career: Number(row.iplMatches), previousSeason: Number(row.lastIplMatches) },
  association: row.association,
  mini: true,
}));

// Role letters map to retained.tsv in published roster order. Countries identify overseas
// players in that same order, and the fantasy preset uses the curated India capped list.
const roleNames = { B: 'Batter', A: 'All-rounder', P: 'Bowler', W: 'Wicketkeeper' };
const teamRows = [
  ['CSK', 'Chennai Super Kings', '#f7cb32', 2805, 200, 'P P B B P A A W A P P P A B W B A P W', 'WI ZA AU EN EN AF'],
  ['DC', 'Delhi Capitals', '#508af0', 3950, 550, 'B A A B W P P A P B W B A W P P', 'ZA NZ ZA ZA'],
  ['GT', 'Gujarat Titans', '#668bc4', 875, 0, 'W P A P P A A W P W P P P A P P A P B B W A', 'NZ WI EN ZA AF EN'],
  ['KKR', 'Kolkata Knight Riders', '#a78ce1', 4165, 600, 'B A A W P P B P A B B B P A W P P', 'AU NZ WI WI NZ'],
  ['LSG', 'Lucknow Super Giants', '#67ccda', 4745, 0, 'B A P B A A B P W P P A P W W P A A', 'ZA AU AU WI EN'],
  ['MI', 'Mumbai Indians', '#52a8ec', 3025, 235, 'P P A P A A W P A B W A B B B A', 'ZA NZ ZA ZA WI EN'],
  ['PBKS', 'Punjab Kings', '#ed625b', 1860, 0, 'A P A A B A A A A W B B B A W P P P P', 'AF AU AU ZA AU AU'],
  ['RR', 'Rajasthan Royals', '#f47bbb', 2705, 0, 'B P A W W P W P P P P A A P B P B P B', 'LK ZA EN ZA ZA'],
  ['RCB', 'Royal Challengers Bengaluru', '#ef6261', 1415, 0, 'P P B P W W P A A P W B P A P B A P B P', 'NZ EN AU LK EN WI AU'],
  ['SRH', 'Sunrisers Hyderabad', '#fa8b48', 4015, 0, 'A B P P A W W P P P A P P P W P B P', 'EN LK ZA AU AU'],
];
const countries = { AF: 'Afghanistan', AU: 'Australia', EN: 'England', NZ: 'New Zealand',
  LK: 'Sri Lanka', ZA: 'South Africa', WI: 'West Indies' };
const cappedIndia = new Set([
  'Abhishek Sharma', 'Anshul Kamboj', 'Arshdeep Singh', 'Axar Patel', 'Bhuvneshwar Kumar',
  'Devdutt Padikkal', 'Dhruv Jurel', 'Gurnoor Brar', 'Hardik Pandya', 'Harshal Patel',
  'Harshit Rana', 'Ishan Kishan', 'Jasprit Bumrah', 'Jayant Yadav', 'Jitesh Sharma',
  'Khaleel Ahmed', 'KL Rahul', 'Kuldeep Yadav', 'Mohammad Siraj', 'Mohammed Shami',
  'Mukesh Kumar', 'Nitish Kumar Reddy', 'Prasidh Krishna', 'R Sai Kishore', 'Rahul Chahar',
  'Rajat Patidar', 'Ramandeep Singh', 'Ravi Bishnoi', 'Ravindra Jadeja', 'Rinku Singh',
  'Rishabh Pant', 'Riyan Parag', 'Rohit Sharma', 'Ruturaj Gaikwad', 'Sai Sudharsan',
  'Sanju Samson', 'Sarfaraz Khan', 'Shardul Thakur', 'Shivam Dube', 'Shreyas Iyer',
  'Shubman Gill', 'Suryakumar Yadav', 'Suryansh Shedge', 'Tilak Varma', 'Varun Chakaravarthy',
  'Venkatesh Iyer', 'Virat Kohli', 'Washington Sundar', 'Yashasvi Jaiswal', 'Yuzvendra Chahal',
]);
const aliases = { 'Gurnoor Singh Brar': 'Gurnoor Brar', 'Lungisani Ngidi': 'Lungi Ngidi',
  'Mohd. Arshad Khan': 'Mohammad Arshad Khan', 'R. Sai Kishore': 'R Sai Kishore',
  'Shubham Gill': 'Shubman Gill', 'Krains Fulget': 'Krains Fuletra', 'Sail Arora': 'Salil Arora' };

const retainedRows = readRows('retained.tsv');
const retained = [];
export const teams = teamRows.map(([id, name, color, purse, deduction, roles, countryCodes]) => {
  const homeRows = retainedRows.filter(row => row.team === id);
  const roleSequence = roles.replaceAll(' ', '');
  const overseasCountries = countryCodes.split(' ');
  if (roleSequence.length !== homeRows.length) throw new Error(`Check roster roles for ${id}`);
  const roster = homeRows.map((row, index) => {
    const name = aliases[row.name] ?? row.name;
    const overseas = row.overseas === '1';
    const country = overseas ? countries[overseasCountries.shift()] : 'India';
    if (!country) throw new Error(`Check country for ${name}`);
    const capped = overseas || cappedIndia.has(name);
    const role = roleNames[roleSequence[index]];
    const reserve = lakhs(capped ? 100 : 30);
    const metadata = enrich({
      id: playerId(name), name, country, overseas, role, capped,
      status: capped ? 'Capped' : 'Uncapped', reserve, formerTeam: id,
      set: `${capped ? 'Capped' : 'Uncapped'} ${role}`,
      setNumber: capped ? 1 : 6,
      reserveSource: 'Fantasy reserve price',
      contract: lakhs(row.salaryLakh), mini: false,
    });
    retained.push(metadata);
    return metadata.id;
  });
  return { id, name, color, purse: lakhs(purse), deduction: lakhs(deduction), roster };
});

function transfer(name, from, to, newSalary) {
  const player = retained.find(entry => entry.name === name);
  if (!player || player.formerTeam !== from) throw new Error(`Invalid trade for ${name}`);
  const original = teams.find(team => team.id === from);
  const destination = teams.find(team => team.id === to);
  original.roster = original.roster.filter(id => id !== player.id);
  original.purse += player.contract;
  destination.roster.push(player.id);
  destination.purse -= newSalary;
  player.formerTeam = to;
  player.contract = newSalary;
}

// Both players changed clubs on December 9. The opening balance in the retained-player
// announcement predates this trade, so apply the outgoing and incoming fees once.
transfer('Suryansh Shedge', 'PBKS', 'GT', lakhs(100));
transfer('Gurnoor Brar', 'GT', 'PBKS', lakhs(130));
export const players = [...miniPlayers, ...retained];
