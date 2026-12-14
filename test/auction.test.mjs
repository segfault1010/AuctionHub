import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyCommand, askingPrice, createRoom, openBidRestrictions, rtmStatus, tick, upcomingAuctionSets } from '../server/auction.mjs'

const crore = 10_000_000
const lakh = 100_000

const player = (id, options = {}) => ({
  id,
  name: id,
  country: 'India',
  overseas: false,
  role: 'Bowler',
  capped: true,
  reserve: crore,
  formerTeam: null,
  set: 'FA1',
  setNumber: 1,
  mini: true,
  ...options,
})

function fixture({ mode = 'mega', timed = false, extra = [] } = {}) {
  const prior = Array.from({ length: 6 }, (_, index) =>
    player('pbks-' + index, { formerTeam: 'PBKS', capped: index < 5 }))
  const roster = Array.from({ length: 18 }, (_, index) =>
    player('roster-' + index, { formerTeam: 'SRH', overseas: index < 8, mini: false }))
  const catalog = {
    players: [
      player('arshdeep', { formerTeam: 'PBKS', reserve: 2 * crore, iplMatches: 100 }),
      ...prior, ...roster, ...extra,
    ],
    teams: [
      { id: 'PBKS', name: 'Punjab Kings', color: '#e00', purse: 40 * crore, roster: prior.map(row => row.id) },
      { id: 'SRH', name: 'Sunrisers Hyderabad', color: '#f60', purse: 35 * crore, roster: roster.map(row => row.id) },
    ],
  }
  const room = createRoom({
    code: 'AUCT01', mode, teamIds: ['PBKS', 'SRH'], hostId: 'host', settings: { timed }, catalog,
  }, 0)
  const act = (actor, type, fields = {}, now = 0) => applyCommand(room, actor, { type, ...fields }, now)
  const lot = (actor, type, fields = {}, now = 0) =>
    act(actor, type, { lotId: room.lot.id, revision: room.lot.revision, ...fields }, now)
  act('punjab', 'claim', { teamId: 'PBKS' })
  act('hyderabad', 'claim', { teamId: 'SRH' })
  return { room, act, lot }
}

function arshdeepFinalRaise(fixtureResult) {
  const { room, act, lot } = fixtureResult
  act('host', 'start')
  assert.equal(room.lot.playerId, 'arshdeep')
  lot('hyderabad', 'bid', { amount: 2 * crore })
  lot('host', 'close')
  lot('punjab', 'rtmOffer', { accept: true })
  lot('hyderabad', 'rtmRaise', { amount: 18 * crore })
}

test('Arshdeep RTM transfers the player to PBKS at the final raise and consumes one card', () => {
  const game = fixture()
  arshdeepFinalRaise(game)
  const { room, lot } = game
  lot('punjab', 'rtmMatch', { accept: true })
  assert.equal(room.teams[0].purse, 102 * crore)
  assert.equal(room.teams[0].rtmLeft, 5)
  assert.deepEqual(room.teams[0].roster, ['arshdeep'])
  assert.equal(room.teams[1].purse, 120 * crore)
  assert.equal(room.results.length, 1)
  assert.deepEqual(room.results[0].bids.slice(-3).map(bid => [bid.teamId, bid.kind, bid.amount]), [
    ['PBKS', 'rtmOffer', 2 * crore], ['SRH', 'rtmRaise', 18 * crore], ['PBKS', 'rtmMatch', 18 * crore],
  ])
  assert.throws(() => lot('punjab', 'rtmMatch', { accept: true }), /no longer open/)
})

test('RTM pass awards the initial leader at their raised price without consuming the card', () => {
  const game = fixture()
  arshdeepFinalRaise(game)
  const { room, lot } = game
  lot('punjab', 'rtmMatch', { accept: false })
  assert.equal(room.teams[0].purse, 120 * crore)
  assert.equal(room.teams[0].rtmLeft, 6)
  assert.equal(room.teams[1].purse, 102 * crore)
  assert.equal(room.results[0].teamId, 'SRH')
  assert.equal(room.results[0].rtm, false)
})

