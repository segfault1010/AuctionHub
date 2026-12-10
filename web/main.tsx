import { createRoot } from 'react-dom/client';
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Activity, Monitor, ArrowDownRight, ArrowRight, BarChart3, Check, ChevronLeft, CircleHelp, Clock3, Copy,
  Gavel, Globe2, Layers3, ListFilter, LockKeyhole, Medal, Radio, Search, Settings2, Shield, Star,
  Trophy, UserRound, Users, X,
} from 'lucide-react';
import { api, RoomConnectionError, commandId, money, watchRoom, type Catalog, type Command, type Format, type Franchise,
  type Lineup, type Lot, type Player, type Room, type RoomSession, type Send, type Settings,
  type Squad, type StatLine } from './room';
import './style.css';

type PlayerIndex = Record<string, Player>;
const labels: Record<Lot['stage'], string> = {
  open: 'Open for bidding', rtmOffer: 'Right to Match', rtmRaise: 'Final offer', rtmMatch: 'Match decision',
  sealed: 'Sealed tiebreak', sold: 'Sold', unsold: 'Unsold',
};
const timingFields = [
  ['openSeconds', 'Opening bid'], ['bidSeconds', 'After each bid'],
  ['rtmSeconds', 'RTM decision'], ['nextSeconds', 'Between players'],
] as const;
const sampleSettings: Settings = { timed: true, openSeconds: 15, bidSeconds: 8, rtmSeconds: 15, nextSeconds: 5 };

function Badge({ team }: { team: Pick<Franchise, 'id' | 'color'> }) {
  return <span className="team-badge" style={{ '--team': team.color } as CSSProperties}>{team.id.toUpperCase()}</span>;
}
function Brand({ leave }: { leave?: () => void }) {
  return <button className="brand" onClick={leave} aria-label="AuctionHub home"><span className="brand-mark"><Gavel size={19} /></span><span>Auction<span>Hub</span></span></button>;
}
function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  return <dialog open aria-modal="true" aria-label={title} className="modal" onKeyDown={(event) => event.key === 'Escape' && close()}>
    <div className="modal-title"><h2>{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={close}><X size={20} /></button></div>
    {children}
  </dialog>;
}
function Timing({ settings, change }: { settings: Settings; change: (value: Settings) => void }) {
  return <div className="timing">
    <label className="check-line"><input type="checkbox" checked={settings.timed} onChange={(e) => change({ ...settings, timed: e.target.checked })} /> Timed auction</label>
    <div className="timing-grid">{timingFields.map(([key, label]) => <label key={key}>{label}
      <span className="suffix"><input type="number" min={key === 'nextSeconds' ? 0 : 1} max={180} required
        value={Number.isNaN(settings[key]) ? '' : settings[key]} onChange={(e) => change({ ...settings, [key]: e.target.valueAsNumber })} />s</span>
    </label>)}</div>
  </div>;
}
function Home({ catalog, invite, enter, error, busy }: {
  catalog?: Catalog; invite: string; enter: (path: string, body: unknown) => Promise<void>; error: string; busy: boolean;
}) {
  const [tab, setTab] = useState(invite ? 'join' : 'create');
  const [name, setName] = useState('');
  const [code, setCode] = useState(invite);
  const [format, setFormat] = useState<Format>('mega');
  const [teamIds, setTeams] = useState(['CSK', 'MI']);
  const [timing, setTiming] = useState(sampleSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  return <>
    <header className="top"><div className="nav layout"><Brand /><span className="nav-season"><span /> IPL SEASON 2027</span></div></header>
    <main className="layout home">
      <section className="home-grid">
        <div className="intro">
          <div className="intro-top"><Radio size={16} /> LIVE WITH FRIENDS</div>
          <h1>Build your<br />dream XI<span>.</span></h1>
          <p>Take a seat at the IPL auction. Retain your core, raise your paddle, and see which squad comes out on top.</p>
          <div className="field-art" aria-hidden="true">
            <div className="field field-outer" /><div className="field field-inner" />
            <div className="pitch"><i /><i /></div><span className="fielder f1" /><span className="fielder f2" />
            <span className="fielder f3" /><span className="fielder f4" /><span className="fielder f5" />
            <span className="fielder f6" /><span className="fielder f7" /><span className="fielder f8" />
          </div>
        </div>
        <form className="panel setup" onSubmit={(event) => {
          event.preventDefault();
          void (tab === 'create' ? enter('rooms', { name, mode: format, teamIds, settings: timing })
            : enter('rooms/' + code + '/join', { name }));
        }}>
          <div className="tabs"><button type="button" className={tab === 'create' ? 'selected' : ''} onClick={() => setTab('create')}>Create room</button>
            <button type="button" className={tab === 'join' ? 'selected' : ''} onClick={() => setTab('join')}>Join room</button></div>
          <h2>{tab === 'create' ? 'Set up your auction' : 'Join the auction'}</h2>
          <label>Display name<input required maxLength={32} autoComplete="nickname" placeholder="e.g. Ananya" value={name} onChange={(e) => setName(e.target.value)} /></label>
          {tab === 'join' ? <label>Room code<input required maxLength={6} pattern="[A-Z2-9]{6}" autoCapitalize="characters" placeholder="6-character code" value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z2-9]/g, ''))} /></label> : <>
            <fieldset><legend>Auction format</legend><div className="mode-grid">
              <button type="button" aria-pressed={format === 'mega'} onClick={() => setFormat('mega')}><Layers3 size={17} /><strong>Fantasy Mega</strong><small>Retentions + RTM</small></button>
              <button type="button" aria-pressed={format === 'mini'} onClick={() => setFormat('mini')}><Gavel size={17} /><strong>2027 Mini</strong><small>Real squads + purses</small></button>
            </div></fieldset>
            <fieldset><legend>Participating teams <span>{teamIds.length} selected</span></legend><div className="team-picks">
              {catalog?.teams.map((team) => {
                const id = team.id;
                const selected = teamIds.some((item) => item.toLowerCase() === id.toLowerCase());
                return <button key={id} type="button" aria-label={team.name} aria-pressed={selected} onClick={() => setTeams(selected
                  ? teamIds.filter((item) => item.toLowerCase() !== id.toLowerCase()) : [...teamIds, id])}><Badge team={team} /></button>;
              }) ?? <small>Loading franchises…</small>}
            </div></fieldset>
            <button type="button" className="quiet settings-toggle" onClick={() => setSettingsOpen(!settingsOpen)}><Settings2 size={16} /> Auction timings</button>
            {settingsOpen && <Timing settings={timing} change={setTiming} />}
          </>}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary full" disabled={busy || (tab === 'create' && (!catalog || teamIds.length < 2))} type="submit">
            {tab === 'create' ? 'Create auction room' : 'Join auction room'}<ArrowRight size={18} /></button>
          <small className="privacy"><LockKeyhole size={13} /> Private rooms for friends</small>
        </form>
      </section>
      <section className="home-details">
        <div><Users /><span><strong>2–10 franchises</strong><small>One manager per team</small></span></div>
        <div><Gavel /><span><strong>Live bidding</strong><small>One auctioneer, one clock</small></span></div>
        <div><Trophy /><span><strong>Simulated seasons</strong><small>Win with the squad you build</small></span></div>
      </section>
    </main>
    <footer className="layout site-footer"><span>AuctionHub · Independent IPL fan game</span><a href="https://www.iplt20.com/auction/2027/to-be-auctioned">2027 auction source <ArrowDownRight size={13} /></a></footer>
  </>;
}

