import { mixMusic, type MusicTrack, type Song } from './engine/music';

/** One sample-clock loop avoids accumulating animation-frame or scene-switch latency. */
export class MusicPreview {
  private context?: AudioContext;
  private source?: AudioBufferSourceNode;
  private mixed?: Promise<AudioBuffer>;
  private epoch = 0;
  private revision = 0;

  async play(track: MusicTrack, duration: number, position: number) {
    this.stop();
    const revision = this.revision;
    const ctx = this.context ??= new AudioContext();
    this.mixed ??= mixMusic(track, duration);
    const [buffer] = await Promise.all([this.mixed, ctx.resume()]);
    if (this.revision !== revision) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(ctx.destination);
    const when = ctx.currentTime;
    source.start(when, position);
    this.epoch = when - position;
    this.source = source;
  }

  get position() {
    return this.source ? (this.context!.currentTime - this.epoch) % this.source.buffer!.duration : 0;
  }

  get running() { return !!this.source; }

  stop() {
    this.revision++;
    this.source?.stop();
    this.source?.disconnect();
    this.source = undefined;
  }

  invalidate() {
    this.stop();
    this.mixed = undefined;
  }

  release() {
    this.invalidate();
    void this.context?.close();
    this.context = undefined;
  }
}

/** Cache display peaks once so dragging the offset only repaints a few hundred columns. */
export function waveformPeaks(buffer: AudioBuffer, columns: number) {
  const peaks = new Float32Array(columns);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const pcm = buffer.getChannelData(ch);
    for (let x = 0; x < columns; x++) {
      const end = Math.floor((x + 1) * pcm.length / columns);
      let peak = peaks[x];
      for (let j = Math.floor(x * pcm.length / columns); j < end; j += 4) peak = Math.max(peak, Math.abs(pcm[j]));
      peaks[x] = peak;
    }
  }
  return peaks;
}

export function drawWaveform(canvas: HTMLCanvasElement, song: Song, peaks: Float32Array, start: number, duration: number) {
  const ctx = canvas.getContext('2d')!;
  const { width, height } = canvas;
  const theme = getComputedStyle(canvas);
  const ink = (name: string) => theme.getPropertyValue(name).trim();
  const inRange = ink('--text');
  const outside = ink('--control-line');
  const scale = width / song.buffer.duration;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = ink('--raised');
  ctx.fillRect(start * scale, 0, duration * scale, height);
  const mid = height * 0.42;
  for (let x = 0; x < peaks.length; x++) {
    const h = Math.max(1, mid * peaks[x]);
    ctx.fillStyle = x >= start * scale && x < (start + duration) * scale ? inRange : outside;
    ctx.fillRect(x, mid - h, 1, 2 * h);
  }
  ctx.fillStyle = outside;
  for (const t of song.grid.beats) ctx.fillRect(Math.floor(t * scale), height - 6, 1, 6);
  ctx.fillStyle = ink('--text-2');
  for (const t of song.grid.downbeats) ctx.fillRect(Math.floor(t * scale), height - 12, 2, 12);
  ctx.fillStyle = ink('--white');
  ctx.fillRect(Math.min(width - 2, Math.floor(start * scale)), 0, 2, height);
}
