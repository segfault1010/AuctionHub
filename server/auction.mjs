const LAKH = 100_000
const CRORE = 10_000_000
const MIN_SQUAD = 18
const MAX_SQUAD = 25
const OVERSEAS_LIMIT = 8
const MIN_RESERVE = 30 * LAKH
const MEGA_PURSE = 120 * CRORE
const CAPPED_SLABS = [18, 14, 11, 18, 14]
const REGULAR_MEGA_LOTS = 116
const MIN_RESULT_SECONDS = 3
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const roleOrder = ['Batter', 'All-rounder', 'Wicketkeeper', 'Fast bowler', 'Spinner', 'Bowler']
// The five published role groups in each capped and uncapped block of the 2025 mega auction.
const megaSetSizes = [
  [[7, 7, 6, 8, 6], [7, 7, 6, 7, 6]],
  [[7, 9, 7, 8, 7], [8, 8, 7, 7, 7]],
]

export const defaultSettings = Object.freeze({
  timed: true,
  openSeconds: 15,
  bidSeconds: 8,
  rtmSeconds: 15,
  nextSeconds: 5,
})

function requireRule(condition, message) {
  if (!condition) throw new Error(message)
}

function readSettings(previous, patch = {}) {
  requireRule(patch && typeof patch === 'object' && !Array.isArray(patch), 'Invalid timer settings')
  const settings = { ...previous }
  if (Object.hasOwn(patch, 'timed')) {
    requireRule(typeof patch.timed === 'boolean', 'Choose manual or timed mode')
    settings.timed = patch.timed
  }
  for (const field of ['openSeconds', 'bidSeconds', 'rtmSeconds', 'nextSeconds']) {
    if (!Object.hasOwn(patch, field)) continue
    const seconds = patch[field]
    const minimum = field === 'nextSeconds' ? 0 : 1
    requireRule(Number.isInteger(seconds) && seconds >= minimum && seconds <= 180,
      'Timers must be whole seconds within their displayed ranges')
    settings[field] = seconds
  }
  return settings
}

function megaRole(player) {
  if (player.role !== 'Bowler') return player.role
  if (/spin|orthodox|break|slow/i.test(player.bowlingStyle ?? '')) return 'Spinner'
  if (/fast|pace|medium/i.test(player.bowlingStyle ?? '')) return 'Fast bowler'
  return 'Bowler'
}

function marqueeRank(player) {
  const iplMatches = player.iplMatches ?? player.stats?.ipl?.matches ?? 0
  return iplMatches * CRORE + player.reserve
}

function buildSets(players, mode) {
  if (mode === 'mini') {
    return players
      .filter(player => player.mini)
      .sort((a, b) => (a.setNumber ?? 0) - (b.setNumber ?? 0) || (a.lot ?? 0) - (b.lot ?? 0))
      .map(player => ({ playerId: player.id, set: player.set || 'Mini auction' }))
  }

  const available = [...players].sort((a, b) => marqueeRank(b) - marqueeRank(a) || a.name.localeCompare(b.name))
  const marquee = available.filter(player => player.capped).slice(0, 12)
  const marqueeIds = new Set(marquee.map(player => player.id))
  const rounds = []
  for (const capped of [true, false]) {
    for (const [roleIndex, role] of roleOrder.entries()) {
      const group = available.filter(player =>
        !marqueeIds.has(player.id) && Boolean(player.capped) === capped && megaRole(player) === role)
      const label = (capped ? 'Capped ' : 'Uncapped ') + role.toLowerCase()
      let index = 0
      for (let round = 0; index < group.length; round += 1) {
        const size = megaSetSizes[Number(!capped)][round]?.[roleIndex] ?? 8
        const set = label + ' ' + (round + 1)
        const entries = rounds[round] ??= []
        entries.push(...group.slice(index, index + size).map(player => ({ playerId: player.id, set })))
        index += size
      }
    }
  }
  const ordered = rounds.flat()
  const covered = new Set([...marqueeIds, ...ordered.map(entry => entry.playerId)])
  return [
    ...marquee.map((player, index) => ({ playerId: player.id, set: index < 6 ? 'Marquee 1' : 'Marquee 2' })),
    ...ordered,
    ...available.filter(player => !covered.has(player.id)).map(player => ({ playerId: player.id, set: 'Other players' })),
  ]
}