function TeamTable({ room, players, send, busy }: { room: Room; players: PlayerIndex; send: Send; busy: boolean }) {
  const [selected, select] = useState<string>('');
  const active = room.teams.find((team) => team.id === selected);
  const lobby = room.phase === 'lobby';
  return <section className="panel panel-content"><div className="section-heading"><h2>{lobby ? 'Claim a franchise' : 'Franchise desks'}</h2><span>{room.teams.length} teams</span></div>
    <div className="franchise-list">{room.teams.map((team) => {
      const manager = room.members.find((member) => member.id === team.managerId);
      const leading = room.lot?.leaderId === team.id && room.lot.stage === 'open';
      return <div key={team.id} className={'franchise-row' + (leading ? ' leading' : '')}>
        <button className="franchise-info quiet" aria-expanded={active?.id === team.id} onClick={() => select(active?.id === team.id ? '' : team.id)}>
          <Badge team={team} /><span><strong>{team.name}</strong><small>{manager ? (manager.id === room.me ? 'Your table' : manager.name) : 'Available'}</small></span>
        </button>
        <div className="franchise-figures"><strong>{money(team.purse)}</strong><small>{team.roster.length}/25 · {team.roster.filter((id) => players[id]?.overseas).length}/8 overseas</small></div>
        {lobby && <button className="secondary compact" disabled={busy || Boolean(manager)} onClick={() => void send({ type: 'claim', teamId: team.id })}>{manager?.id === room.me ? 'Yours' : manager ? 'Taken' : 'Claim'}</button>}
      </div>;
    })}</div>
    {active && <div className="squad-detail"><h3>{active.name} squad</h3>
      {active.roster.length ? <ul>{active.roster.map((id) => <li key={id}>{players[id]?.name ?? id}<small>{players[id]?.role}{active.retained.includes(id) ? ' · Retained' : ''}</small></li>)}</ul> : <p className="muted">Squad is empty.</p>}
    </div>}
  </section>;
}

function PlayerPicker({ ids, initial, players, limit, action, busy, submit, extras }: {
  ids: string[]; initial: string[]; players: PlayerIndex; limit: number; action: string; busy: boolean;
  submit: (ids: string[]) => void; extras?: (ids: string[]) => ReactNode;
}) {
  const [chosen, setChosen] = useState(initial);
  const [query, setQuery] = useState('');
  const filtered = ids.filter((id) => (players[id]?.name ?? id).toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="picker">
    {ids.length > 12 && <label className="search"><Search size={16} /><input aria-label="Find player" placeholder="Find player" value={query} onChange={(e) => setQuery(e.target.value)} /></label>}
    <div className="picker-list">{filtered.map((id) => <label key={id}>
      <input type="checkbox" checked={chosen.includes(id)} disabled={chosen.length >= limit && !chosen.includes(id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, id] : chosen.filter((other) => other !== id))} />
      <span>{players[id]?.name ?? id}<small>{players[id]?.role} · {players[id]?.capped ? 'Capped' : 'Uncapped'}</small></span>
    </label>)}</div>
    {extras?.(chosen)}
    <div className="action-row"><span className="muted">{chosen.length}/{limit} selected</span><button className="secondary" disabled={busy} onClick={() => submit(chosen)}>{action}</button></div>
  </div>;
}

