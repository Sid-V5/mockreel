import { detectBeats, type BeatGrid } from './beats';

export const MUSIC_RATE = 48000;
export type MusicSync = 'off' | 'beat' | 'bar';
export interface Song {
  buffer: AudioBuffer;
  grid: BeatGrid;
}
export interface MusicTrack {
  buffer: AudioBuffer;
  start?: number;
  volume?: number;
}

export async function decodeSong(bytes: ArrayBuffer): Promise<Song> {
  const decoder = new OfflineAudioContext(2, 1, MUSIC_RATE);
  let buffer: AudioBuffer;
  try {
    buffer = await decoder.decodeAudioData(bytes);
  } catch {
    throw new Error('Could not decode this music file. Try WAV, MP3, M4A, Ogg or FLAC.');
  }
  return { buffer, grid: detectBeats(buffer) };
}

export function songStart(song: Song, start: number, auto: boolean) {
  if (!(start >= 0 && start < song.buffer.duration)) throw new Error('Music start must be before the end of the song.');
  if (!auto) return start;
  const next = song.grid.downbeats.find(t => t >= start);
  if (next === undefined) throw new Error('No downbeat remains after this music start.');
  return next;
}

interface TimingScene {
  duration: number;
  focus: readonly { at: number }[];
}

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(n, high));

/** Search at most eight layers of beat positions. Keep the cheapest route to each frame. */
export function musicTiming(scenes: readonly TimingScene[], fps: number, grid: BeatGrid, start: number,
  sync: MusicSync, min = 1, max = 60): number[] {
  if (sync === 'off') return scenes.map(s => s.duration);
  const ticks = scenes.length === 1 || sync === 'bar' ? grid.downbeats : grid.beats;

  const limit = Math.floor(max * fps);
  const marks = [...new Set(ticks.filter(t => t > start && t <= start + max * scenes.length)
    .map(t => Math.round((t - start) * fps)))];
  const targets = scenes.map(s => s.duration * fps);
  const minimum = scenes.map(s => Math.max(Math.ceil(min * fps), ...s.focus.map(z => Math.floor(z.at * fps) + 1)));
  if (minimum.some(n => n > limit)) throw new Error('A focus point is too close to the scene limit for this frame rate.');
  if (scenes.length === 1) {
    const valid = marks.filter(f => f >= minimum[0] && f <= limit);
    const nearest = valid.reduce((a, b) => Math.abs(a - targets[0]) <= Math.abs(b - targets[0]) ? a : b, Infinity);
    return [Number.isFinite(nearest) ? nearest / fps : clamp(Math.round(targets[0]), minimum[0], limit) / fps];
  }
  type Path = { end: number; missed: number; error: number; lengths: number[] };
  let paths: Path[] = [{ end: 0, missed: 0, error: 0, lengths: [] }];
  let target = 0;
  for (let i = 0; i < scenes.length - 1; i++) {
    target += targets[i];
    const next = new Map<number, Path>();
    for (const path of paths) {
      const lo = path.end + minimum[i], hi = path.end + limit;
      const candidates = marks.filter(f => f >= lo && f <= hi);
      // The music can end before the picture. Preserve feasible scene lengths in silence.
      const fallback = clamp(Math.round(target), lo, hi);
      for (const end of [...candidates, fallback]) {
        const missed = path.missed + Number(end === fallback && !candidates.includes(end));
        const error = path.error + (end - target) ** 2;
        const old = next.get(end);
        if (!old || missed < old.missed || (missed === old.missed && error < old.error)) {
          next.set(end, { end, missed, error, lengths: [...path.lengths, (end - path.end) / fps] });
        }
      }
    }
    paths = [...next.values()];
  }
  target += targets[targets.length - 1];
  const lastMin = minimum[minimum.length - 1];
  const last = (p: Path) => clamp(Math.round(target - p.end), lastMin, limit);
  const totalError = (p: Path) => Math.abs(p.end + last(p) - target);
  paths.sort((a, b) => a.missed - b.missed || totalError(a) - totalError(b) || a.error - b.error);
  return [...paths[0].lengths, last(paths[0]) / fps];
}

/** Mix one exact frame span. Web Audio downmixes surround and pads a short excerpt with silence. */
export async function mixMusic({ buffer, start = 0, volume = 1 }: MusicTrack, seconds: number) {
  if (!(start >= 0 && start < buffer.duration)) throw new Error('Music start must be before the end of the song.');
  if (!(volume >= 0 && volume <= 1)) throw new Error('Music volume must be between 0 and 1.');
  const ctx = new OfflineAudioContext(Math.min(2, buffer.numberOfChannels), Math.max(1, Math.round(seconds * MUSIC_RATE)), MUSIC_RATE);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const gain = ctx.createGain();
  const end = Math.min(seconds, buffer.duration - start);
  const fadeOut = Math.min(1.5, start ? end * 0.8 : end);
  const fadeIn = start ? Math.min(0.3, end - fadeOut) : 0;
  gain.gain.setValueAtTime(fadeIn ? 0 : volume, 0);
  if (fadeIn) gain.gain.linearRampToValueAtTime(volume, fadeIn);
  gain.gain.setValueAtTime(volume, end - fadeOut);
  gain.gain.linearRampToValueAtTime(0, end);
  source.connect(gain).connect(ctx.destination);
  source.start(0, start);
  return ctx.startRendering();
}