export function createRoom({ code, mode, teamIds, hostId, settings, catalog }, now = Date.now()) {
  requireRule(mode === 'mega' || mode === 'mini', 'Choose an auction format')
  if (teamIds !== undefined) {
    requireRule(Array.isArray(teamIds) && teamIds.length >= 2 && teamIds.length <= 10
      && new Set(teamIds).size === teamIds.length, 'Choose 2–10 different franchises')
  }
  const players = Object.fromEntries(catalog.players.map(player => [player.id, player]))
  const franchises = teamIds?.map(id => catalog.teams.find(team => team.id === id)) ?? catalog.teams
  const teams = franchises.map(franchise => {
    requireRule(franchise, 'An unknown franchise was selected')
    const priorRoster = franchise.roster.filter(playerId => Object.hasOwn(players, playerId))
    return {
      id: franchise.id,
      name: franchise.name,
      color: franchise.color,
      managerId: null,
      purse: mode === 'mini' ? franchise.purse : MEGA_PURSE,
      priorRoster,
      roster: mode === 'mini' ? [...priorRoster] : [],
      retained: mode === 'mini' ? [...priorRoster] : [],
      rtmLeft: mode === 'mega' ? 6 : 0,
      rtmPlayers: [],
    }
  })
  // Players already contracted to inactive franchises remain unavailable in the mini.
  const contracted = new Set(catalog.teams.flatMap(team => team.roster))
  const eligible = catalog.players.filter(player => !player.withdrawn && (mode !== 'mini' || !contracted.has(player.id)))
  const sets = buildSets(eligible, mode)
  return {
    code,
    mode,
    hostId,
    phase: 'lobby',
    settings: readSettings(defaultSettings, settings),
    teams,
    players,
    sets,
    pool: sets.map(entry => entry.playerId),
    queue: [],
    lot: null,
    lotCounter: 0,
    results: [],
    unsold: [],
    nominationPool: [],
    nominations: {},
    accelerated: false,
    paused: false,
    pausedRemainingMs: null,
    deadline: null,
    serverNow: now,
  }
}

function retentionCounts(room, ids) {
  const capped = ids.filter(id => room.players[id].capped).length
  return { capped, uncapped: ids.length - capped }
}

function retentionCost({ capped, uncapped }) {
  const cappedCost = CAPPED_SLABS.slice(0, capped).reduce((sum, amount) => sum + amount, 0)
  return (cappedCost + uncapped * 4) * CRORE
}

function retain(room, team, playerIds) {
  requireRule(room.phase === 'lobby' && room.mode === 'mega', 'Retentions are locked')
  requireRule(Array.isArray(playerIds) && playerIds.length <= 6 && new Set(playerIds).size === playerIds.length,
    'Choose at most six distinct players')
  requireRule(playerIds.every(id => team.priorRoster.includes(id) && !room.players[id].withdrawn),
    'Only available players from your previous squad can be retained')
  requireRule(playerIds.every(id => room.players[id].capped || !room.players[id].overseas),
    'An uncapped overseas player cannot be retained under this preset')
  const counts = retentionCounts(room, playerIds)
  requireRule(counts.capped <= 5 && counts.uncapped <= 2, 'Keep up to five capped and two uncapped Indian players')
  team.purse = MEGA_PURSE - retentionCost(counts)
  team.roster = [...playerIds]
  team.retained = [...playerIds]
  team.rtmLeft = 6 - playerIds.length
}