function Clock({ room }: { room: Room }) {
  const [now, setNow] = useState(Date.now());
  const [offset, setOffset] = useState(0);
  useEffect(() => { setOffset(room.serverNow - Date.now()); setNow(Date.now()); }, [room.serverNow]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, []);
  const ms = room.paused ? room.pausedRemainingMs : room.deadline == null ? null : room.deadline - now - offset;
  return <span className={'lot-clock' + (ms !== null && ms <= 3000 ? ' urgent' : '')}><Clock3 size={17} />
    {room.paused ? 'Paused' : ms === null ? 'Manual' : String(Math.max(0, Math.ceil(ms / 1000))).padStart(2, '0') + 's'}</span>;
}
function StatCard({ player }: { player: Player }) {
  const [photoState, setPhotoState] = useState<'pending' | 'loaded' | 'failed'>('pending');
  const stats = player.stats;
  const stat = stats && ('ipl' in stats || 'domestic' in stats
    ? ((player.iplMatches ?? 0) > 0 ? stats.ipl : stats.domestic) : stats as StatLine);
  const title = stat?.competition ?? stat?.format ?? ((player.iplMatches ?? 0) > 0 ? 'IPL career' : 'Domestic career');
  const figures: [string, number | undefined][] = [
    ['Matches', stat?.matches ?? player.iplMatches], ['Runs', stat?.runs],
    ['Wickets', stat?.wickets], ['Strike rate', stat?.strikeRate], ['Economy', stat?.economy],
  ];
  return <><div className="player-main">
    <figure>{photoState !== 'loaded' && <UserRound size={66} strokeWidth={1} aria-hidden="true" />}
      {player.photo && photoState !== 'failed' && <img src={player.photo} alt={player.name} hidden={photoState !== 'loaded'}
        onLoad={() => setPhotoState('loaded')} onError={() => setPhotoState('failed')} />}
      {photoState === 'loaded' && player.photoCredit && <figcaption>
        <a href={player.photoCredit.url ?? player.photoCredit.source} target="_blank" rel="noreferrer">{player.photoCredit.artist ?? 'Photo credit'}</a>
        {' · '}<a href={player.photoCredit.licenseUrl} target="_blank" rel="noreferrer">{player.photoCredit.license}</a>
      </figcaption>}
    </figure>
    <div><span className="player-role">{player.role}</span><h2>{player.name}</h2><div className="metadata"><span><Globe2 size={14} />{player.country}</span>
      <span>{player.capped ? 'Capped' : 'Uncapped'}</span>{player.formerTeam && <span>Prev. {player.formerTeam.toUpperCase()}</span>}</div></div>
  </div><div className="stat-block"><div className="stats-title">{stat?.format ?? title}{stat?.source && <> · <a href={stat.source} target="_blank" rel="noreferrer">Source</a></>}</div>
    {stat?.competition && stat.competition !== stat.format && <small className="stat-coverage">{stat.competition}{stat.to ? ' · Through ' + stat.to : ''}</small>}
    {stat ? <div className="stats-grid">{figures.filter(([, value]) => value != null).map(([label, value]) => <div key={label}><b>{value}</b><small>{label}</small></div>)}</div>
      : <p className="muted">{(player.iplMatches ?? 0) > 0 ? player.iplMatches + ' IPL appearances · Detailed records unavailable' : 'Domestic records unavailable'}</p>}
  </div></>;
}

