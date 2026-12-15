export type Format = 'mega' | 'mini';
export type Settings = { timed: boolean; openSeconds: number; bidSeconds: number; rtmSeconds: number };
export type StatLine = { format?: string; competition?: string; from?: string; to?: string; matches?: number; runs?: number; dismissals?: number; wickets?: number; strikeRate?: number | null; economy?: number | null; source?: string };
export type Player = {
  id: string; name: string; country: string; overseas: boolean; role: string; capped: boolean;
  reserve: number; set: string; formerTeam?: string; photo?: string;
  jerseyPortrait?: { photo: string; team: string; season: number; source: string };
  photoCredit?: { artist?: string; licenseUrl?: string; license?: string; url?: string; source?: string };
  battingHand?: string; bowlingStyle?: string; association?: string; contract?: number;
  publishedIpl?: { career: number; previousSeason: number };
  form?: StatLine; additionalStats?: StatLine[];
  iplMatches?: number; stats?: StatLine | { ipl?: StatLine; domestic?: StatLine }; withdrawn?: boolean;
};
export type Franchise = { id: string; name: string; color: string; purse: number; roster: string[] };
export type Squad = Franchise & { managerId: string | null; priorRoster: string[]; retained: string[]; rtmLeft: number };
export type Member = { id: string; name: string; connected: boolean };
export type Bid = { teamId: string; amount: number; kind: string; at: number; submitted?: boolean };
export type Sale = { lotId: string; playerId: string; teamId: string | null; amount: number; rtm: boolean; bids: Bid[]; sealedPremium: number; playerFee: number; welfarePremium: number };
export type Lot = {
  id: string; playerId: string; stage: 'open' | 'rtmOffer' | 'rtmRaise' | 'rtmMatch' | 'sealed' | 'sold' | 'unsold';
  set: string; revision: number; price: number; nextBid: number | null; leaderId: string | null;
  formerTeamId: string | null; tieAvailable: boolean; sealedTeamIds?: string[]; sealedSubmitted?: string[];
  bids: Bid[];
};
export type Lineup = { xi: string[]; impact: { in: string; out: string } | null };
type Standing = { teamId: string; titleProbability: number; titleInterval: number[]; meanPoints: number; highlights: string[] };
type BuiltInResult = { seed: number; iterations: number; modelVersion: string; winnerIds: string[]; standings: Standing[] };
type GeminiResult = { modelVersion: string; winnerIds: string[]; standings: {
  teamId: string; score: number; strength: string; weakness: string;
}[] };
export type SimulationMode = 'builtin' | 'gemini';
type Simulation = { status: 'running' | 'failed' | 'complete'; seed: number; error?: string } & (
  | { mode?: 'builtin'; result?: BuiltInResult }
  | { mode: 'gemini'; result?: GeminiResult }
);
export type ChatMessage = {
  id: number; senderId: string; name: string; teamId: string | null; host: boolean; at: number; text: string;
};
export type Room = {
  messages?: ChatMessage[];
  code: string; mode: Format; hostId: string; me: string; hostOnline: boolean; standbyHostId?: string;
  phase: 'lobby' | 'live' | 'nominations' | 'finished'; sequence: number; serverNow: number;
  catalogAsOf: string; settings: Settings; teams: Squad[]; members: Member[]; lot: Lot | null;
  results: Sale[]; deadline: number | null; paused: boolean; pausedRemainingMs: number | null;
  timerSpanMs?: number | null;
  pool: string[]; nominationPool: string[]; nominations: Record<string, string[]>;
  nextSet?: string | null;
  rtm?: { reason: string | null } | null;
  bidRestrictions?: Record<string, { bid: string | null; match: string | null }>;
  upcomingSets?: { name: string; count: number; skipped: boolean; playerIds: string[] }[];
  upcomingAccelerated?: string[];
  geminiAvailable?: boolean;
  simulation?: Simulation; lineups: Record<string, Lineup>; readyTeams: string[];
};
export type RoomSession = { token: string; code: string; room: Room };
export type Command = { type: string; [key: string]: unknown };
export type Send = (command: Command) => Promise<void>;

export class RoomApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export async function api<T>(path: string, body?: unknown, token?: string): Promise<T> {
  const headers = new Headers();
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST', headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new RoomApiError(data.error ?? 'The request could not be completed.', response.status);
  return data as T;
}

export class RoomConnectionError extends Error {
  constructor(message: string, public retryAfterMs: number) { super(message); }
}

export async function watchRoom(
  credentials: { code: string; token: string },
  signal: AbortSignal,
  receive: (room: Room) => void,
  version?: string,
) {
  const initialResponse = new AbortController();
  const networkSignal = AbortSignal.any([signal, initialResponse.signal]);
  const timer = window.setTimeout(() => initialResponse.abort(), 15_000);
  let response: Response;
  try {
    response = await fetch('/api/rooms/' + credentials.code + '/events', {
      headers: { Authorization: 'Bearer ' + credentials.token, ...(version ? { 'X-AuctionHub-Version': version } : {}) },
      signal: networkSignal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      const seconds = Number(response.headers.get('retry-after'));
      throw new RoomConnectionError(data?.error ?? 'Lost the live connection.', Number.isFinite(seconds) ? seconds * 1000 : 0);
    }
    const nextVersion = response.headers.get('X-AuctionHub-Version') ?? undefined;
    if (response.status === 204) return { delivery: 'poll', version: nextVersion } as const;
    if (!response.body) throw new Error('Lost the live connection.');
    if (response.headers.get('content-type')?.includes('application/json')) {
      receive(await response.json() as Room);
      return { delivery: 'poll', version: nextVersion } as const;
    }
  } finally {
    window.clearTimeout(timer);
  }
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
    buffer += chunk;
    let end = buffer.indexOf('\n\n');
    while (end !== -1) {
      const data = buffer.slice(0, end).split('\n').find((line) => line.startsWith('data: '));
      if (data) receive(JSON.parse(data.slice(6)) as Room);
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf('\n\n');
    }
  }
  return { delivery: 'stream' } as const;
}

const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 0 });
export function money(value: number) {
  return value >= 10_000_000 ? '₹' + inr.format(value / 10_000_000) + ' Cr' : '₹' + inr.format(value / 100_000) + ' L';
}

export function commandId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