function signingRestriction(room, team, amount) {
  const player = room.players[room.lot.playerId]
  if (team.roster.includes(player.id)) return `${player.name} already plays for ${team.name}.`
  if (team.roster.length >= MAX_SQUAD) return `${team.name} has filled all ${MAX_SQUAD} squad spots.`
  if (player.overseas && team.roster.filter(id => room.players[id].overseas).length >= OVERSEAS_LIMIT) {
    return `${team.name} has filled all ${OVERSEAS_LIMIT} overseas squad slots.`
  }
  if (!Number.isSafeInteger(amount) || amount < 0) return 'Enter a valid whole-rupee bid.'
  if (amount > team.purse) {
    return `${team.name} has ${inr.format(team.purse)} left. This bid costs ${inr.format(amount)}.`
  }
  const openSlots = Math.max(0, MIN_SQUAD - team.roster.length - 1)
  const reserve = openSlots * MIN_RESERVE
  if (team.purse - amount < reserve) {
    return `${team.name} must keep ${inr.format(reserve)} for ${openSlots} more ${openSlots === 1 ? 'player' : 'players'} after this bid to reach ${MIN_SQUAD}. This bid leaves ${inr.format(team.purse - amount)}.`
  }
  return null
}

function checkCanSign(room, team, amount) {
  const restriction = signingRestriction(room, team, amount)
  requireRule(!restriction, restriction)
}

export function openBidRestrictions(room) {
  const lot = room.lot
  if (room.phase !== 'live' || lot?.stage !== 'open') return {}
  return Object.fromEntries(room.teams.filter(team => team.id !== lot.leaderId).map(team => [team.id, {
    bid: signingRestriction(room, team, askingPrice(lot)),
    match: lot.tieAvailable ? signingRestriction(room, team, lot.price) : null,
  }]))
}

function formerTeamFor(room, playerId) {
  if (room.mode !== 'mega') return null
  const player = room.players[playerId]
  const fromRoster = room.teams.find(team => team.priorRoster.includes(playerId))
  return (fromRoster ?? room.teams.find(team => team.id === player.formerTeam))?.id ?? null
}

function rtmIneligibility(room, team) {
  const lot = room.lot
  if (!team?.managerId) return 'The former franchise is outside this auction.'
  if (team.id === lot.leaderId) return 'The former franchise already leads.'
  if (!team.rtmLeft) return 'The former franchise has used all of its RTM cards.'
  const player = room.players[lot.playerId]
  if (!player.capped && player.overseas) return 'Uncapped overseas players are ineligible for RTM.'
  const counts = retentionCounts(room, [...team.retained, ...team.rtmPlayers, player.id])
  if (counts.capped > 5) return 'The former franchise has used its five capped retention and RTM slots.'
  if (counts.uncapped > 2) return 'The former franchise has used its two uncapped retention and RTM slots.'
  return signingRestriction(room, team, lot.price || lot.nextBid || player.reserve)
}

export function rtmStatus(room) {
  if (room.mode !== 'mega' || room.phase !== 'live' || settled(room)) return null
  const lot = room.lot
  const former = room.teams.find(team => team.id === lot.formerTeamId)
  if (!former && !room.players[lot.playerId].formerTeam) return null
  return { reason: rtmIneligibility(room, former) }
}

function setDeadline(room, deadline) {
  room.deadline = deadline
  if (room.lot) room.lot.deadline = deadline
}

function schedule(room, now, seconds) {
  room.timerSpanMs = room.settings.timed ? seconds * 1_000 : null
  setDeadline(room, room.settings.timed ? now + seconds * 1_000 : null)
}

function settled(room) {
  return !room.lot || room.lot.stage === 'sold' || room.lot.stage === 'unsold'
}

function orderedAvailable(room) {
  const remaining = new Set(room.pool)
  return room.sets.filter(entry => remaining.has(entry.playerId)).map(entry => entry.playerId)
}

