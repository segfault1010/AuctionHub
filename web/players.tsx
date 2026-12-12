import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, ImageOff, Search } from 'lucide-react';
import { ThemeSwitch } from './theme';
import { api, money, type Player, type StatLine } from './room';

export function playerDirectoryUrl(room?: string) {
  const url = new URLSearchParams({ players: '1' });
  if (room) url.set('room', room);
  return '?' + url.toString();
}

function initials(name: string) {
  const names = name.trim().split(/\s+/);
  return (names[0]?.[0] ?? '') + (names.length > 1 ? names.at(-1)?.[0] ?? '' : '');
}

export const PlayerPortrait = memo(function PlayerPortrait({ player, compact = false }: { player: Player; compact?: boolean }) {
  const portrait = player.jerseyPortrait;
  const [failedPhotos, setFailedPhotos] = useState<string[]>([]);
  const [loadedPhoto, setLoadedPhoto] = useState<string>();
  const jersey = portrait && !failedPhotos.includes(portrait.photo) ? portrait : undefined;
  const fallback = player.photo && !failedPhotos.includes(player.photo) ? player.photo : undefined;
  const photo = jersey?.photo ?? fallback;
  const ready = Boolean(photo && loadedPhoto === photo);
  const credit = player.photoCredit;
  return <figure className={'player-portrait' + (jersey ? ' jersey-portrait' : '') + (compact ? ' compact-portrait' : '')}>
    {!ready && <div className="portrait-placeholder" aria-hidden={compact || undefined}>
      <b>{initials(player.name)}</b>
      {!compact && <small><ImageOff size={12} />{photo ? 'Loading portrait' : 'Photo unavailable'}</small>}
    </div>}
    {photo && <img key={photo} src={photo} alt={compact ? '' : jersey ? player.name + ' in the ' + jersey.team + ' jersey' : player.name}
      loading={compact ? 'lazy' : 'eager'} fetchPriority={compact ? 'low' : 'high'} decoding="async" hidden={!ready}
      onLoad={() => setLoadedPhoto(photo)} onError={() => setFailedPhotos((failed) => [...failed, photo])} />}
    {!compact && ready && jersey && <figcaption>
      <a href={jersey.source} target="_blank" rel="noreferrer">{jersey.team} · IPL {jersey.season}</a>
    </figcaption>}
    {!compact && ready && !jersey && credit && <figcaption>
      <a href={credit.source ?? credit.url} target="_blank" rel="noreferrer">{credit.artist ?? 'Photo credit'}</a>
      {credit.license && <> · <a href={credit.licenseUrl} target="_blank" rel="noreferrer">{credit.license}</a></>}
      {photo?.startsWith('/portraits/') && ' · Resized'}
    </figcaption>}
  </figure>;
});

function careerOf(player: Player): StatLine | undefined {
  const stats = player.stats;
  if (!stats) return undefined;
  if ('ipl' in stats || 'domestic' in stats) return stats.ipl ?? stats.domestic;
  return 'format' in stats ? stats : undefined;
}

function entriesFor(player: Player) {
  return [careerOf(player), ...player.additionalStats ?? []].filter((entry): entry is StatLine => Boolean(entry?.format));
}

function Numbers({ entry }: { entry: StatLine }) {
  const average = entry.dismissals && entry.runs != null ? Number((entry.runs / entry.dismissals).toFixed(2)) : null;
  const values = [
    ['Matches', entry.matches],
    ['Runs', entry.runs],
    ['Wickets', entry.wickets],
    ['Batting avg.', average],
    ['Strike rate', entry.strikeRate],
    ['Economy', entry.economy],
  ] as const;
  const to = entry.to && new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(entry.to));
  return <>
    <dl className="stat-numbers">{values.map(([label, value]) => <div key={label}>
      <dt>{label}</dt><dd>{value == null ? '—' : value.toLocaleString('en-IN')}</dd>
    </div>)}</dl>
    <div className="record-source">
      <span>{entry.competition}{to ? ' · Through ' + to : ''}</span>
      {entry.source && <a href={entry.source} target="_blank" rel="noreferrer">Match data</a>}
    </div>
  </>;
}

