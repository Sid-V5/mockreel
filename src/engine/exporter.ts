import { getBackdrop } from './backdrops';
import type { ScreenSource } from './media';
import type { Stage, StageConfig } from './stage';

export type VideoFormat = 'mp4' | 'webm';

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  duration: number;
  format?: VideoFormat;
  /** Keep the alpha channel (WebM/VP9 only). */
  alpha?: boolean;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export type ReelTransition = 'cut' | 'dip';

export interface ReelScene {
  config: StageConfig;
  /** The stage owns the source once loaded. Null uses the built-in demo. */
  loadSource: () => Promise<ScreenSource | null>;
}

type FrameOptions = Pick<ExportOptions, 'fps' | 'onProgress' | 'signal'>;
type FrameWriter = (timestamp: number, duration: number) => Promise<void>;
type ReelFrameOptions = FrameOptions & { transition?: ReelTransition };
type ReelExportOptions = Omit<ExportOptions, 'duration'> & { transition?: ReelTransition };

/**
 * Give the browser a chance to paint and handle input. A message-channel task
 * (or scheduler.yield) is not throttled like setTimeout in background tabs, so
 * exports keep full speed when the user switches away.
 */
function yieldToBrowser(): Promise<void> {
  const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (s?.yield) return s.yield();
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });
}

export function canExportInBrowser() {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
}

/**
 * Constant quality, not a bitrate target: hardware encoders undershoot a variable bitrate on the
 * studio's smooth dark gradients, which then band and block. H.264 at QP 15 holds them; the bitrate
 * (0.16 bits per pixel, about 20 Mbps at 1080p60) is the fallback where quantizer mode is missing.
 */
function videoQuality(mb: typeof import('mediabunny'), codec: 'avc' | 'vp9', width: number, height: number, fps: number) {
  const bitrate = Math.min(120e6, Math.max(6e6, Math.round(width * height * fps * 0.16)));
  return new mb.Quality(codec === 'avc' ? { quantizer: 15, bitrate } : { bitrate, bitrateMode: 'variable' });
}

const support = new Map<string, Promise<boolean>>();

/** Whether this browser can encode the requested video. Probing wakes the hardware encoder, so answers are kept. */
export function supportsVideo(format: VideoFormat, width: number, height: number, fps: number, alpha = false) {
  if (!canExportInBrowser()) return Promise.resolve(false);
  const key = `${format}|${width}|${height}|${fps}|${alpha}`;
  let answer = support.get(key);
  if (!answer) {
    answer = import('mediabunny').then((mb) =>
      mb.canEncodeVideo(format === 'mp4' ? 'avc' : 'vp9', {
        width,
        height,
        frameRate: fps,
        quality: videoQuality(mb, format === 'mp4' ? 'avc' : 'vp9', width, height, fps),
        alpha: alpha ? 'keep' : 'discard',
      }),
    );
    answer.catch(() => support.delete(key));
    support.set(key, answer);
  }
  return answer;
}

async function encodeVideo(
  opts: Omit<ExportOptions, 'duration'>,
  render: (ctx: CanvasRenderingContext2D, alpha: boolean, writeFrame: FrameWriter) => Promise<void>,
): Promise<Blob> {
  if (!canExportInBrowser()) {
    throw new Error('This browser can’t encode video. Use a current Chrome, Edge, Safari or Firefox, or the CLI.');
  }
  const mb = await import('mediabunny');
  const { width, height, fps } = opts;
  const format = opts.format ?? 'mp4';
  const alpha = format === 'webm' && !!opts.alpha;
  const codec = format === 'mp4' ? 'avc' : 'vp9';
  const quality = videoQuality(mb, codec, width, height, fps);

  if (!(await mb.canEncodeVideo(codec, { width, height, frameRate: fps, quality, alpha: alpha ? 'keep' : 'discard' }))) {
    throw new Error(
      alpha
        ? 'This browser can’t encode transparent video. Save PNG frames, or use the CLI with --out clip.webm.'
        : `This browser can’t encode ${width}×${height} at ${fps} fps. Pick a lower resolution or frame rate.`,
    );
  }

  const comp = document.createElement('canvas');
  comp.width = width;
  comp.height = height;
  const ctx = comp.getContext('2d', { alpha })!;

  const output = new mb.Output({
    format: format === 'mp4' ? new mb.Mp4OutputFormat({ fastStart: 'in-memory' }) : new mb.WebMOutputFormat(),
    target: new mb.BufferTarget(),
  });
  const video = new mb.CanvasSource(comp, {
    codec,
    quality,
    keyFrameInterval: 2,
    latencyMode: 'quality',
    alpha: alpha ? 'keep' : 'discard',
  });
  output.addVideoTrack(video, { frameRate: fps });
  try {
    await output.start();
    await render(ctx, alpha, (t, dt) => video.add(t, dt));
    await output.finalize();
  } catch (err) {
    await output.cancel().catch(() => {});
    throw err;
  }
  return new Blob([output.target.buffer!], { type: format === 'mp4' ? 'video/mp4' : 'video/webm' });
}