function Stage({ room, player, squad, send, busy, starred, star }: {
  room: Room; player: Player; squad?: Squad; send: Send; busy: boolean; starred: boolean; star: () => void;
}) {
  const lot = room.lot!;
  const team = room.teams.find((entry) => entry.id === lot.leaderId);
  const [amount, setAmount] = useState('');
  const lotAction = (type: string, fields?: object) => void send({ type, lotId: lot.id, revision: lot.revision, ...fields });
  const offered = squad?.id === lot.formerTeamId;
  const isLead = squad?.id === lot.leaderId;
  const locked = busy || room.paused;
  return <section className="panel stage">
    <div className="stage-top"><span><Radio size={16} /> LOT {lot.id} <i /> {lot.set}</span><button className={'icon-button' + (starred ? ' starred' : '')} aria-label={starred ? 'Remove from watchlist' : 'Add to watchlist'} onClick={star}><Star size={19} /></button><Clock room={room} /></div>
    <StatCard key={player.id} player={player} />
    <div className="bid-box"><div><small>{lot.price ? labels[lot.stage] : 'Reserve price'}</small><strong>{money(lot.price || player.reserve)}</strong>
      {team && <span className="lead-label"><Badge team={team} />{lot.stage === 'sold' ? 'Bought by ' : 'Leading · '}{team.name}</span>}</div>
      <div className="bid-actions">
        {lot.stage === 'open' && squad && <button className="primary" disabled={locked || isLead} onClick={() => lotAction('bid', { amount: lot.nextBid })}><Gavel size={18} />{isLead ? 'You lead' : 'Bid ' + money(lot.nextBid ?? 0)}</button>}
        {lot.stage === 'open' && lot.tieAvailable && squad && !isLead && <button className="secondary" disabled={locked} onClick={() => lotAction('matchTie')}>Match for tiebreak</button>}
        {lot.stage === 'open' && !squad && <small className="muted">Watching the auction</small>}
        {((lot.stage === 'rtmOffer' || lot.stage === 'rtmMatch') && offered) && <>
          <button className="primary" disabled={locked} onClick={() => lotAction(lot.stage, { accept: true })}>{lot.stage === 'rtmOffer' ? 'Signal RTM' : 'Match ' + money(lot.price)}</button>
          <button className="secondary" disabled={locked} onClick={() => lotAction(lot.stage, { accept: false })}>Pass</button>
        </>}
        {lot.stage === 'rtmRaise' && isLead && <form className="inline-form" onSubmit={(e) => { e.preventDefault(); lotAction('rtmRaise', { amount: Math.round(Number(amount) * 100_000) }); }}>
          <label>Final offer (₹ lakh)<input required min={lot.price / 100_000} step=".00001" type="number" placeholder={String(lot.price / 100_000)} value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
          <button className="primary" disabled={locked}>Raise</button><button type="button" className="secondary" disabled={locked} onClick={() => lotAction('rtmRaise')}>Hold</button>
        </form>}
        {lot.stage === 'sealed' && squad && lot.sealedTeamIds?.includes(squad.id) && !lot.sealedSubmitted?.includes(squad.id) && <form className="inline-form" onSubmit={(e) => { e.preventDefault(); lotAction('sealedBid', { amount: Math.round(Number(amount) * 100_000) }); }}>
          <label>Private premium (₹ lakh)<input required min="0" step=".00001" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></label><button className="primary" disabled={locked}>Submit sealed bid</button>
        </form>}
        {lot.stage === 'sealed' && squad && lot.sealedSubmitted?.includes(squad.id) && <small className="muted">Your sealed bid is locked</small>}
        {lot.stage === 'sold' && <span className="sold-status"><Check size={18} /> SOLD</span>}
        {lot.stage === 'unsold' && <span className="muted">UNSOLD</span>}
        {((lot.stage === 'rtmOffer' || lot.stage === 'rtmMatch') && !offered) && <small className="muted">Waiting on {lot.formerTeamId?.toUpperCase()}</small>}
        {lot.stage === 'rtmRaise' && !isLead && <small className="muted">Waiting for the leader’s final offer</small>}
      </div>
    </div>
    {!!lot.bids.length && <div className="bid-history"><strong>Bid activity</strong><div aria-live="polite">
      {[...lot.bids].reverse().slice(0, 5).map((bid, index) => <span key={lot.bids.length - index}><b>{bid.teamId.toUpperCase()}</b> {money(bid.amount)}{bid.kind !== 'bid' && <small> · {bid.kind.replace(/^rtm/, 'RTM ').replace('sealedPremium', 'sealed premium')}</small>}</span>)}
    </div></div>}
  </section>;
}

