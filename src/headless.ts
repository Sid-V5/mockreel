// Headless API used by the CLI (`?headless`). Playwright drives these calls.
import { exportVideo, supportsVideo, type VideoFormat } from './engine/exporter';
import { FramesSource, ImageSource, VideoSource } from './engine/media';
import { PRESETS } from './engine/presets';
import { Stage, type StageConfig } from './engine/stage';

export interface HeadlessApi {
  ready: true;
  presets: { id: string; name: string; blurb: string; duration: number }[];
  /** `samples` sub-frames per frame give motion blur and depth of field (1: sharp); `fps` times the shutter. */
  setup(cfg: Partial<StageConfig> & { width: number; height: number; samples?: number; fps?: number }): void;
  loadFrames(base: string, count: number, fps: number, ext: string): Promise<{ aspect: number; duration: number }>;
  loadImage(url: string): Promise<void>;
  loadVideo(url: string): Promise<{ duration: number; width: number; height: number }>;
  /** Render time t and return the frame as base64 (png keeps alpha). */
  frame(t: number, format: 'png' | 'jpeg'): Promise<string>;
  /** Whether the in-page encoder can produce this format at the current size. */
  canEncode(format: VideoFormat, fps: number, alpha: boolean): Promise<boolean>;
  /**
   * Render and encode the whole clip in the page (WebCodecs, hardware when
   * available). Progress goes to window.__mockreelProgress if the CLI exposed it.
   * The file stays in the page; fetch it with readChunk.
   */
  encode(opts: { format: VideoFormat; fps: number; duration: number; alpha: boolean }): Promise<{ bytes: number; chunks: number; ms: number }>;
  readChunk(i: number): Promise<string>;
}

/** Chunks keep each CDP message well under protocol limits. */
const CHUNK = 8 * 1024 * 1024;

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = r.result as string;
      resolve(s.slice(s.indexOf(',') + 1));
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export async function mountHeadless() {
  document.body.innerHTML = '';
  document.body.style.margin = '0';
  // Canvas text must use the real typeface, not a fallback.
  await document.fonts?.load('600 16px "Archivo Variable"').catch(() => {});

  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const stage = new Stage(canvas);
  const comp = document.createElement('canvas');
  const ctx = comp.getContext('2d')!;
  let size = { width: 1920, height: 1080 };
  let result: Blob | null = null;
  const host = window as unknown as { __mockreelProgress?: (done: number, total: number) => void; mockreel: HeadlessApi };

  const api: HeadlessApi = {
    ready: true,
    presets: PRESETS.map(({ id, name, blurb, duration }) => ({ id, name, blurb, duration })),
    setup(cfg) {
      const { width, height, samples, fps, ...rest } = cfg;
      stage.configure(rest);
      if (samples) stage.samples = Math.max(1, Math.min(64, Math.round(samples)));
      if (fps) stage.shutterFps = fps;
      stage.setSize(width, height, 1);
      comp.width = width;
      comp.height = height;
      size = { width, height };
    },
    async loadFrames(base, count, fps, ext) {
      const src = await FramesSource.load(base, count, fps, ext);
      stage.setSource(src);
      return { aspect: src.aspect, duration: src.duration };
    },
    async loadImage(url) {
      stage.setSource(await ImageSource.fromUrl(url));
    },
    async loadVideo(url) {
      const src = await VideoSource.fromUrl(url, { preview: false });
      stage.setSource(src);
      return { duration: src.duration, width: src.width, height: src.height };
    },
    async frame(t, format) {
      await stage.renderExact(t);
      if (format === 'jpeg') {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, comp.width, comp.height);
      } else {
        ctx.clearRect(0, 0, comp.width, comp.height);
      }
      stage.composite(ctx);
      const blob = await new Promise<Blob>((res, rej) =>
        comp.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the frame.'))), format === 'png' ? 'image/png' : 'image/jpeg', 0.95),
      );
      return toBase64(blob);
    },
    canEncode(format, fps, alpha) {
      return supportsVideo(format, size.width, size.height, fps, alpha);
    },
    async encode({ format, fps, duration, alpha }) {
      result = null;
      const started = performance.now();
      let shown = -1;
      result = await exportVideo(stage, {
        ...size,
        fps,
        duration,
        format,
        alpha,
        onProgress(done, total) {
          const pct = Math.floor((done / total) * 100);
          if (pct === shown) return;
          shown = pct;
          void host.__mockreelProgress?.(done, total);
        },
      });
      return { bytes: result.size, chunks: Math.ceil(result.size / CHUNK), ms: performance.now() - started };
    },
    async readChunk(i) {
      if (!result) throw new Error('Nothing has been encoded yet.');
      return toBase64(result.slice(i * CHUNK, (i + 1) * CHUNK));
    },
  };
  host.mockreel = api;
}