export function PlayerCard({ player, children }: { player: Player; children?: ReactNode }) {
  const [record, setRecord] = useState(0);
  const career = entriesFor(player);
  const records = player.form ? [...career, player.form] : career;
  const active = records[record] ?? records[0];
  const playerId = 'player-record-' + player.id;
  const facts = [
    ['Batting', player.battingHand === 'RHB' ? 'Right-handed' : player.battingHand === 'LHB' ? 'Left-handed' : player.battingHand],
    ['Bowling', player.bowlingStyle?.replace(/^RIGHT ARM/i, 'Right-arm').replace(/^LEFT ARM/i, 'Left-arm')],
    ['Association', player.association],
    ['IPL appearances', player.publishedIpl?.career ?? (player.iplMatches || undefined)],
    ['Previous IPL season', player.publishedIpl?.previousSeason == null ? undefined
      : player.publishedIpl.previousSeason + (player.publishedIpl.previousSeason === 1 ? ' match' : ' matches')],
    ['Retained fee', player.contract && money(player.contract)],
  ] as const;
  return <div className="player-dossier">
    <div className="dossier-head">
      <PlayerPortrait key={player.id} player={player} />
      <div className="dossier-identity">
        <span className="player-role">{player.role}</span>
        <h2>{player.name}</h2>
        <p>{player.country} <span>·</span> {player.capped ? 'Capped' : 'Uncapped'}{player.formerTeam && <> <span>·</span> {player.formerTeam.toUpperCase()}</>}</p>
        <dl className="player-facts">{facts.filter(([, value]) => value != null && value !== '').map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </div>
    </div>
    {children}
    <section className="dossier-record" aria-label="Performance records">
      <div className="record-heading">
        <h3>Match record</h3>
        {records.length > 1 ? <label htmlFor={playerId}>
          <span className="visually-hidden">Stat format</span>
          <select id={playerId} value={record} onChange={(event) => setRecord(Number(event.target.value))}>
            {records.map((entry, index) => <option value={index} key={entry.format ?? index}>{entry.format}</option>)}
          </select>
        </label> : active && <span>{active.format}</span>}
      </div>
      {active ? <Numbers entry={active} /> : <p className="no-record">Career figures are unavailable in the covered match archives.</p>}
    </section>
  </div>;
}

export function PlayerDirectory() {
  const [catalog, setCatalog] = useState<{ players: Player[]; catalogAsOf: string }>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('');
  const [selected, select] = useState('');
  const [limit, setLimit] = useState(24);
  const [attempt, retry] = useState(0);
  const returnRoom = new URLSearchParams(location.search).get('room');
  const back = returnRoom ? '?room=' + encodeURIComponent(returnRoom) : './';

  useEffect(() => {
    let active = true;
    api<{ players: Player[]; catalogAsOf: string }>('catalog/players').then((data) => {
      if (active) { setCatalog(data); setError(''); }
    }).catch((problem: Error) => { if (active) setError(problem.message); });
    return () => { active = false; };
  }, [attempt]);

  const filtered = useMemo(() => {
    const word = query.trim().toLowerCase();
    return (catalog?.players ?? []).filter((player) => (!role || player.role === role)
      && [player.name, player.country, player.formerTeam, player.association].some((entry) => entry?.toLowerCase().includes(word) || !word));
  }, [catalog, query, role]);
  const focused = filtered.find((player) => player.id === selected) ?? filtered[0];
  const available = catalog?.players ?? [];
  return <>
    <header className="top"><div className="nav layout">
      <a className="brand" href={back} aria-label="AuctionHub home"><span className="brand-mark">AH</span><span>AuctionHub</span></a>
      <div className="header-actions"><ThemeSwitch /><a className="secondary directory-back" href={back}><ArrowLeft size={16} /> {returnRoom ? 'Back to room' : 'Auction setup'}</a></div>
    </div></header>
    <main className="layout directory">
      <header className="directory-heading">
        <div className="intro-top">IPL 2027 roster</div>
        <h1>Player directory</h1>
        {catalog && <p>{available.length} profiles · {available.filter((player) => player.jerseyPortrait || player.photo).length} with photos · <time dateTime={catalog.catalogAsOf}>{catalog.catalogAsOf}</time> roster</p>}
      </header>
      {error && <div className="error" role="alert">{error} <button className="secondary" onClick={() => { setError(''); retry(attempt + 1); }}>Retry</button></div>}
      {!catalog && !error && <p role="status" className="muted">Loading player profiles…</p>}
      {catalog && <div className="directory-grid">
        <section className="panel directory-list" aria-label="Players">
          <div className="directory-filters">
            <label className="search"><Search size={16} /><input aria-label="Search players" placeholder="Name, country or team" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(24); }} /></label>
            <label><span className="visually-hidden">Player role</span><select value={role} onChange={(event) => { setRole(event.target.value); setLimit(24); }}>
              <option value="">All roles</option>{[...new Set(available.map((player) => player.role))].sort().map((name) => <option key={name}>{name}</option>)}
            </select></label>
          </div>
          <div className="directory-count">{filtered.length} {filtered.length === 1 ? 'player' : 'players'}</div>
          <ul>
            {filtered.slice(0, limit).map((player) => <li key={player.id}>
              <button className="directory-player" aria-current={focused?.id === player.id ? 'true' : undefined} onClick={() => {
                select(player.id);
                if (matchMedia('(max-width: 740px)').matches) document.getElementById('directory-profile')?.scrollIntoView({ block: 'start' });
              }}>
                <PlayerPortrait player={player} compact />
                <span><b>{player.name}</b><small>{player.role} · {player.country}</small></span>
                <ChevronRight size={16} />
              </button>
            </li>)}
          </ul>
          {!filtered.length && <p className="directory-count">No matching players.</p>}
          {limit < filtered.length && <button className="quiet directory-more" onClick={() => setLimit(limit + 24)}>Show 24 more</button>}
        </section>
        {focused && <section id="directory-profile" className="panel directory-profile" aria-label="Player profile"><PlayerCard key={focused.id} player={focused} /></section>}
      </div>}
      <footer className="site-footer directory-footer"><span>Player photographs are credited on individual profiles.</span><a href="https://cricsheet.org/coverage/">Match archive coverage</a></footer>
    </main>
  </>;
}