function HostDesk({ room, send, busy }: { room: Room; send: Send; busy: boolean }) {
  const [customize, toggle] = useState(false);
  const [timing, setTiming] = useState(room.settings);
  const [increment, setIncrement] = useState('20');
  const live = room.phase === 'live' || room.phase === 'nominations';
  const lot = room.lot;
  const settled = !lot || lot.stage === 'sold' || lot.stage === 'unsold';
  return <section className="panel panel-content host-desk"><div className="section-heading"><h2><Shield size={17} /> Host controls</h2><button className="icon-button" aria-label="Pacing and host settings" onClick={() => toggle(!customize)}><Settings2 size={18} /></button></div>
    <div className="host-actions">
      {room.phase === 'lobby' && <button className="primary" disabled={busy || room.teams.some((entry) => !entry.managerId)} onClick={() => void send({ type: 'start' })}>Start auction <ArrowRight size={16} /></button>}
      {room.phase === 'lobby' && room.teams.some((entry) => !entry.managerId) && <small className="muted">Every selected franchise needs a manager.</small>}
      {live && <button className="secondary" disabled={busy} onClick={() => void send({ type: room.paused ? 'resume' : 'pause' })}>{room.paused ? 'Resume auction' : 'Pause auction'}</button>}
      {live && (room.deadline !== null || room.pausedRemainingMs !== null) && <button className="secondary" disabled={busy} onClick={() => void send({ type: 'extend', seconds: 10 })}>+10 seconds</button>}
      {room.phase === 'live' && !settled && lot && <button className="primary" disabled={busy || room.paused} onClick={() => void send({ type: 'close', lotId: lot.id, revision: lot.revision })}>{lot.stage === 'open' ? 'Close bidding' : 'Close decision'}</button>}
      {room.phase === 'live' && settled && room.pool.length > 0 && <button className="secondary" disabled={busy || room.paused} onClick={() => void send({ type: 'draw' })}>Next player</button>}
      {room.phase === 'live' && settled && room.pool.length > 0 && <button className="secondary" disabled={busy || room.paused} onClick={() => void send({ type: 'accelerate' })}>Open nominations</button>}
      {room.phase === 'nominations' && <button className="primary" disabled={busy || room.paused} onClick={() => void send({ type: 'beginAccelerated' })}>Start accelerated round</button>}
      {live && settled && <button className="secondary" disabled={busy || room.paused || room.teams.some((team) => team.roster.length < 18)} onClick={() => void send({ type: 'finish' })}>Finish auction</button>}
    </div>
    {lot?.stage === 'open' && lot.price >= 30_000_000 && <form className="inline-form step-form" onSubmit={(event) => { event.preventDefault(); void send({ type: 'increment', amount: Number(increment) * 100_000 }); }}>
      <label>Bid step (₹ lakh)<input type="number" min={20} required value={increment} onChange={(e) => setIncrement(e.target.value)} /></label>
      <button className="secondary" disabled={busy || room.paused}>Set step</button>
    </form>}
    {customize && <div className="options">
      {room.phase !== 'finished' && <form onSubmit={(event) => { event.preventDefault(); void send({ type: 'settings', settings: timing }); }}>
        <Timing settings={timing} change={setTiming} /><button className="secondary" disabled={busy}>Save future timings</button>
      </form>}
      <label>Standby host<select value={room.standbyHostId ?? ''} disabled={busy} onChange={(event) => void send({ type: 'standby', hostId: event.target.value || null })}>
        <option value="">None</option>{room.members.filter((member) => member.id !== room.me).map((member) => <option value={member.id} key={member.id}>{member.name}</option>)}
      </select></label>
      {room.standbyHostId && <button className="secondary" disabled={busy} onClick={() => void send({ type: 'handover', hostId: room.standbyHostId })}>Hand over now</button>}
    </div>}
  </section>;
}

