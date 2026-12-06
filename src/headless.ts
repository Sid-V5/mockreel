// Headless API used by the CLI (`?headless`). Playwright drives these calls.
import { exportReel, exportVideo, renderReel, supportsVideo, type ReelScene, type ReelTransition, type VideoFormat } from './engine/exporter';
import { decodeSong, mixMusic, musicTiming, songStart, type MusicSync, type MusicTrack, type Song } from './engine/music';
import { FramesSource, ImageSource, VideoSource } from './engine/media';
import { PRESETS } from './engine/presets';
import { Stage, type StageConfig } from './engine/stage';

type FrameFormat = 'png' | 'jpeg';
type FramesMedia = { kind: 'frames'; base: string; count: number; fps: number; ext: string };
type ReelMedia = { kind: 'demo' } | { kind: 'image'; url: string } | { kind: 'video'; url: string } | FramesMedia;
interface ReelRequest {
  scenes: { config: StageConfig; media: ReelMedia }[];
  fps: number;
  transition?: ReelTransition;
}
interface EncodeOptions {
  format: VideoFormat;
  fps: number;
  alpha: boolean;
}
interface EncodeResult {
  bytes: number;
  chunks: number;
  ms: number;
}

export interface HeadlessApi {
  ready: true;
  presets: { id: string; name: string; blurb: string; duration: number }[];
  /** `samples` sub-frames per frame give motion blur and depth of field (1: sharp); `fps` times the shutter. */
  setup(cfg: Partial<StageConfig> & { width: number; height: number; samples?: number; fps?: number }): void;
  loadFrames(base: string, count: number, fps: number, ext: string): Promise<{ aspect: number; duration: number }>;
  mixSong(duration: number): Promise<EncodeResult>;
  loadSong(url: string): Promise<void>;
  prepareSong(opts: { start: number; volume: number; autoStart: boolean; sync: MusicSync; scenes: StageConfig[]; fps: number }): { start: number; bpm: number; lengths: number[]; duration: number };
  loadImage(url: string): Promise<void>;
  loadVideo(url: string): Promise<{ duration: number; width: number; height: number }>;
  /** Render time t and return the frame as base64 (png keeps alpha). */
  frame(t: number, format: FrameFormat): Promise<string>;
  /** Whether the in-page encoder can produce this format at the current size. */
  canEncode(format: VideoFormat, fps: number, alpha: boolean): Promise<boolean>;
  /**
   * Render and encode the whole clip in the page (WebCodecs, hardware when
   * available). Progress goes to window.__mockreelProgress if the CLI exposed it.
   * The file stays in the page; fetch it with readChunk.
   */
  encode(opts: EncodeOptions & { duration: number }): Promise<EncodeResult>;
  encodeReel(opts: ReelRequest & EncodeOptions): Promise<EncodeResult>;
  /** Send composited reel frames to the CLI's ffmpeg pipe. */
  streamReel(opts: ReelRequest & { format: FrameFormat }): Promise<void>;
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

async function readFrame(canvas: HTMLCanvasElement, format: FrameFormat) {
  const blob = await new Promise<Blob>((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the frame.'))), format === 'png' ? 'image/png' : 'image/jpeg', 0.95),
  );
  return toBase64(blob);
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
  let song: Song | undefined;
  let music: MusicTrack | undefined;
  let result: Blob | null = null;
  const host = window as unknown as {
    __mockreelProgress?: (done: number, total: number) => void;
    __mockreelDecodeVideo?: (index: number) => Promise<FramesMedia>;
    __mockreelWriteFrame?: (frame: string) => Promise<void>;
    mockreel: HeadlessApi;
  };

  function reelScenes(scenes: ReelRequest['scenes']): ReelScene[] {
    return scenes.map(({ config, media }, index) => ({
      config,
      async loadSource() {
        try {
          if (media.kind === 'demo') return null;
          if (media.kind === 'image') return await ImageSource.fromUrl(media.url);
          if (media.kind === 'video') {
            try {
              return await VideoSource.fromUrl(media.url, { preview: false });
            } catch (err) {
              if (!host.__mockreelDecodeVideo) throw err;
              const { base, count, fps, ext } = await host.__mockreelDecodeVideo(index);
              return await FramesSource.load(base, count, fps, ext);
            }
          }
          const { base, count, fps, ext } = media;
          return await FramesSource.load(base, count, fps, ext);
        } catch (err) {
          throw new Error(`Scene ${index + 1} input: ${err instanceof Error ? err.message : err}`);
        }
      },
    }));
  }

  async function encode(render: (onProgress: (done: number, total: number) => void) => Promise<Blob>): Promise<EncodeResult> {
    result = null;
    const started = performance.now();
    let shown = -1;
    result = await render((done, total) => {
      const pct = Math.floor((done / total) * 100);
      if (pct === shown) return;
      shown = pct;
      void host.__mockreelProgress?.(done, total);
    });
    return { bytes: result.size, chunks: Math.ceil(result.size / CHUNK), ms: performance.now() - started };
  }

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
    mixSong(duration) {
      return encode(async () => {
        if (!music) throw new Error('Choose a song first.');
        const mb = await import('mediabunny');
        const output = new mb.Output({ format: new mb.WavOutputFormat(), target: new mb.BufferTarget() });
        const source = new mb.AudioBufferSource({ codec: 'pcm-f32' });
        output.addAudioTrack(source);
        await output.start();
        await source.add(await mixMusic(music, duration));
        await output.finalize();
        return new Blob([output.target.buffer!]);
      });
    },
    async loadSong(url) {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Could not read the music file.');
      song = await decodeSong(await res.arrayBuffer());
    },
    prepareSong(opts) {
      if (!song) throw new Error('Choose a song first.');
      const start = songStart(song, opts.start, opts.autoStart);
      music = { buffer: song.buffer, volume: opts.volume, start };
      const lengths = musicTiming(opts.scenes, opts.fps, song.grid, start, opts.sync);
      return { start, bpm: song.grid.bpm, lengths, duration: song.buffer.duration };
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
      return readFrame(comp, format);
    },
    canEncode(format, fps, alpha) {
      return supportsVideo(format, size.width, size.height, fps, alpha);
    },
    encode(opts) {
      return encode((onProgress) => exportVideo(stage, { ...size, ...opts, music, onProgress }));
    },
    encodeReel({ scenes, ...opts }) {
      return encode((onProgress) => exportReel(stage, reelScenes(scenes), { ...size, ...opts, music, onProgress }));
    },
    streamReel({ scenes, format, ...opts }) {
      const write = host.__mockreelWriteFrame;
      if (!write) throw new Error('No reel frame sink is connected.');
      return renderReel(stage, reelScenes(scenes), opts, ctx, format === 'png', async () => write(await readFrame(comp, format)));
    },
    async readChunk(i) {
      if (!result) throw new Error('Nothing has been encoded yet.');
      return toBase64(result.slice(i * CHUNK, (i + 1) * CHUNK));
    },
  };
  host.mockreel = api;
}
