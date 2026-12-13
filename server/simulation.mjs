import { playerRatings } from './simulation-ratings.mjs';
import { SCORING_PRIORS } from './simulation-priors.mjs';

export const MODEL_VERSION = 't20-1.0.0';

const LIMIT = 120;
const XI_OVERSEAS_LIMIT = 4;
const PHASE = ['powerplay', 'middle', 'death'];
const BOWLING_ROLES = new Set(['Bowler', 'All-rounder']);
const canBowl = player => BOWLING_ROLES.has(player.role);
const canKeep = player => player.role === 'Wicketkeeper';
const overseas = players => players.filter(player => player.overseas).length;
const clamp = (value, lower, upper) => Math.min(upper, Math.max(lower, value));
const canField = players => players.some(canKeep) && players.filter(canBowl).length >= 5;

function validateFielding(players) {
  if (!players.some(canKeep)) throw new Error('The fielding XI needs a wicketkeeper.');
  if (players.filter(canBowl).length < 5) {
    throw new Error('The fielding XI needs five bowlers or all-rounders to cover 20 overs.');
  }
}

function resolveLineup(team, playerIndex, lineup) {
  const owned = new Set(team.roster);
  if (!Array.isArray(lineup?.xi) || lineup.xi.length !== 11 || new Set(lineup.xi).size !== 11) {
    throw new Error('Choose 11 distinct squad players.');
  }
  const xi = lineup.xi.map(id => playerIndex.get(id));
  if (xi.some(player => !player || !owned.has(player.id))) {
    throw new Error('Every lineup player must belong to the squad.');
  }
  const overseasStarters = overseas(xi);
  if (overseasStarters > XI_OVERSEAS_LIMIT) {
    throw new Error(`Your starting XI has ${overseasStarters} overseas players. The limit is ${XI_OVERSEAS_LIMIT}.`);
  }
  if (!lineup.impact) {
    validateFielding(xi);
    return { xi, changed: null };
  }

  const incoming = playerIndex.get(lineup.impact.in);
  const outgoingIndex = lineup.xi.indexOf(lineup.impact.out);
  if (!incoming || !owned.has(incoming.id) || lineup.xi.includes(incoming.id) || outgoingIndex < 0) {
    throw new Error('Choose a squad reserve and a starting XI player for the Impact substitution.');
  }
  if (incoming.overseas && overseasStarters === XI_OVERSEAS_LIMIT) {
    throw new Error('With four overseas starters, the Impact Player must be Indian.');
  }
  const changed = [...xi];
  changed[outgoingIndex] = incoming;

  if (!canField(xi)) validateFielding(changed);
  return { xi, changed };
}

export function validateLineup({ team, players, lineup }) {
  resolveLineup(team, new Map(players.map(player => [player.id, player])), lineup);
}

function compareBowling(a, b, phase) {
  return bowlingScore(b, phase) - bowlingScore(a, phase) || a.id.localeCompare(b.id);
}

function bowlingScore(player, phase = 'middle') {
  const rating = player.ratings[phase];
  return 13 * rating.wicketRate - rating.runsAllowed;
}

function battingScore(player, phase = 'middle') {
  const rating = player.ratings[phase];
  return rating.scoreRate - 5 * rating.dismissalRate;
}

function lineupValue(player) {
  const batting = (battingScore(player, 'powerplay') + battingScore(player, 'middle') + battingScore(player, 'death')) / 3;
  const bowling = canBowl(player) ? Math.max(0, 0.75 + bowlingScore(player)) : 0;
  return batting + 0.9 * bowling + (player.role === 'Bowler' ? 0.2 : 0);
}