function Ledger({ room, players }: { room: Room; players: PlayerIndex }) {
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const entries = [...room.results].reverse().filter((sale) => {
    const name = players[sale.playerId]?.name ?? sale.playerId;
    return (name + ' ' + (sale.teamId ?? 'unsold')).toLowerCase().includes(query.toLowerCase());
  });
  return <section className="panel panel-content ledger">
    <div className="section-heading"><h2><ListFilter size={18} /> Auction ledger</h2><span>{room.results.filter((sale) => sale.teamId).length} sold</span></div>
    {!room.results.length ? <p className="muted">Completed lots appear here.</p> : <>
      <label className="search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search ledger" placeholder="Search players or teams" /></label>
      {entries.length ? (showAll ? entries : entries.slice(0, 8)).map((sale) => <details key={sale.lotId}><summary><b>{players[sale.playerId]?.name ?? sale.playerId}</b><span>{sale.teamId ? sale.teamId.toUpperCase() + ' · ' + money(sale.amount) + (sale.rtm ? ' · RTM' : '') : 'Unsold'}</span></summary>
        {sale.sealedPremium > 0 && <p>Sealed premium {money(sale.sealedPremium)}</p>}
        {sale.welfarePremium > 0 && <p>Player fee {money(sale.playerFee)} · Welfare premium {money(sale.welfarePremium)}</p>}
        <ul>{sale.bids.map((bid, index) => <li key={index}>{bid.teamId.toUpperCase()} · {money(bid.amount)} · {bid.kind === 'bid' ? 'Bid' : bid.kind.replace(/^rtm/, 'RTM ')}</li>)}</ul>
      </details>) : <p className="muted">No matching lots.</p>}
      {entries.length > 8 && <button className="quiet show-all" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show recent lots' : 'Show all lots'}</button>}
    </>}
  </section>;
}

function LineupEditor({ squad, players, initial, busy, send }: { squad: Squad; players: PlayerIndex; initial: Lineup; busy: boolean; send: Send }) {
  const [impactIn, setImpactIn] = useState(initial.impact?.in ?? '');
  const [impactOut, setImpactOut] = useState(initial.impact?.out ?? '');
  return <PlayerPicker players={players} ids={squad.roster} initial={initial.xi} limit={11} action="Save playing XI" busy={busy} submit={(ids) => {
    void send({ type: 'lineup', lineup: { xi: ids, impact: impactIn && impactOut ? { in: impactIn, out: impactOut } : null } });
  }} extras={(chosen) => <div className="impact-picks">
    <label>Impact reserve<select value={chosen.includes(impactIn) ? '' : impactIn} onChange={(e) => setImpactIn(e.target.value)}><option value="">None</option>
      {squad.roster.filter((id) => !chosen.includes(id)).map((id) => <option key={id} value={id}>{players[id]?.name}</option>)}</select></label>
    <label>Replaces<select value={chosen.includes(impactOut) ? impactOut : ''} onChange={(e) => setImpactOut(e.target.value)}><option value="">Select a starter</option>
      {chosen.map((id) => <option key={id} value={id}>{players[id]?.name}</option>)}</select></label></div>} />;
}

function Tournament({ room, squad, players, send, busy, token }: {
  room: Room; squad?: Squad; players: PlayerIndex; send: Send; busy: boolean; token: string;
}) {
  const [initial, setInitial] = useState<Lineup>();
  const [loadError, setLoadError] = useState('');
  const simulation = room.simulation;
  const result = simulation?.result;
  const pct = (chance: number) => (100 * chance).toFixed(1) + '%';
  const code = room.code;
  const teamId = squad?.id;
  const suggestions = teamId ? room.lineups[teamId] : undefined;
  useEffect(() => {
    if (!teamId || simulation?.status === 'complete' || simulation?.status === 'running') return;
    let active = true;
    api<Lineup>('rooms/' + code + '/lineup', undefined, token).then((value) => active && setInitial(value))
      .catch((error: Error) => active && setLoadError(error.message));
    return () => { active = false; };
  }, [code, teamId, token, simulation?.status]);
  return <section className="panel panel-content tournament"><div className="section-heading"><h2><Trophy size={20} /> Simulated tournament</h2>{result && <span>{result.iterations.toLocaleString()} seasons</span>}</div>
    {simulation?.status === 'running' && <p role="status"><Activity size={18} /> Simulating seasons with the completed squads…</p>}
    {simulation?.error && <p className="error">{simulation.error}</p>}
    {result ? <>
      <h3 className="trophy-result"><Medal size={24} />{result.winnerIds.map((id) => room.teams.find((team) => team.id === id)?.name ?? id).join(' & ')}</h3>
      <div className="standings">{result.standings.map((entry) => {
        const team = room.teams.find((item) => item.id === entry.teamId)!;
        return <details key={team.id}><summary><Badge team={team} /><b>{team.name}</b><strong>{pct(entry.titleProbability)}</strong></summary>
          <progress value={entry.titleProbability} max={1} aria-label={team.name + ' title probability'} />
          <p>{entry.meanPoints.toFixed(1)} average league points · {pct(entry.titleInterval[0])}–{pct(entry.titleInterval[1])} simulation interval</p>
          <ul>{entry.highlights.map((item) => <li key={item}>{item}</li>)}</ul>
        </details>;
      })}</div>
      <small className="muted">Model {result.modelVersion} · Seed {result.seed} · Form snapshot {room.catalogAsOf}</small>
    </> : simulation?.status !== 'running' && <>
      <p>Compare your squads across 2,000 seasons using the same form snapshot. The host can start with suggested XIs or let managers set their own.</p>
      {squad && (initial || suggestions) && <LineupEditor key={squad.id} squad={squad} players={players} initial={suggestions ?? initial!} busy={busy} send={send} />}
      {loadError && <p className="error">{loadError}</p>}
      {room.hostId === room.me && <button className="primary" disabled={busy} onClick={() => void send({ type: 'simulate' })}><Trophy size={17} /> Simulate tournament</button>}
    </>}
  </section>;
}

function AuctionRoom({ room, players, token, connection, leave, send, error, busy }: {
  room: Room; players: PlayerIndex; token: string; connection: boolean; leave: () => void; send: Send; error: string; busy: boolean;
}) {
  const [help, setHelp] = useState(false);
  const [copied, setCopied] = useState(false);
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('auctionhub-watch-' + room.code) ?? '[]'); } catch { return []; }
  });
  const [showWatch, setShowWatch] = useState(false);
  const [projector, setProjector] = useState(false);
  const squad = room.teams.find((entry) => entry.managerId === room.me);
  const host = room.members.find((member) => member.id === room.hostId);
  const player = room.lot ? players[room.lot.playerId] : undefined;
  function toggleWatch(id: string) {
    const next = watchlist.includes(id) ? watchlist.filter((other) => other !== id) : [...watchlist, id];
    setWatchlist(next);
    localStorage.setItem('auctionhub-watch-' + room.code, JSON.stringify(next));
  }
  return <>
    <header className="top"><div className="nav layout"><Brand leave={leave} />
      <div className="header-actions"><button className="icon-button" aria-label="Auction rules" onClick={() => setHelp(true)}><CircleHelp size={21} /></button>
        <button className="secondary" onClick={() => {
          const href = new URL(location.href);
          href.search = 'room=' + room.code;
          void navigator.clipboard?.writeText(href.href).then(() => setCopied(true)).catch(() => setCopied(false));
        }}><Copy size={15} /> {copied ? 'Invite copied' : room.code}</button></div>
    </div></header>
    <main className={'layout room' + (projector ? ' projector' : '')}>
      <button className="quiet back" onClick={leave}><ChevronLeft size={16} /> Room setup</button>
      <div className="room-title"><div><span className="status-line"><span className={connection ? 'status-dot' : 'status-dot offline'} />{connection ? (room.phase === 'lobby' ? 'LOBBY' : room.phase === 'finished' ? 'AUCTION COMPLETE' : 'LIVE ROOM') : 'RECONNECTING'}</span>
        <h1>{room.mode === 'mega' ? 'Fantasy Mega 2027' : 'IPL 2027 Mini'}</h1><p>Hosted by {host?.name ?? 'Auctioneer'} · Room <b>{room.code}</b></p></div>
        <div className="header-actions"><button className="secondary" aria-pressed={projector} onClick={() => setProjector(!projector)}><Monitor size={17} /> {projector ? 'Exit projector' : 'Projector'}</button>
        {!projector && <button className="secondary" onClick={() => setShowWatch(true)}><Star size={17} /> Watchlist {watchlist.length > 0 && '(' + watchlist.length + ')'}</button>}</div>
      </div>
      {error && <p className="error room-error" role="alert">{error}</p>}
      {room.phase !== 'lobby' && room.phase !== 'finished' && (!room.hostOnline || room.paused) && <div className="banner" role="status">{room.paused ? 'The auction is paused.' : 'The host is reconnecting.'}</div>}
      <div className="room-grid">
        <div className="stack">
          {room.phase === 'lobby' && <TeamTable room={room} players={players} send={send} busy={busy} />}
          {room.phase === 'lobby' && squad && room.mode === 'mega' && <section className="panel panel-content"><div className="section-heading"><h2>Choose your retentions</h2><span>{squad.rtmLeft} RTM available</span></div>
            <p className="muted">Keep up to six players before the host starts. Choose at most five capped and two uncapped Indian players.</p>
            <PlayerPicker key={squad.id} ids={squad.priorRoster.filter((id) => players[id] && !players[id].withdrawn && (players[id].capped || !players[id].overseas))}
              initial={squad.retained} players={players} limit={6} action="Save retentions" busy={busy} submit={(ids) => void send({ type: 'retain', playerIds: ids })}
              extras={(ids) => {
                const capped = ids.filter((id) => players[id]?.capped).length;
                const retainedCost = [18, 14, 11, 18, 14].slice(0, capped).reduce((sum, amount) => sum + amount, 0) + 4 * (ids.length - capped);
                return <small className="muted">{money(retainedCost * 10_000_000)} deduction · {6 - ids.length} RTM slots remaining</small>;
              }} />
          </section>}
          {room.phase === 'live' && player && <Stage key={room.lot?.id + ':' + room.lot?.stage} room={room} player={player} squad={projector ? undefined : squad} send={send} busy={busy} starred={watchlist.includes(player.id)} star={() => toggleWatch(player.id)} />}
          {room.phase === 'live' && !player && <section className="panel panel-content"><h2>Waiting for the next lot</h2><p className="muted">The next drawn player appears here.</p></section>}
          {room.phase === 'nominations' && <section className="panel panel-content"><div className="section-heading"><h2>Accelerated nominations</h2><span>{room.nominationPool.length} available</span></div>
            <p>Nominate unsold or uncalled players you want to bring to the floor.</p>
            {squad ? <PlayerPicker ids={room.nominationPool} initial={room.nominations[squad.id] ?? []} players={players} limit={25} action="Save nominations" busy={busy || room.paused} submit={(ids) => void send({ type: 'nominate', playerIds: ids })} /> : <p className="muted">Waiting for franchise managers to submit nominations.</p>}
          </section>}
          {room.phase === 'finished' && <Tournament room={room} squad={squad} players={players} send={send} busy={busy} token={token} />}
          {room.phase !== 'lobby' && <Ledger room={room} players={players} />}
        </div>
        <aside className="stack">
          {!projector && room.hostId === room.me && <HostDesk room={room} send={send} busy={busy} />}
          {room.phase !== 'lobby' && <TeamTable room={room} players={players} send={send} busy={busy} />}
          <section className="panel panel-content"><div className="section-heading"><h2><Users size={17} /> In the room</h2><span>{room.members.filter((member) => member.connected).length} online</span></div>
            <ul className="members">{room.members.map((member) => <li key={member.id}><span className={member.connected ? 'status-dot' : 'status-dot offline'} />{member.name}{room.me === member.id && <small> (you)</small>}{room.hostId === member.id && <b>HOST</b>}</li>)}</ul>
          </section>
        </aside>
      </div>
    </main>
    {help && <Modal title="Auction rules" close={() => setHelp(false)}><p>{room.mode === 'mega' ? 'Keep up to six eligible players through retentions and Right to Match. The provisional buyer gets one final increase before the former team matches or passes.' : 'Each team starts with its 2027 pre-auction squad and remaining purse. Released players may be bought by any participating team.'}</p>
      <p>Build an 18–25 player squad with at most eight overseas players. For the simulation, plan for a wicketkeeper and at least five bowling options within the four-overseas playing limit.</p>
      <p>The auctioneer closes lots, recalls unsold players, and sets the pace. Your paddle always bids the exact amount it displays.</p>
    </Modal>}
    {showWatch && <Modal title="Your watchlist" close={() => setShowWatch(false)}>
      {watchlist.length ? <ul className="watch-list">{watchlist.map((id) => <li key={id}><span>{players[id]?.name ?? id}</span><button className="icon-button" aria-label={'Remove ' + (players[id]?.name ?? id)} onClick={() => toggleWatch(id)}><X size={16} /></button></li>)}</ul> : <p className="muted">Star a player on their card to save them here.</p>}
    </Modal>}
  </>;
}