test('a final raise beyond the former franchise purse settles to the bidder without spending an RTM card', () => {
  const { room, act, lot } = fixture()
  act('punjab', 'retain', { playerIds: ['pbks-0', 'pbks-1', 'pbks-2', 'pbks-3'] })
  act('host', 'start')
  lot('hyderabad', 'bid', { amount: 2 * crore })
  assert.deepEqual(rtmStatus(room), { reason: null })
  lot('host', 'close')
  lot('punjab', 'rtmOffer', { accept: true })
  lot('hyderabad', 'rtmRaise', { amount: 60 * crore })
  assert.equal(room.lot.stage, 'sold')
  assert.equal(room.teams[0].purse, 59 * crore)
  assert.equal(room.teams[0].rtmLeft, 2)
  assert.equal(room.teams[1].purse, 60 * crore)
  assert.equal(room.results[0].teamId, 'SRH')
  assert.equal(room.results[0].rtm, false)
  assert.equal(room.results[0].bids.at(-1).kind, 'rtmUnavailable')
})

test('retention deductions apply the capped slabs and fix eligibility for the last card', () => {
  const { room, act, lot } = fixture()
  assert.throws(() => act('punjab', 'retain', { playerIds: ['arshdeep'] }), /previous squad/)
  act('punjab', 'retain', { playerIds: ['pbks-0', 'pbks-1', 'pbks-2', 'pbks-3', 'pbks-4'] })
  assert.equal(room.teams[0].purse, 45 * crore)
  assert.equal(room.teams[0].rtmLeft, 1)
  act('host', 'start')
  lot('hyderabad', 'bid', { amount: 2 * crore })
  lot('host', 'close')
  assert.equal(room.lot.stage, 'sold')
  assert.equal(room.results[0].teamId, 'SRH')
})

test('simultaneous paddles reject the stale amount and pauses preserve the server deadline', () => {
  const { room, act, lot } = fixture({ timed: true })
  act('host', 'start', {}, 0)
  assert.equal(room.deadline, 15_000)
  lot('punjab', 'bid', { amount: 2 * crore }, 2_000)
  assert.equal(room.deadline, 15_750)
  assert.throws(() => act('hyderabad', 'bid', { lotId: '1', revision: 0, amount: 2 * crore }, 2_000),
    /moved on/)
  act('host', 'pause', {}, 4_000)
  assert.equal(room.pausedRemainingMs, 11_750)
  assert.equal(tick(room, 24_000), false)
  act('host', 'extend', { seconds: 1 }, 25_000)
  act('host', 'resume', {}, 30_000)
  assert.equal(room.deadline, 42_750)
  assert.throws(() => lot('hyderabad', 'bid', { amount: room.lot.nextBid }, 42_750), /timer has expired/)
  assert.equal(tick(room, 42_750), true)
  assert.equal(room.lot.id, '2')
  assert.equal(room.lot.stage, 'open')
  assert.equal(room.results.length, 1)
  assert.equal(room.results[0].teamId, 'PBKS')
})

test('unsold recalls use nominations and allocate each player at most once', () => {
  const { room, act, lot } = fixture()
  act('host', 'start')
  lot('host', 'close')
  assert.deepEqual(room.unsold, ['arshdeep'])
  act('host', 'accelerate')
  act('punjab', 'nominate', { playerIds: ['arshdeep'] })
  act('hyderabad', 'nominate', { playerIds: ['arshdeep'] })
  act('host', 'beginAccelerated')
  assert.equal(room.lot.set, 'Accelerated')
  assert.equal(room.lot.id, '2')
  lot('punjab', 'bid', { amount: 2 * crore })
  lot('host', 'close')
  assert.deepEqual(room.unsold, [])
  assert.equal(room.pool.includes('arshdeep'), false)
  assert.deepEqual(room.results.map(result => result.teamId), [null, 'PBKS'])
  act('host', 'finish')
  assert.equal(room.phase, 'finished')
})