function setOrder(room) {
  return room.setOrder ?? [...new Set(room.sets.map(entry => entry.set))]
}

function regularSetGroups(room) {
  const available = new Set(room.pool)
  if (room.phase === 'lobby') {
    for (const team of room.teams) for (const id of team.roster) available.delete(id)
  }
  if (room.lot) available.delete(room.lot.playerId)
  for (const sale of room.results) available.delete(sale.playerId)

  const skipped = new Set(room.skippedSets)
  const groups = new Map(setOrder(room).map(name => [name, { name, playerIds: [], skipped: skipped.has(name) }]))
  for (const { set, playerId } of room.sets) {
    if (available.has(playerId)) groups.get(set).playerIds.push(playerId)
  }
  return [...groups.values()].filter(group => group.playerIds.length)
}

export function upcomingAuctionSets(room) {
  if ((room.phase !== 'lobby' && room.phase !== 'live') || room.accelerated
    || (room.mode === 'mega' && room.lotCounter >= REGULAR_MEGA_LOTS)
    || room.teams.every(team => team.roster.length === MAX_SQUAD)) return []
  return regularSetGroups(room).map(set => ({ ...set, count: set.playerIds.length }))
}

export function upcomingAcceleratedPlayers(room) {
  return room.phase === 'live' && room.accelerated
    && room.teams.some(team => team.roster.length < MAX_SQUAD) ? room.queue : []
}

export function nextAuctionSet(room) {
  if (room.phase !== 'live' || !room.queue.length
    || room.teams.every(team => team.roster.length === MAX_SQUAD)) return null
  if (room.accelerated) return 'Accelerated'
  if (room.mode === 'mega' && room.lotCounter >= REGULAR_MEGA_LOTS) return null
  return room.sets.find(entry => entry.playerId === room.queue[0])?.set ?? null
}

function regularQueue(room) {
  return regularSetGroups(room).filter(group => !group.skipped).flatMap(group => group.playerIds)
}

function editSetPlan(room, command, now) {
  const sets = upcomingAuctionSets(room)
  if (command.action === 'reset') {
    requireRule(sets.length, 'There are no upcoming sets to reset')
    delete room.setOrder
    delete room.skippedSets
    if (room.phase === 'live') room.queue = regularQueue(room)
    return
  }
  const selected = sets.find(set => set.name === command.set)
  requireRule(selected, 'Choose a set with players still to be called')

  if (command.action === 'skip' || command.action === 'restore') {
    const skipped = new Set(room.skippedSets)
    if (command.action === 'skip') skipped.add(selected.name)
    else skipped.delete(selected.name)
    room.skippedSets = [...skipped]
  } else {
    requireRule(!selected.skipped, 'Restore the set before moving it')
    if (command.action === 'call') {
      requireRule(room.phase === 'live' && !room.paused && settled(room), 'Finish the current lot before calling a set')
    }
    const pending = sets.filter(set => !set.skipped)
    const index = pending.indexOf(selected)
    const target = command.action === 'next' || command.action === 'call' ? pending[0]
      : command.action === 'up' ? pending[index - 1]
      : command.action === 'down' ? pending[index + 1]
      : command.action === 'position' && Number.isInteger(command.position) ? pending[command.position - 1] : undefined
    requireRule(target, 'Choose a valid position for this set')
    if (target !== selected) {
      const order = setOrder(room).filter(name => name !== selected.name)
      order.splice(order.indexOf(target.name) + Number(pending.indexOf(target) > index), 0, selected.name)
      room.setOrder = order
    }
  }
  if (room.phase === 'live') room.queue = regularQueue(room)
  if (command.action === 'call') draw(room, now)
}

function nominations(room) {
  room.phase = 'nominations'
  room.accelerated = true
  room.nominationPool = orderedAvailable(room)
  room.nominations = {}
  room.queue = []
  setDeadline(room, null)
}