type Credentials = { code: string; token: string };
const sessionKey = 'auctionhub-session';
const invite = new URL(location.href).searchParams.get('room')?.toUpperCase() ?? '';
function existingSession(): Credentials | undefined {
  try {
    const session = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null') as Credentials | null;
    return session && (!invite || invite === session.code) ? session : undefined;
  } catch { return undefined; }
}

function App() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [credentials, setCredentials] = useState<Credentials | undefined>(existingSession);
  const [room, setRoom] = useState<Room>();
  const [roster, setRoster] = useState<Player[]>([]);
  const [connected, setConnected] = useState(false);
  const [connectionError, setConnectionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const playerIndex = useMemo(() => Object.fromEntries(roster.map((player) => [player.id, player])), [roster]);
  function receive(next: Room) {
    setRoom((current) => {
      if (!current || current.code !== next.code) return next;
      const newer = next.sequence > current.sequence
        || (next.sequence === current.sequence && next.serverNow >= current.serverNow);
      return newer ? next : current;
    });
  }

  useEffect(() => {
    api<Catalog>('catalog').then(setCatalog).catch((problem: Error) => setError(problem.message));
  }, []);
  useEffect(() => {
    if (!credentials) return;
    const controller = new AbortController();
    let retry: number | undefined;
    let delay = 1000;
    const rootPath = 'rooms/' + credentials.code;
    let rosterLoaded = false;
    let rosterLoading = false;
    function loadRoster() {
      if (rosterLoaded || rosterLoading) return;
      rosterLoading = true;
      void api<Player[]>(rootPath + '/players', undefined, credentials!.token)
        .then((catalogPlayers) => {
          if (controller.signal.aborted) return;
          rosterLoaded = true;
          setRoster(catalogPlayers);
        })
        .catch(() => { /* The next room snapshot retries the player list. */ })
        .finally(() => { rosterLoading = false; });
    }
    loadRoster();

    async function listen() {
      try {
        const delivery = await watchRoom(credentials!, controller.signal, (state) => {
          if (controller.signal.aborted) return;
          receive(state);
          setConnected(true);
          setConnectionError('');
          loadRoster();
          delay = 1000;
        });
        if (delivery === 'poll') {
          if (!controller.signal.aborted) retry = window.setTimeout(() => void listen(), 950);
          return;
        }
      } catch (problem) {
        if (controller.signal.aborted) return;
        if (problem instanceof RoomConnectionError) {
          delay = Math.max(delay, problem.retryAfterMs);
          setConnectionError(problem.message);
        }
      }
      if (controller.signal.aborted) return;
      setConnected(false);
      retry = window.setTimeout(() => void listen(), delay + Math.random() * 300);
      delay = Math.min(30_000, delay * 2);
    }
    void listen();
    return () => { controller.abort(); window.clearTimeout(retry); };
  }, [credentials]);

  async function enter(path: string, body: unknown) {
    setBusy(true);
    setError('');
    try {
      const saved = existingSession();
      const useExisting = saved && path === 'rooms/' + saved.code + '/join';
      const session = useExisting
        ? await api<Room>('rooms/' + saved.code, undefined, saved.token)
          .then((state) => ({ ...saved, room: state }))
          .catch(() => api<RoomSession>(path, body))
        : await api<RoomSession>(path, body);
      const next = { code: session.code, token: session.token };
      sessionStorage.setItem(sessionKey, JSON.stringify(next));
      const url = new URL(location.href);
      url.searchParams.set('room', session.code);
      history.replaceState(null, '', url);
      setCredentials(next);
      receive(session.room);
    } catch (problem) { setError((problem as Error).message); }
    finally { setBusy(false); }
  }
  function leave() {
    const url = new URL(location.href);
    url.searchParams.delete('room');
    history.replaceState(null, '', url);
    setCredentials(undefined);
    setConnected(false);
    setConnectionError('');
    setRoom(undefined);
    setRoster([]);
    setError('');
  }
  async function send(command: Command) {
    if (!credentials) return;
    setBusy(true);
    setError('');
    try {
      receive(await api<Room>('rooms/' + credentials.code + '/commands', { ...command, id: commandId() }, credentials.token));
    } catch (problem) { setError((problem as Error).message); }
    finally { setBusy(false); }
  }

  if (credentials && room) return <AuctionRoom key={room.code} room={room} players={playerIndex} token={credentials.token}
    connection={connected} leave={leave} send={send} error={error || connectionError} busy={busy || !connected} />;
  if (credentials) return <main className="layout loading"><Brand leave={leave} /><p role="status">{error || connectionError || 'Connecting to the auction room…'}</p><button className="secondary" onClick={leave}>Room setup</button></main>;
  return <Home catalog={catalog} invite={new URL(location.href).searchParams.get('room')?.toUpperCase() ?? ''} enter={enter} error={error} busy={busy} />;
}

createRoot(document.getElementById('root')!).render(<App />);