test('mini starts with published squads, skips RTM, and rejects an overseas bid at the limit', () => {
  const extra = [player('overseas', { overseas: true, country: 'Australia', setNumber: 0 })]
  const { room, act, lot } = fixture({ mode: 'mini', extra })
  assert.equal(room.teams[1].roster.length, 18)
  assert.equal(room.teams[1].purse, 35 * crore)
  act('host', 'start')
  assert.equal(room.lot.playerId, 'overseas')
  const overseasBlock = 'Sunrisers Hyderabad has filled all 8 overseas squad slots.'
  assert.equal(openBidRestrictions(room).SRH.bid, overseasBlock)
  assert.throws(() => lot('hyderabad', 'bid', { amount: crore }), { message: overseasBlock })
  lot('punjab', 'bid', { amount: crore })
  lot('host', 'close')
  act('host', 'draw')
  assert.equal(room.lot.playerId, 'arshdeep')
  lot('hyderabad', 'bid', { amount: 2 * crore })
  lot('host', 'close')
  assert.equal(room.lot.stage, 'sold')
})

test('blocked bids distinguish a short purse, the minimum squad reserve, and a full squad', () => {
  const extras = Array.from({ length: 25 }, (_, index) => player('extra-' + index))
  const { room, act, lot } = fixture({ mode: 'mini', extra: extras })
  const team = room.teams[0]
  act('host', 'start')
  const amount = room.lot.nextBid
  team.purse = 150 * lakh
  assert.throws(() => lot('punjab', 'bid', { amount }), /has ₹1,50,00,000 left. This bid costs ₹2,00,00,000/)
  team.purse = 5 * crore
  assert.throws(() => lot('punjab', 'bid', { amount }), /must keep ₹3,30,00,000 for 11 more players.*This bid leaves ₹3,00,00,000/)
  team.purse = 40 * crore
  team.roster = extras.map(entry => entry.id)
  assert.throws(() => lot('punjab', 'bid', { amount }), /filled all 25 squad spots/)
  assert.equal(room.lot.price, 0)
})

test('an open lobby starts with the claimed franchises and preserves inactive mini contracts', () => {
  const catalog = {
    teams: ['FIRST', 'INACTIVE', 'LAST'].map(id => ({ id, name: id, roster: id === 'INACTIVE' ? ['under-contract'] : [], purse: 20 * crore })),
    players: [player('under-contract'), player('available')],
  }
  const room = createRoom({ code: 'CLAIMS', mode: 'mini', hostId: 'host', catalog }, 0)
  const apply = (actor, type, fields) => applyCommand(room, actor, { type, ...fields }, 0)
  assert.deepEqual(room.teams.map(team => team.id), ['FIRST', 'INACTIVE', 'LAST'])
  apply('manager-one', 'claim', { teamId: 'FIRST' })
  assert.throws(() => apply('host', 'start'), /At least two franchises/)
  assert.throws(() => apply('manager-two', 'claim', { teamId: 'FIRST' }), /already claimed/)
  apply('manager-two', 'claim', { teamId: 'LAST' })
  apply('host', 'start')
  assert.deepEqual(room.teams.map(team => team.id), ['FIRST', 'LAST'])
  assert.equal(room.lot.playerId, 'available')
  assert.ok(!room.pool.includes('under-contract'))
  assert.throws(() => apply('spectator', 'claim', { teamId: 'INACTIVE' }), /selection is closed/)
})