function draw(room, now) {
  requireRule(room.phase === 'live' && settled(room), 'Finish the current lot first')
  if (room.teams.every(team => team.roster.length === MAX_SQUAD)) {
    setDeadline(room, null)
    return
  }
  if ((!room.accelerated && room.mode === 'mega' && room.lotCounter >= REGULAR_MEGA_LOTS) || !room.queue.length) {
    if (room.pool.length) nominations(room)
    else setDeadline(room, null)
    return
  }

  const playerId = room.queue.shift()
  const player = room.players[playerId]
  const reserve = player.reserve ?? MIN_RESERVE
  room.lotCounter += 1
  room.lot = {
    id: String(room.lotCounter),
    playerId,
    set: room.accelerated ? 'Accelerated' : room.sets.find(entry => entry.playerId === playerId).set,
    stage: 'open',
    revision: 0,
    price: 0,
    nextBid: reserve,
    leaderId: null,
    formerTeamId: formerTeamFor(room, playerId),
    deadline: null,
    bids: [],
    tieAvailable: false,
  }
  schedule(room, now, room.settings.openSeconds)
}

function settle(room, now, { teamId, rtm = false, sealedPremium = 0 } = {}) {
  const lot = room.lot
  if (teamId) {
    const winner = room.teams.find(team => team.id === teamId)
    checkCanSign(room, winner, lot.price)
    winner.purse -= lot.price
    winner.roster.push(lot.playerId)
    if (rtm) {
      winner.rtmLeft -= 1
      winner.rtmPlayers.push(lot.playerId)
    }
    room.pool = room.pool.filter(id => id !== lot.playerId)
    room.unsold = room.unsold.filter(id => id !== lot.playerId)
    lot.stage = 'sold'
    lot.leaderId = teamId
  } else {
    if (!room.unsold.includes(lot.playerId)) room.unsold.push(lot.playerId)
    lot.stage = 'unsold'
  }
  lot.revision += 1
  lot.nextBid = null
  lot.tieAvailable = false
  delete lot.sealedOffers
  const amount = teamId ? lot.price : 0
  const miniOverseas = room.mode === 'mini' && room.players[lot.playerId].overseas
  const playerFee = miniOverseas ? Math.min(amount, 18 * CRORE) : amount
  room.results.push({
    lotId: lot.id,
    playerId: lot.playerId,
    teamId: teamId ?? null,
    amount,
    rtm,
    sealedPremium,
    playerFee,
    welfarePremium: amount - playerFee,
    bids: [...lot.bids],
  })
  const anyTeamNeedsPlayers = room.teams.some(team => team.roster.length < MAX_SQUAD)
  if (room.pool.length && anyTeamNeedsPlayers) schedule(room, now, Math.max(MIN_RESULT_SECONDS, room.settings.nextSeconds))
  else setDeadline(room, null)
}

function transition(room, stage, now) {
  room.lot.stage = stage
  room.lot.revision += 1
  room.lot.nextBid = null
  room.lot.tieAvailable = false
  schedule(room, now, room.settings.rtmSeconds)
}

function closeBidding(room, now) {
  const lot = room.lot
  if (!lot.leaderId) return settle(room, now)
  const former = room.teams.find(team => team.id === lot.formerTeamId)
  if (!rtmIneligibility(room, former)) transition(room, 'rtmOffer', now)
  else sellToLeader(room, now)
}

function sellToLeader(room, now) {
  const lot = room.lot
  settle(room, now, { teamId: lot.leaderId, sealedPremium: lot.sealedPremium })
}

// IPL 2025 mega auction's open-bid ladder. The current bid determines the step.
function stepAt(price) {
  if (price < CRORE) return 5 * LAKH
  if (price < 2 * CRORE) return 10 * LAKH
  if (price < 5 * CRORE) return 20 * LAKH
  return 25 * LAKH
}

export function askingPrice(lot) {
  if (lot.stage !== 'open') return null
  return lot.price === 0 ? lot.nextBid : lot.price + stepAt(lot.price)
}

