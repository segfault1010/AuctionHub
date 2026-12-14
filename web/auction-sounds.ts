import { useEffect, useRef, useState } from 'react';
import type { Bid, Room } from './room';

type Cue = 'bid' | 'sold' | 'unsold';
const preferenceKey = 'auctionhub-sound-effects';
const bidKinds = new Set(['bid', 'tie', 'rtmRaise', 'rtmMatch']);

function newCues(previous: Room, current: Room): Cue[] {
  const cues: Cue[] = [];
  const completed = current.results.slice(previous.results.length);

  function addBidCues(lotId: string, bids: Bid[], sealedSubmitted: string[] = []) {
    const priorLot = previous.lot?.id === lotId ? previous.lot : null;
    const priorSealed = priorLot?.sealedSubmitted ?? [];
    for (const bid of bids.slice(priorLot?.bids.length ?? 0)) {
      const newSealedBid = bid.kind === 'sealedPremium'
        && (bid.submitted ?? bid.amount > 0) && !priorSealed.includes(bid.teamId);
      if (bidKinds.has(bid.kind) || newSealedBid) cues.push('bid');
    }
    for (const teamId of sealedSubmitted) {
      if (!priorSealed.includes(teamId)) cues.push('bid');
    }
  }

  for (const result of completed) {
    addBidCues(result.lotId, result.bids);
    cues.push(result.teamId ? 'sold' : 'unsold');
  }
  const lot = current.lot;
  if (lot && lot.id !== completed.at(-1)?.lotId) addBidCues(lot.id, lot.bids, lot.sealedSubmitted);
  return cues;
}

const tone = (frequency: number, time: number) => Math.sin(2 * Math.PI * frequency * time);
const sounds: Record<Cue, { duration: number; sample: (time: number) => number }> = {
  bid: {
    duration: .12,
    sample: time => .24 * (tone(760, time) + .24 * tone(1520, time)) * Math.exp(-40 * time),
  },
  sold: {
    duration: .26,
    sample: time => (
      .52 * tone(172, time) * Math.exp(-29 * time)
      + .26 * tone(570, time) * Math.exp(-62 * time)
      + .30 * (2 * Math.random() - 1) * Math.exp(-120 * time)
    ),
  },
  unsold: {
    duration: .32,
    sample: time => {
      const second = time - .115;
      return .24 * tone(395, time) * Math.exp(-36 * time)
        + (second < 0 ? 0 : .21 * tone(280, second) * Math.min(1, second * 500) * Math.exp(-25 * second));
    },
  },
};

function makeBuffer(context: AudioContext, cue: Cue) {
  const { duration, sample } = sounds[cue];
  const buffer = context.createBuffer(1, Math.ceil(duration * context.sampleRate), context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) {
    const time = i / context.sampleRate;
    const envelope = Math.min(1, time * 550, (duration - time) * 100);
    data[i] = sample(time) * envelope;
  }
  return buffer;
}

function soundEnabled() {
  try {
    return localStorage.getItem(preferenceKey) === 'on';
  } catch {
    return false;
  }
}

export function useAuctionSounds(room: Room) {
  const [enabled, setEnabled] = useState(soundEnabled);
  const previousRoom = useRef(room);
  const audio = useRef<AudioContext | null>(null);
  const buffers = useRef<Partial<Record<Cue, AudioBuffer>>>({});
  const nextSoundAt = useRef(0);
  const available = typeof AudioContext !== 'undefined';

  function unlock() {
    if (!available) return;
    try {
      const context = audio.current ?? (audio.current = new AudioContext());
      if (context.state !== 'running') void context.resume().catch(() => {});
    } catch {
      // Sound is optional if the browser or device cannot start audio.
    }
  }

  function stop() {
    const context = audio.current;
    audio.current = null;
    buffers.current = {};
    nextSoundAt.current = 0;
    if (context) void context.close().catch(() => {});
  }

  useEffect(() => {
    if (!enabled) return;
    // A saved preference still needs a user gesture after a page reload.
    window.addEventListener('click', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });
    return () => {
      window.removeEventListener('click', unlock, { capture: true });
      window.removeEventListener('keydown', unlock, { capture: true });
      stop();
    };
  }, [enabled, available]);

  useEffect(() => {
    const previous = previousRoom.current;
    previousRoom.current = room;
    const context = audio.current;
    if (!enabled || context?.state !== 'running' || previous.code !== room.code) return;
    for (const cue of newCues(previous, room)) {
      const source = context.createBufferSource();
      const buffer = buffers.current[cue] ?? (buffers.current[cue] = makeBuffer(context, cue));
      source.buffer = buffer;
      source.connect(context.destination);
      const at = Math.max(context.currentTime, nextSoundAt.current);
      source.start(at);
      nextSoundAt.current = at + buffer.duration + .025;
    }
  }, [enabled, room]);

  function toggle() {
    const next = !enabled;
    try {
      localStorage.setItem(preferenceKey, next ? 'on' : 'off');
    } catch {
      // The current room still uses the chosen setting when storage is disabled.
    }
    if (next) unlock();
    else stop();
    setEnabled(next);
  }

  return { enabled, available, toggle };
}