function suggest(team, index) {
  const squad = [...new Set(team.roster)].map(id => index.get(id)).filter(Boolean).sort((a, b) => a.id.localeCompare(b.id));
  // A bounded knapsack finds the best legal set of eleven. States share
  // selection size, overseas count, and fulfilled wicketkeeping/bowling needs.
  const choices = new Map([['0/0/0/0', { picked: [], foreign: 0, keepers: 0, bowlers: 0, value: 0 }]]);
  for (const player of squad) {
    for (const current of [...choices.values()]) {
      if (current.picked.length === 11 || (player.overseas && current.foreign === XI_OVERSEAS_LIMIT)) continue;
      const next = {
        picked: [...current.picked, player],
        foreign: current.foreign + Number(Boolean(player.overseas)),
        keepers: Math.min(1, current.keepers + Number(canKeep(player))),
        bowlers: Math.min(5, current.bowlers + Number(canBowl(player))),
        value: current.value + lineupValue(player),
      };
      const key = [next.picked.length, next.foreign, next.keepers, next.bowlers].join('/');
      if (next.value > (choices.get(key)?.value ?? -Infinity)) choices.set(key, next);
    }
  }
  const legal = [...choices.values()].filter(choice =>
    choice.picked.length === 11 && choice.keepers === 1 && choice.bowlers === 5,
  );
  const best = legal.sort((a, b) => b.value - a.value)[0];
  if (!best) return null;
  const xi = orderBatting(best.picked).map(player => player.id);
  let impact = null;
  let improvement = 0.06;
  for (const incoming of squad.filter(player => canBowl(player) && !xi.includes(player.id))) {
    if (incoming.overseas && best.foreign === XI_OVERSEAS_LIMIT) continue;
    for (const outgoing of best.picked) {
      if (canKeep(outgoing) && !best.picked.some(player => player !== outgoing && canKeep(player))) continue;
      const gain = canBowl(outgoing)
        ? bowlingScore(incoming) - bowlingScore(outgoing)
        : bowlingScore(incoming) - Math.min(...best.picked.filter(canBowl).map(player => bowlingScore(player)));
      if (gain > improvement) {
        improvement = gain;
        impact = { in: incoming.id, out: outgoing.id };
      }
    }
  }
  return { xi, impact };
}

function buildIndex(players) {
  return new Map(players.map((player, index) => [player.id, { ...player, index, ratings: playerRatings(player) }]));
}

export function suggestLineup({ team, players }) {
  return suggest(team, buildIndex(players));
}

function orderBatting(players) {
  return [...players].sort((a, b) => {
    const battingOrderScore = player => battingScore(player, 'middle') + (player.role === 'Bowler' ? -0.45 : 0);
    return battingOrderScore(b) - battingOrderScore(a) || a.id.localeCompare(b.id);
  });
}

function phaseOf(over) {
  return over < 6 ? 0 : over < 15 ? 1 : 2;
}

function bowlingPlan(players) {
  const ranked = PHASE.map(phase => players.filter(canBowl).sort((a, b) => compareBowling(a, b, phase)));
  const oversUsed = new Map(ranked[0].map(player => [player.id, 0]));
  const plan = [];
  for (let over = 0; over < 20; over++) {
    const remaining = 19 - over;
    const bowler = ranked[phaseOf(over)].find(candidate => {
      if (candidate === plan.at(-1) || oversUsed.get(candidate.id) === 4) return false;
      // Leave enough overs across distinct bowlers to complete the innings
      // while giving the candidate a break after this over.
      const capacity = ranked[0].reduce((total, player) => {
        const limit = player === candidate ? Math.floor(remaining / 2) : Math.ceil(remaining / 2);
        return total + Math.min(limit, 4 - oversUsed.get(player.id) - Number(player === candidate));
      }, 0);
      return capacity >= remaining;
    });
    if (!bowler) throw new Error('Selected bowlers cannot cover 20 overs.');
    plan.push(bowler);
    oversUsed.set(bowler.id, oversUsed.get(bowler.id) + 1);
  }
  return plan;
}