function addBid(room, teamId, amount, kind, now) {
  room.lot.bids.push({ teamId, amount, kind, at: now })
}

function requireCurrentLot(lot, command) {
  requireRule(lot && command.lotId === lot.id && command.revision === lot.revision,
    'This lot has moved on. Review the latest price')
}

function bid(room, team, command, now) {
  const lot = room.lot
  requireCurrentLot(lot, command)
  requireRule(lot.stage === 'open', 'Open bidding has closed for this player')
  requireRule(lot.leaderId !== team.id, 'Your team already leads this lot')
  const asking = askingPrice(lot)
  requireRule(command.amount === asking, `The asking price is exactly ${inr.format(asking)}. Review the current price.`)
  checkCanSign(room, team, command.amount)
  lot.price = command.amount
  lot.leaderId = team.id
  lot.nextBid = askingPrice(lot)
  lot.revision += 1
  lot.tieAvailable = team.purse === lot.price
  addBid(room, team.id, lot.price, 'bid', now)
  if (room.settings.timed) {
    const remaining = Math.max(room.settings.bidSeconds * 1_000, (room.deadline ?? now) - now + 750)
    room.timerSpanMs = Math.max(room.timerSpanMs ?? 0, remaining)
    setDeadline(room, now + remaining)
  } else schedule(room, now, 0)
}

function openSealedBid(room, team, command, now) {
  const lot = room.lot
  requireCurrentLot(lot, command)
  requireRule(lot.stage === 'open' && lot.tieAvailable && lot.leaderId !== team.id,
    'The sealed tiebreak is unavailable')
  checkCanSign(room, team, lot.price)
  lot.sealedTeamIds = [lot.leaderId, team.id]
  lot.sealedOffers = {}
  addBid(room, team.id, lot.price, 'tie', now)
  transition(room, 'sealed', now)
}

function revealSealedBids(room, now) {
  const lot = room.lot
  const entrants = lot.sealedTeamIds
  const offers = entrants.map(id => [id, lot.sealedOffers[id] ?? 0])
  for (const [id, amount] of offers) addBid(room, id, amount, 'sealedPremium', now)
  // A tied sealed premium leaves the first bidder in front under the game's tiebreak rules.
  const [winner, premium] = offers[1][1] > offers[0][1] ? offers[1] : offers[0]
  lot.leaderId = winner
  lot.sealedPremium = premium
  delete lot.sealedOffers
  closeBidding(room, now)
}

function submitSealedBid(room, team, command, now) {
  const lot = room.lot
  requireCurrentLot(lot, command)
  requireRule(lot.stage === 'sealed' && lot.sealedTeamIds.includes(team.id),
    'Your team is not in the sealed tiebreak')
  requireRule(!Object.hasOwn(lot.sealedOffers, team.id), 'Your sealed bid is locked')
  requireRule(Number.isSafeInteger(command.amount) && command.amount >= 0,
    'Enter a non-negative whole rupee premium')
  lot.sealedOffers[team.id] = command.amount
  if (lot.sealedTeamIds.every(id => Object.hasOwn(lot.sealedOffers, id))) revealSealedBids(room, now)
}