const frameCount = (duration: number, fps: number) => Math.max(1, Math.round(duration * fps));
const DIP_FRAMES = 8;

/** Negative values fade in from the previous paper, positive values fade out to this one. */
export function reelDip(frame: number, count: number, incoming: boolean, outgoing: boolean) {
  const fadeIn = incoming ? Math.min(DIP_FRAMES, outgoing ? Math.ceil(count / 2) : count) : 0;
  const fadeOut = outgoing ? Math.min(DIP_FRAMES, count - fadeIn) : 0;
  if (frame < fadeIn) return frame / fadeIn - 1;
  if (frame >= count - fadeOut) return 1 - (count - 1 - frame) / fadeOut;
  return 0;
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
}

function applyDip(ctx: CanvasRenderingContext2D, alpha: boolean, color: string | null, amount: number) {
  // Erase the flattened frame so the device and titles fade together on clear paper.
  if (color === null && alpha) ctx.globalCompositeOperation = 'destination-out';
  ctx.globalAlpha = amount;
  ctx.fillStyle = color ?? '#000';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

function frameRenderer(stage: Stage, ctx: CanvasRenderingContext2D, alpha: boolean, opts: FrameOptions, writeFrame: FrameWriter) {
  const { width, height } = ctx.canvas;
  const { fps, signal, onProgress } = opts;
  let lastYield = performance.now();
  return async (duration: number, total: number, offset = 0, dipIn?: string | null, dipOut?: string | null) => {
    const count = frameCount(duration, fps);
    checkAbort(signal);
    try {
      await stage.beginExport(fps, duration);
      for (let i = 0; i < count; i++) {
        if (performance.now() - lastYield > 24) {
          await yieldToBrowser();
          lastYield = performance.now();
        }
        checkAbort(signal);
        await stage.renderExact(i / fps);
        if (alpha) ctx.clearRect(0, 0, width, height);
        else {
          ctx.fillStyle = '#000';
          ctx.fillRect(0, 0, width, height);
        }
        stage.composite(ctx);
        const dip = reelDip(i, count, dipIn !== undefined, dipOut !== undefined);
        if (dip) applyDip(ctx, alpha, (dip < 0 ? dipIn : dipOut)!, Math.abs(dip));
        await writeFrame((offset + i) / fps, 1 / fps);
        onProgress?.(offset + i + 1, total);
      }
    } finally {
      stage.endExport();
    }
    return count;
  };
}

/** Render and composite reel frames in order for either encoder. */
export async function renderReel(
  stage: Stage,
  scenes: readonly ReelScene[],
  opts: ReelFrameOptions,
  ctx: CanvasRenderingContext2D,
  alpha: boolean,
  writeFrame: FrameWriter,
): Promise<void> {
  if (scenes.length < 2 || scenes.length > 8) throw new Error('A reel needs 2 to 8 scenes.');
  const total = scenes.reduce((sum, { config }) => sum + frameCount(config.duration, opts.fps), 0);
  const render = frameRenderer(stage, ctx, alpha, opts, writeFrame);
  const dip = opts.transition === 'dip';
  let offset = 0;
  let previousColor: string | null | undefined;
  for (let i = 0; i < scenes.length; i++) {
    checkAbort(opts.signal);
    const { config, loadSource } = scenes[i];
    const color = dip ? getBackdrop(config.background).color : undefined;
    const dipIn = i > 0 && color === null ? null : previousColor;
    const dipOut = i < scenes.length - 1 ? color : undefined;
    try {
      // Older scene configs omit focus. A cut must release the outgoing scene's zooms.
      stage.configure({ ...config, focus: config.focus === undefined ? [] : config.focus });
      stage.setSource(await loadSource());
      offset += await render(config.duration, total, offset, dipIn, dipOut);
    } finally {
      stage.setSource(null);
    }
    previousColor = color;
  }
}

/** Render a single shot at exact times and encode it on-device with WebCodecs. */
export function exportVideo(stage: Stage, opts: ExportOptions): Promise<Blob> {
  return encodeVideo(opts, async (ctx, alpha, writeFrame) => {
    await frameRenderer(stage, ctx, alpha, opts, writeFrame)(opts.duration, frameCount(opts.duration, opts.fps));
  });
}

/** Encode all scenes into one continuous video track. */
export function exportReel(stage: Stage, scenes: readonly ReelScene[], opts: ReelExportOptions): Promise<Blob> {
  return encodeVideo(opts, (ctx, alpha, writeFrame) => renderReel(stage, scenes, opts, ctx, alpha, writeFrame));
}

/** The frame at time t as a PNG (keeps transparency). */
export async function exportPng(stage: Stage, t: number, width: number, height: number, samples = stage.samples, dip?: { color: string | null; amount: number }): Promise<Blob> {
  await stage.renderExact(t, samples);
  const comp = document.createElement('canvas');
  comp.width = width;
  comp.height = height;
  const ctx = comp.getContext('2d')!;
  stage.composite(ctx);
  if (dip) applyDip(ctx, true, dip.color, dip.amount);
  return new Promise((res, rej) => comp.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the PNG.'))), 'image/png'));
}