test('the host changes the upcoming set order without touching the active lot or recalling skipped players early', () => {
  const extra = [
    player('batter', { set: 'BA1', setNumber: 0 }),
    player('all-rounder', { set: 'AL1', setNumber: 2 }),
    player('keeper-one', { set: 'WK1', setNumber: 3, lot: 1 }),
    player('keeper-two', { set: 'WK1', setNumber: 3, lot: 2 }),
    player('spinner', { set: 'SP1', setNumber: 4 }),
  ]
  const { room, act, lot } = fixture({ mode: 'mini', timed: true, extra })
  const plan = () => upcomingAuctionSets(room).filter(set => !set.skipped).map(set => set.name)
  assert.deepEqual(plan(), ['BA1', 'FA1', 'AL1', 'WK1', 'SP1'])
  assert.throws(() => act('punjab', 'editSetPlan', { set: 'WK1', action: 'next' }), /Only the host/)
  act('host', 'editSetPlan', { set: 'WK1', action: 'position', position: 1 })
  act('host', 'editSetPlan', { set: 'BA1', action: 'skip' })
  act('host', 'editSetPlan', { action: 'reset' })
  assert.deepEqual(plan(), ['BA1', 'FA1', 'AL1', 'WK1', 'SP1'])
  act('host', 'editSetPlan', { set: 'BA1', action: 'skip' })
  act('host', 'editSetPlan', { set: 'WK1', action: 'next' })
  act('host', 'start')
  assert.equal(room.lot.playerId, 'keeper-one')
  assert.deepEqual(upcomingAuctionSets(room).find(set => set.name === 'WK1').playerIds, ['keeper-two'])
  lot('hyderabad', 'bid', { amount: crore }, 1000)
  const inProgress = structuredClone(room.lot)
  act('host', 'editSetPlan', { set: 'WK1', action: 'skip' }, 1500)
  act('host', 'editSetPlan', { set: 'SP1', action: 'up' }, 1500)
  act('host', 'editSetPlan', { set: 'FA1', action: 'down' }, 1500)
  assert.deepEqual(plan(), ['SP1', 'FA1', 'AL1'])
  assert.deepEqual(room.lot, inProgress)
  assert.equal(room.deadline, inProgress.deadline)
  assert.throws(() => act('host', 'editSetPlan', { set: 'SP1', action: 'call' }, 1500), /Finish the current lot/)
  assert.throws(() => act('host', 'editSetPlan', { set: 'BA1', action: 'next' }, 1500), /Restore/)
  assert.throws(() => act('host', 'editSetPlan', { set: 'FA1', action: 'invalid' }, 1500), /valid position/)
  lot('host', 'close', {}, 2000)
  assert.equal(room.lot.playerId, 'spinner')
  act('host', 'pause', {}, 7200)
  act('host', 'editSetPlan', { set: 'BA1', action: 'restore' }, 7200)
  act('host', 'resume', {}, 7300)
  assert.equal(tick(room, room.deadline), true)
  assert.equal(room.lot.playerId, 'batter')
  act('host', 'settings', { settings: { timed: false } }, 17_200)
  lot('host', 'close', {}, 17_300)
  act('host', 'accelerate', {}, 17_400)
  assert.ok(room.nominationPool.includes('keeper-two'))
  assert.ok(!room.nominationPool.includes('keeper-one'))
  assert.throws(() => act('host', 'editSetPlan', { set: 'WK1', action: 'restore' }, 12400), /still to be called/)
})

test('open bidding enforces exact card prices at every bracket, including restored lots', () => {
  const extra = [player('step-test', { setNumber: 0, reserve: 95 * lakh })]
  const { room, act, lot } = fixture({ mode: 'mini', extra })
  act('host', 'start')
  const bids = [95, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200,
    225, 250, 275, 300, 325, 350, 375, 400, 425, 450, 475, 500, 525, 550]
  for (const [index, amount] of bids.entries()) {
    const team = index % 2 ? 'hyderabad' : 'punjab'
    assert.equal(room.lot.nextBid, amount * lakh)
    if (amount === 225) assert.throws(() => lot(team, 'bid', { amount: 220 * lakh }), /asking price/)
    assert.throws(() => lot(team, 'bid', { amount: amount * lakh + 1 }), /asking price/)
    lot(team, 'bid', { amount: amount * lakh })
  }
  room.lot.nextBid = 570 * lakh
  assert.equal(askingPrice(room.lot), 575 * lakh)
  assert.throws(() => lot('punjab', 'bid', { amount: 570 * lakh }), /asking price/)
  lot('punjab', 'bid', { amount: 575 * lakh })
})

test('timed lots advance immediately after sales and unsold results despite legacy timer settings', () => {
  const { room, act, lot } = fixture({ timed: true, mode: 'mini', extra: [player('second'), player('third')] })
  room.settings.nextSeconds = 5
  act('host', 'start')
  lot('punjab', 'bid', { amount: room.lot.nextBid }, 14_000)
  assert.equal(room.deadline, 22_000)
  assert.equal(tick(room, 22_000), true)
  assert.equal(room.results[0].teamId, 'PBKS')
  assert.equal(room.lot.id, '2')
  assert.equal(room.lot.stage, 'open')
  assert.equal(room.deadline, 37_000)
  lot('host', 'close', {}, 26_000)
  assert.equal(room.results[1].teamId, null)
  assert.ok(room.unsold.includes(room.results[1].playerId))
  assert.equal(room.lot.id, '3')
  assert.equal(room.lot.stage, 'open')
  assert.equal(room.deadline, 41_000)
})