function decideRtm(room, team, command, now) {
  const lot = room.lot
  requireCurrentLot(lot, command)
  requireRule(lot.stage === command.type, 'That RTM decision is no longer open')

  if (command.type === 'rtmRaise') {
    requireRule(team.id === lot.leaderId, 'Only the leading bidder may raise or hold')
    const amount = command.amount ?? lot.price
    requireRule(Number.isSafeInteger(amount) && amount >= lot.price,
      'The final offer must be a whole rupee amount at least as high as the leading bid')
    checkCanSign(room, team, amount)
    addBid(room, team.id, amount, amount > lot.price ? 'rtmRaise' : 'rtmHold', now)
    lot.price = amount
    const former = room.teams.find(entry => entry.id === lot.formerTeamId)
    if (rtmIneligibility(room, former)) {
      addBid(room, lot.formerTeamId, lot.price, 'rtmUnavailable', now)
      sellToLeader(room, now)
    } else {
      transition(room, 'rtmMatch', now)
    }
    return
  }

  requireRule(team.id === lot.formerTeamId && typeof command.accept === 'boolean', 'That RTM decision belongs to the former franchise')
  if (!command.accept) {
    addBid(room, team.id, lot.price, 'rtmPass', now)
    sellToLeader(room, now)
    return
  }
  const reason = rtmIneligibility(room, team)
  requireRule(!reason, reason)
  if (command.type === 'rtmOffer') {
    addBid(room, team.id, lot.price, 'rtmOffer', now)
    transition(room, 'rtmRaise', now)
    return
  }
  addBid(room, team.id, lot.price, 'rtmMatch', now)
  settle(room, now, { teamId: team.id, rtm: true })
}

function closeStage(room, now) {
  const lot = room.lot
  requireRule(room.phase === 'live' && lot && !settled(room), 'There is no live lot to close')
  switch (lot.stage) {
    case 'open':
      closeBidding(room, now)
      break
    case 'rtmOffer':
    case 'rtmMatch':
      addBid(room, lot.formerTeamId, lot.price, 'rtmExpired', now)
      sellToLeader(room, now)
      break
    case 'rtmRaise':
      addBid(room, lot.leaderId, lot.price, 'rtmHold', now)
      transition(room, 'rtmMatch', now)
      break
    case 'sealed':
      revealSealedBids(room, now)
      break
    default:
      throw new Error('Unknown lot stage')
  }
}

function setPaused(room, now) {
  requireRule(room.phase === 'live' || room.phase === 'nominations', 'Start the room before pausing')
  requireRule(!room.paused, 'The room is already paused')
  room.pausedRemainingMs = room.deadline === null ? null : Math.max(0, room.deadline - now)
  room.paused = true
  setDeadline(room, null)
}

function resume(room, now) {
  requireRule(room.paused, 'The room is already running')
  if (room.pausedRemainingMs !== null) setDeadline(room, now + room.pausedRemainingMs)
  room.paused = false
  room.pausedRemainingMs = null
}

function start(room, now) {
  requireRule(room.phase === 'lobby', 'The room has already started')
  const claimed = room.teams.filter(team => team.managerId)
  requireRule(claimed.length >= 2, 'At least two franchises must be claimed before starting')
  const queue = regularQueue(room)
  requireRule(queue.length > 0, 'Restore a skipped set or choose a room with available players')
  const contracted = new Set(claimed.flatMap(team => team.roster))
  room.teams = claimed
  room.pool = room.pool.filter(id => !contracted.has(id))
  room.queue = queue
  room.phase = 'live'
  draw(room, now)
}

function nominate(room, team, playerIds) {
  requireRule(room.phase === 'nominations', 'Nominations are closed')
  requireRule(Array.isArray(playerIds) && playerIds.length <= 25 && new Set(playerIds).size === playerIds.length,
    'Nominate at most 25 different players per round')
  requireRule(playerIds.every(id => room.nominationPool.includes(id)), 'Choose players from the nomination list')
  room.nominations[team.id] = [...playerIds]
}

function beginAccelerated(room, now) {
  requireRule(room.phase === 'nominations', 'Open nominations first')
  const chosen = new Set(Object.values(room.nominations).flat())
  room.queue = room.nominationPool.filter(id => chosen.has(id))
  requireRule(room.queue.length > 0, 'At least one franchise must nominate a player')
  room.nominationPool = []
  room.phase = 'live'
  draw(room, now)
}