function prepareTeam(team, teamIndex, lineup, playerIndex) {
  const { xi, changed } = resolveLineup(team, playerIndex, lineup);
  const startingBowling = canField(xi) ? bowlingPlan(xi) : null;
  const changedBowling = changed && canField(changed) ? bowlingPlan(changed) : null;
  const incoming = changed?.find(player => !xi.includes(player));
  const outgoing = changed && xi.find(player => !changed.includes(player));
  // Substitute at the innings break when the starting XI can perform
  // the first discipline. If it cannot field, use the reserve before play.
  const betterBatter = incoming && battingScore(incoming) >= battingScore(outgoing);
  return {
    id: team.id,
    index: teamIndex,
    lineup,
    batFirst: {
      batting: xi,
      bowling: changedBowling ?? startingBowling,
    },
    fieldFirst: {
      batting: betterBatter || !startingBowling ? changed : xi,
      bowling: startingBowling ?? changedBowling,
    },
  };
}

function seededRandom(seed) {
  let state = 2166136261;
  for (const char of String(seed)) state = Math.imul(state ^ char.codePointAt(0), 16777619);
  if (state === 0) state = 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

const SCORING_VALUES = [0, 1, 2, 3, 4, 6];
const VENUES = [-0.15, 0, 0.15];

function buildDeliveryModel(playerCount) {
  const cache = new Map();
  return (batter, bowler, phase, venue) => {
    const key = ((batter.index * playerCount + bowler.index) * 3 + phase) * VENUES.length + venue;
    const cached = cache.get(key);
    if (cached) return cached;
    const bat = batter.ratings[PHASE[phase]];
    const bowl = bowler.ratings[PHASE[phase]];
    const scoringPrior = SCORING_PRIORS[phase];
    const wicket = clamp(bat.dismissalRate * bowl.wicketRate / 0.052, 0.011, 0.25);
    const extra = 0.037;
    const expected = clamp(bat.scoreRate + (bowl.runsAllowed - 1.39) * 0.62 + VENUES[venue], 0.55, 2.55);
    const priorMean = SCORING_VALUES.reduce((sum, runs, index) => sum + runs * scoringPrior[index], 0);
    const tilt = (expected / (1 - wicket) - priorMean) * 0.28;
    const tilted = SCORING_VALUES.map((runs, index) => scoringPrior[index] * Math.exp(runs * tilt));
    const total = tilted.reduce((sum, weight) => sum + weight, 0);
    const scoringMass = 1 - extra - wicket;
    let cumulative = extra + wicket;
    const thresholds = tilted.map(weight => (cumulative += weight / total * scoringMass));
    const delivery = [extra, extra + wicket, ...thresholds];
    cache.set(key, delivery);
    return delivery;
  };
}

function innings(batting, bowling, target, venue, random, delivery, superOver = false) {
  let runs = 0;
  let balls = 0;
  let wickets = 0;
  let powerplayWickets = 0;
  let deathRuns = 0;
  let striker = 0;
  let partner = 1;
  const maxBalls = superOver ? 6 : LIMIT;
  const maxWickets = superOver ? 2 : 10;
  while (balls < maxBalls && wickets < maxWickets && runs < target) {
    const over = Math.floor(balls / 6);
    const phase = superOver ? 2 : phaseOf(over);
    const cdf = delivery(batting[striker], bowling[over], phase, venue);
    const roll = random();
    if (roll < cdf[0]) {
      runs++;
      if (phase === 2) deathRuns++;
      continue;
    }
    if (roll < cdf[1]) {
      wickets++;
      if (phase === 0) powerplayWickets++;
      striker = wickets + 1;
    } else {
      let index = 2;
      while (index < 7 && roll >= cdf[index]) index++;
      const scored = SCORING_VALUES[index - 2];
      runs += scored;
      if (phase === 2) deathRuns += scored;
      if (scored % 2) [striker, partner] = [partner, striker];
    }
    balls++;
    if (balls % 6 === 0) [striker, partner] = [partner, striker];
  }
  return {
    runs,
    balls: wickets === maxWickets ? maxBalls : balls,
    powerplayWickets,
    deathRuns,
    deathBalls: Math.max(0, balls - 90),
  };
}

function strongestBatterAtDeath(a, b) {
  return battingScore(b, 'death') - battingScore(a, 'death');
}

function play(first, second, random, delivery) {
  const venue = Math.floor(random() * VENUES.length);
  const a = first.batFirst;
  const b = second.fieldFirst;
  const scoreA = innings(a.batting, b.bowling, Infinity, venue, random, delivery);
  const scoreB = innings(b.batting, a.bowling, scoreA.runs + 1, venue, random, delivery);
  let superWinner;
  if (scoreA.runs === scoreB.runs) {
    const superBatA = [...a.batting].sort(strongestBatterAtDeath).slice(0, 3);
    const superBatB = [...b.batting].sort(strongestBatterAtDeath).slice(0, 3);
    const superBowlA = [[...new Set(a.bowling)].sort((x, y) => compareBowling(x, y, 'death'))[0]];
    const superBowlB = [[...new Set(b.bowling)].sort((x, y) => compareBowling(x, y, 'death'))[0]];
    for (let attempt = 0; attempt < 8 && !superWinner; attempt++) {
      const resultA = innings(superBatA, superBowlB, Infinity, venue, random, delivery, true);
      const resultB = innings(superBatB, superBowlA, resultA.runs + 1, venue, random, delivery, true);
      if (resultA.runs !== resultB.runs) superWinner = resultA.runs > resultB.runs ? first : second;
    }
    superWinner ??= random() < 0.5 ? first : second;
  }
  const winner = superWinner ?? (scoreA.runs > scoreB.runs ? first : second);
  return { winner, scores: [scoreA, scoreB] };
}

function tally(score, opposition, points, record) {
  record.points += points;
  record.runsFor += score.runs;
  record.ballsFor += score.balls;
  record.runsAgainst += opposition.runs;
  record.ballsAgainst += opposition.balls;
  record.powerplayWickets += opposition.powerplayWickets;
  record.deathRuns += score.deathRuns;
  record.deathBalls += score.deathBalls;
  record.matches++;
}

function netRunRate(record) {
  return 6 * (record.runsFor / (record.ballsFor || 1) - record.runsAgainst / (record.ballsAgainst || 1));
}

function freshRecords(count) {
  return Array.from({ length: count }, () => ({
    points: 0, runsFor: 0, ballsFor: 0, runsAgainst: 0, ballsAgainst: 0,
    powerplayWickets: 0, deathRuns: 0, deathBalls: 0, matches: 0,
  }));
}

function schedule(teams) {
  if (teams.length === 2) {
    return Array.from({ length: 5 }, (_, index) => [teams[index % 2], teams[(index + 1) % 2]]);
  }
  const games = [];
  for (let i = 0; i < teams.length; i++) {
    for (let j = i + 1; j < teams.length; j++) games.push([teams[i], teams[j]], [teams[j], teams[i]]);
  }
  return games;
}

function playoffs(leagueOrder, random, delivery) {
  const pairing = (a, b) => random() < 0.5 ? play(a, b, random, delivery) : play(b, a, random, delivery);
  if (leagueOrder.length === 2) return leagueOrder[0];
  if (leagueOrder.length === 3) return pairing(leagueOrder[0], leagueOrder[1]).winner;
  const [first, second, third, fourth] = leagueOrder;
  const qualifier = pairing(first, second).winner;
  const eliminated = pairing(third, fourth).winner;
  const qualifierLoser = qualifier === first ? second : first;
  const qualifierTwo = pairing(qualifierLoser, eliminated).winner;
  return pairing(qualifier, qualifierTwo).winner;
}

function titleInterval(titles, trials) {
  const p = titles / trials;
  const z = 1.96;
  const denominator = 1 + z * z / trials;
  const center = (p + z * z / (2 * trials)) / denominator;
  const margin = z * Math.sqrt(p * (1 - p) / trials + z * z / (4 * trials * trials)) / denominator;
  return [Math.max(0, center - margin), Math.min(1, center + margin)];
}

export function matchProbability({ teams, players, seed, iterations = 400 }) {
  const playerIndex = buildIndex(players);
  const [first, second] = teams.map((team, i) => prepareTeam(team, i, suggest(team, playerIndex), playerIndex));
  const random = seededRandom(seed);
  const delivery = buildDeliveryModel(players.length);
  let wins = 0;
  for (let i = 0; i < iterations; i++) {
    const result = i % 2 === 0
      ? play(first, second, random, delivery)
      : play(second, first, random, delivery);
    wins += Number(result.winner === first);
  }
  return wins / iterations;
}

export function simulate({ teams, players, seed, iterations = 2000, lineups = {} }) {
  if (!(typeof seed === 'string' && seed.length) && !Number.isSafeInteger(seed)) {
    throw new Error('A simulation seed is required.');
  }
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10000) {
    throw new Error('Choose between 1 and 10,000 simulations.');
  }
  const playerIndex = buildIndex(players);
  const excluded = [];
  const entrants = [];
  for (const team of [...teams].sort((a, b) => a.id.localeCompare(b.id))) {
    const lineup = lineups[team.id] ?? suggest(team, playerIndex);
    if (!lineup) {
      excluded.push({ teamId: team.id, reason: 'The squad cannot field an eligible XI.' });
      continue;
    }
    entrants.push(prepareTeam(team, entrants.length, lineup, playerIndex));
  }

  const result = {
    seed, iterations: entrants.length >= 2 ? iterations : 0, modelVersion: MODEL_VERSION,
    winnerIds: [], standings: [], excluded,
    lineups: Object.fromEntries(entrants.map(team => [team.id, team.lineup])),
  };
  if (entrants.length < 2) return result;

  const games = schedule(entrants);
  const random = seededRandom(seed);
  const delivery = buildDeliveryModel(players.length);
  const totals = entrants.map(() => ({ titles: 0, points: 0, netRate: 0, powerplayWickets: 0, deathRuns: 0, deathBalls: 0, matches: 0 }));
  for (let season = 0; season < iterations; season++) {
    const records = freshRecords(entrants.length);
    for (const [a, b] of games) {
      const [first, second] = season % 2 ? [b, a] : [a, b];
      const { winner, scores: [scoreFirst, scoreSecond] } = play(first, second, random, delivery);
      tally(scoreFirst, scoreSecond, winner === first ? 2 : 0, records[first.index]);
      tally(scoreSecond, scoreFirst, winner === second ? 2 : 0, records[second.index]);
    }
    const netRates = records.map(netRunRate);
    const randomRank = entrants.map(random);
    const ordered = [...entrants].sort((a, b) =>
      records[b.index].points - records[a.index].points
      || netRates[b.index] - netRates[a.index]
      || randomRank[a.index] - randomRank[b.index],
    );
    const winner = playoffs(ordered, random, delivery);
    totals[winner.index].titles++;
    for (const entrant of entrants) {
      const record = records[entrant.index];
      const total = totals[entrant.index];
      total.points += record.points;
      total.netRate += netRates[entrant.index];
      total.powerplayWickets += record.powerplayWickets;
      total.deathRuns += record.deathRuns;
      total.deathBalls += record.deathBalls;
      total.matches += record.matches;
    }
  }

  result.standings = entrants.map(({ index, id }) => {
    const total = totals[index];
    const used = new Set([...result.lineups[id].xi, result.lineups[id].impact?.in].filter(Boolean));
    const limited = [...used].filter(playerId => playerIndex.get(playerId).ratings.limitedEvidence).length;
    return {
      teamId: id,
      titles: total.titles,
      titleProbability: total.titles / iterations,
      titleInterval: titleInterval(total.titles, iterations),
      meanPoints: total.points / iterations,
      meanNetRunRate: total.netRate / iterations,
      highlights: [
        `${(total.powerplayWickets / total.matches).toFixed(2)} powerplay wickets per league match`,
        `${(6 * total.deathRuns / Math.max(1, total.deathBalls)).toFixed(2)} runs per over in the final five overs`,
        `${limited} selected player${limited === 1 ? '' : 's'} with limited T20 data`,
      ],
    };
  }).sort((a, b) => b.titles - a.titles || b.meanPoints - a.meanPoints || a.teamId.localeCompare(b.teamId));

  const leader = result.standings[0];
  result.winnerIds = result.standings
    .filter(row => row.titles === leader.titles && row.meanPoints === leader.meanPoints)
    .map(row => row.teamId);
  return result;
}