test('only the host can finish mid-lot, including while paused, without committing provisional bids', () => {
  const { room, act, lot } = fixture({ timed: true })
  act('host', 'start')
  lot('hyderabad', 'bid', { amount: 2 * crore }, 500)
  lot('host', 'close', {}, 1200)
  lot('punjab', 'rtmOffer', { accept: true }, 1400)
  act('host', 'pause', {}, 2000)
  assert.throws(() => act('punjab', 'finish', {}, 2500), /Only the host/)
  act('host', 'finish', {}, 3000)
  assert.equal(room.phase, 'finished')
  assert.equal(room.lot, null)
  assert.equal(room.deadline, null)
  assert.equal(room.pausedRemainingMs, null)
  assert.deepEqual(room.results, [])
  assert.ok(room.teams.every(team => team.purse === 120 * crore && team.rtmLeft === 6))
})

test('the fantasy default alternates capped and uncapped role groups before starting the next round', () => {
  const extra = []
  for (const capped of [true, false]) {
    for (const role of ['Batter', 'All-rounder', 'Wicketkeeper']) {
      for (let index = 0; index < 9; index += 1) {
        extra.push(player(`${capped}-${role}-${index}`, { role, capped, iplMatches: 0 }))
      }
    }
  }
  const { room } = fixture({ extra })
  const names = upcomingAuctionSets(room).map(set => set.name)
  assert.deepEqual(names.slice(0, 2), ['Marquee 1', 'Marquee 2'])
  for (const role of ['batter', 'all-rounder', 'wicketkeeper']) {
    assert.ok(names.indexOf('Capped ' + role + ' 1') < names.indexOf('Uncapped ' + role + ' 1'))
    assert.ok(names.indexOf('Uncapped ' + role + ' 1') < names.indexOf('Capped batter 2'))
  }
  assert.equal(new Set(room.sets.map(entry => entry.playerId)).size, room.sets.length)
})

test('the purse-exhaustion tiebreak charges the sealed premium separately', () => {
  const extra = [player('overseas', { overseas: true, country: 'Australia', setNumber: 0 })]
  const { room, act, lot } = fixture({ mode: 'mini', extra })
  room.teams[1].purse = 2 * crore
  act('host', 'start')
  lot('host', 'close')
  act('host', 'draw')
  lot('hyderabad', 'bid', { amount: 2 * crore })
  assert.equal(room.lot.tieAvailable, true)
  lot('punjab', 'matchTie')
  lot('hyderabad', 'sealedBid', { amount: 20 * lakh })
  assert.equal(room.lot.stage, 'sealed')
  assert.equal(room.lot.bids.some(bid => bid.kind === 'sealedPremium'), false)
  lot('punjab', 'sealedBid', { amount: 25 * lakh })
  assert.equal(room.lot.stage, 'sold')
  assert.equal(room.results[1].teamId, 'PBKS')
  assert.equal(room.results[1].sealedPremium, 25 * lakh)
  assert.deepEqual(room.results[1].bids.filter(bid => bid.kind === 'sealedPremium').map(bid => bid.submitted), [true, true])
  assert.equal(room.teams[0].purse, 38 * crore)
})

test('sealed results distinguish an explicit zero premium from a default', () => {
  const { room, act, lot } = fixture({ mode: 'mini' })
  room.teams[1].purse = 2 * crore
  act('host', 'start')
  lot('hyderabad', 'bid', { amount: 2 * crore })
  lot('punjab', 'matchTie')
  lot('hyderabad', 'sealedBid', { amount: 0 })
  lot('host', 'close')
  const premiums = room.results[0].bids.filter(bid => bid.kind === 'sealedPremium')
  assert.deepEqual(premiums.map(({ amount, submitted }) => [amount, submitted]), [[0, true], [0, false]])
})