function finish(room) {
  requireRule(room.phase === 'live' || room.phase === 'nominations', 'There is no active auction to end')
  if (!settled(room)) room.lot = null
  room.phase = 'finished'
  room.paused = false
  room.pausedRemainingMs = null
  room.queue = []
  room.nominationPool = []
  room.nominations = {}
  setDeadline(room, null)
}

export function applyCommand(room, actorId, command, now = Date.now()) {
  requireRule(command && typeof command === 'object', 'Invalid command')
  const { type } = command
  const host = actorId === room.hostId
  const team = room.teams.find(entry => entry.managerId === actorId)
  const lot = room.lot
  const controlTypes = ['pause', 'resume', 'settings', 'handover', 'extend', 'editSetPlan', 'finish']
  requireRule(!room.paused || controlTypes.includes(type), 'The host has paused the auction')
  requireRule(room.deadline === null || now < room.deadline || controlTypes.includes(type),
    'The timer has expired. Review the updated room')
  if (type === 'claim') {
    requireRule(room.phase === 'lobby', 'Franchise selection is closed')
    const chosen = room.teams.find(entry => entry.id === command.teamId)
    requireRule(chosen, 'That franchise is unavailable in this room')
    requireRule(!chosen.managerId || chosen.managerId === actorId, 'That franchise is already claimed')
    if (team && team !== chosen) {
      team.managerId = null
      if (room.mode === 'mega') retain(room, team, [])
    }
    chosen.managerId = actorId
  } else if (['retain', 'bid', 'matchTie', 'sealedBid', 'rtmOffer', 'rtmRaise', 'rtmMatch', 'nominate'].includes(type)) {
    requireRule(team, 'Claim a franchise before managing a team')
    switch (type) {
      case 'retain': retain(room, team, command.playerIds); break
      case 'bid': bid(room, team, command, now); break
      case 'matchTie': openSealedBid(room, team, command, now); break
      case 'sealedBid': submitSealedBid(room, team, command, now); break
      case 'nominate': nominate(room, team, command.playerIds); break
      default: decideRtm(room, team, command, now)
    }
  } else {
    requireRule(host, 'Only the host can use this control')
    switch (type) {
      case 'start': start(room, now); break
      case 'draw': draw(room, now); break
      case 'editSetPlan': editSetPlan(room, command, now); break
      case 'close':
        requireCurrentLot(lot, command)
        closeStage(room, now)
        break
      case 'pause': setPaused(room, now); break
      case 'resume': resume(room, now); break
      case 'settings':
        requireRule(room.phase !== 'finished', 'The room has finished')
        room.settings = readSettings(room.settings, command.settings)
        break
      case 'handover':
        requireRule(typeof command.hostId === 'string' && command.hostId.length, 'Choose a replacement host')
        room.hostId = command.hostId
        break
      case 'extend': {
        requireRule((room.deadline !== null && room.deadline > now)
          || room.pausedRemainingMs !== null, 'There is no active timer to extend')
        requireRule(Number.isInteger(command.seconds) && command.seconds > 0 && command.seconds <= 180,
          'Enter an extension between 1 and 180 seconds')
        const extension = command.seconds * 1_000
        if (room.paused) room.pausedRemainingMs += extension
        else setDeadline(room, room.deadline + extension)
        const remaining = room.paused ? room.pausedRemainingMs : room.deadline - now
        room.timerSpanMs = Math.max(room.timerSpanMs ?? 0, remaining)
        break
      }
      case 'accelerate':
        requireRule(room.phase === 'live' && settled(room) && room.pool.length, 'Open nominations between lots with a remaining pool')
        nominations(room)
        break
      case 'beginAccelerated': beginAccelerated(room, now); break
      case 'finish': finish(room); break
      default: throw new Error('Unknown room command')
    }
  }
  room.serverNow = now
}

export function tick(room, now = Date.now()) {
  if (room.paused || room.deadline === null || now < room.deadline) return false
  if (settled(room)) draw(room, now)
  else closeStage(room, now)
  room.serverNow = now
  return true
}
