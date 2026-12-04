import type { Stage } from './stage';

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

/**
 * Renders every frame deterministically and encodes it on-device with
 * WebCodecs (hardware encoder when the browser has one). Mediabunny handles
 * encoder backpressure and muxing; nothing is uploaded anywhere.
 */
export async function exportVideo(stage: Stage, opts: ExportOptions): Promise<Blob> {
  if (!canExportInBrowser()) {
    throw new Error('This browser can’t encode video. Use a current Chrome, Edge, Safari or Firefox, or the CLI.');
  }
  const mb = await import('mediabunny');
  const { width, height, fps, duration } = opts;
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
  await output.start();

  const total = Math.max(1, Math.round(duration * fps));
  await stage.beginExport(fps, duration);
  let lastYield = performance.now();
  try {
    for (let i = 0; i < total; i++) {
      if (performance.now() - lastYield > 24) {
        await yieldToBrowser();
        lastYield = performance.now();
      }
      if (opts.signal?.aborted) {
        await output.cancel();
        throw new DOMException('Export cancelled', 'AbortError');
      }
      await stage.renderExact(i / fps);
      if (alpha) ctx.clearRect(0, 0, width, height);
      else {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, width, height);
      }
      stage.composite(ctx);
      await video.add(i / fps, 1 / fps);
      opts.onProgress?.(i + 1, total);
    }
  } finally {
    stage.endExport();
  }
  await output.finalize();
  return new Blob([output.target.buffer!], { type: format === 'mp4' ? 'video/mp4' : 'video/webm' });
}

/** The frame at time t as a PNG (keeps transparency). */
export async function exportPng(stage: Stage, t: number, width: number, height: number, samples = stage.samples): Promise<Blob> {
  await stage.renderExact(t, samples);
  const comp = document.createElement('canvas');
  comp.width = width;
  comp.height = height;
  stage.composite(comp.getContext('2d')!);
  return new Promise((res, rej) => comp.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the PNG.'))), 'image/png'));
}
