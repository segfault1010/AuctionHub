import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { playerRatings } from '../server/simulation-ratings.mjs';
import { simulate, suggestLineup, validateLineup } from '../server/simulation.mjs';

const roles = ['Wicketkeeper', ...Array(5).fill('Batter'), ...Array(5).fill('Bowler'), 'All-rounder'];

function tournament(teamCount = 2) {
  const teams = [];
  const players = [];
  for (let teamIndex = 0; teamIndex < teamCount; teamIndex++) {
    const id = `team-${teamIndex}`;
    const squad = roles.map((role, i) => ({
      id: `${id}/${i}`, role, overseas: [1, 2, 7, 8, 11].includes(i),
    }));
    players.push(...squad);
    teams.push({ id, name: id, roster: squad.map(player => player.id) });
  }
  return { teams, players, iterations: 24, seed: 'room/replay' };
}

test('the simulation is deterministic and every tournament awards one title', () => {
  for (const size of [2, 3, 4, 10]) {
    const inputs = tournament(size);
    const result = simulate(inputs);
    assert.deepEqual(result, simulate(inputs));
    assert.equal(result.standings.length, size);
    assert.equal(result.standings.reduce((sum, team) => sum + team.titles, 0), inputs.iterations);
    assert.ok(result.winnerIds.length >= 1);
    for (const row of result.standings) {
      assert.ok(row.titleInterval[0] - 1e-12 <= row.titleProbability);
      assert.ok(row.titleInterval[1] + 1e-12 >= row.titleProbability);
      assert.ok(Number.isFinite(row.meanNetRunRate));
    }
  }
});

test('current T20 evidence changes ratings while sparse and non-T20 data are downweighted', () => {
  const batter = { role: 'Batter' };
  const baseline = playerRatings(batter);
  const sample = { format: 'Domestic T20', competition: 'SMAT', balls: 180, runs: 360, dismissals: 6 };
  const current = playerRatings({ ...batter, form: sample });
  const scarce = playerRatings({ ...batter, form: { ...sample, balls: 5, runs: 10, dismissals: 0 } });
  assert.ok(current.middle.scoreRate > scarce.middle.scoreRate);
  assert.ok(scarce.middle.scoreRate > baseline.middle.scoreRate);
  assert.deepEqual(playerRatings({ ...batter, form: { ...sample, format: 'List A' } }), baseline);
  assert.equal(current.limitedEvidence, false);
  assert.equal(scarce.limitedEvidence, true);

  const bowler = { role: 'Bowler' };
  const strongBowler = playerRatings({
    ...bowler, form: { format: 'IPL', bowlingBalls: 180, runsConceded: 160, wickets: 18 },
  });
  const typicalBowler = playerRatings(bowler);
  assert.ok(strongBowler.middle.wicketRate > typicalBowler.middle.wicketRate);
  assert.ok(strongBowler.middle.runsAllowed < typicalBowler.middle.runsAllowed);
});

test('a legal lineup respects ownership, batting order, bowlers and the overseas Impact cap', () => {
  const { teams: [team], players } = tournament();
  const lineup = suggestLineup({ team, players });
  assert.equal(lineup.xi.length, 11);
  validateLineup({ team, players, lineup });
  assert.throws(() => validateLineup({ team, players, lineup: { xi: team.roster.slice(1) } }), /5 overseas players. The limit is 4/);
  assert.throws(() => validateLineup({
    team, players, lineup: { xi: team.roster.slice(0, 11), impact: { in: team.roster[11], out: team.roster[1] } },
  }), /Impact Player must be Indian/);
  const duplicate = { xi: [...lineup.xi] };
  duplicate.xi[0] = duplicate.xi[1];
  assert.throws(() => validateLineup({ team, players, lineup: duplicate }), /distinct/);
});

test('a team can add its fifth bowler with a domestic Impact Player', () => {
  const inputs = tournament();
  const [team] = inputs.teams;
  const [keeper, ...ids] = team.roster;
  inputs.players = inputs.players.map(player => player.id === ids[10] ? { ...player, overseas: false } : player);
  // The starting XI can bat, but only the substituted XI can bowl 20 overs.
  inputs.players = inputs.players.map(player => player.id === ids[5] ? { ...player, role: 'Batter' } : player);
  const lineup = { xi: [keeper, ...ids.slice(0, 10)], impact: { in: ids[10], out: ids[0] } };
  validateLineup({ team, players: inputs.players, lineup });
  const result = simulate({ ...inputs, lineups: { [team.id]: lineup } });
  assert.equal(result.standings.length, 2);
  assert.deepEqual(result.lineups[team.id], lineup);
});

test('the simulator reports an ineligible squad and requires two legal teams', () => {
  const inputs = tournament();
  inputs.teams[0].roster = inputs.teams[0].roster.slice(0, 3);
  const result = simulate(inputs);
  assert.equal(result.iterations, 0);
  assert.deepEqual(result.winnerIds, []);
  assert.equal(result.excluded[0].teamId, inputs.teams[0].id);
});

test('the worker returns the same result as the direct API', async () => {
  const inputs = tournament();
  const worker = new Worker(new URL('../server/simulation-worker.mjs', import.meta.url), { workerData: inputs });
  const output = await new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  assert.deepEqual(output.result, simulate(inputs));
});
