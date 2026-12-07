import * as THREE from 'three';
import type { WrappedCanvas } from 'mediabunny';
import { DemoScreen } from './demo-screen';

/**
 * A ScreenSource is whatever plays on a device screen. Two paths:
 *  - `tick(t)`: cheap live preview; returns true when the texture changed.
 *  - `seek(t)`: exact; resolves once the texture shows precisely time t.
 * Exports call `beginExport(times)` first so video can be decoded sequentially
 * (WebCodecs via Mediabunny) instead of seeking an <video> element per frame.
 */
export interface ScreenSource {
  readonly kind: 'demo' | 'image' | 'video' | 'frames';
  readonly texture: THREE.Texture;
  readonly aspect: number;
  /** Pixel size of the original media. */
  readonly width: number;
  readonly height: number;
  readonly duration: number; // seconds, Infinity for stills / procedural
  /** Something drawable that shows the current frame (used for thumbnails). */
  readonly image: CanvasImageSource;
  seek(t: number): Promise<void> | void;
  tick?(t: number): boolean;
  play?(): void;
  pause?(): void;
  beginExport?(times: number[]): Promise<void>;
  endExport?(): void;
  /** Called when the source changes on its own (e.g. a video frame lands after a seek). */
  onUpdate?: () => void;
  dispose(): void;
}

function prepare<T extends THREE.Texture>(tex: T): T {
  // Upload as plain RGBA8 and decode sRGB in the screen shader (see devices.ts).
  // Chrome can't use its GPU-to-GPU copy for canvas or video into SRGB8_ALPHA8:
  // on an Intel UHD laptop GPU a 1920×1200 update took 107–139 ms that way,
  // versus about 5 ms as RGBA8. Same pixels on screen, one decode per fragment.
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

const wrapTime = (t: number, duration: number) => (Number.isFinite(duration) && duration > 0 ? ((t % duration) + duration) % duration : t);

// ---------------------------------------------------------------------------

export class DemoSource implements ScreenSource {
  readonly kind = 'demo';
  readonly texture: THREE.CanvasTexture;
  readonly aspect: number;
  readonly duration = Infinity;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private painter: DemoScreen;
  private last = Number.NaN;

  constructor(
    private w = 1920,
    private h = 1200,
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx = this.canvas.getContext('2d')!;
    this.painter = new DemoScreen(w, h);
    this.texture = prepare(new THREE.CanvasTexture(this.canvas));
    this.aspect = w / h;
    this.draw(0);
  }
  get image() {
    return this.canvas;
  }
  get width() {
    return this.w;
  }
  get height() {
    return this.h;
  }
  /** Force a redraw on the next tick or seek (e.g. once the typeface has loaded). */
  invalidate() {
    this.last = Number.NaN;
    this.painter.invalidate();
  }
  private draw(t: number) {
    if (t === this.last) return false;
    this.last = t;
    // Unchanged frames skip both the redraw and the texture upload.
    if (!this.painter.draw(this.ctx, t)) return false;
    this.texture.needsUpdate = true;
    return true;
  }
  seek(t: number) {
    this.draw(Math.round(t * 240) / 240);
  }
  /** Preview redraws at 30 Hz: the UI animates slowly and uploads aren't free. */
  tick(t: number) {
    return this.draw(Math.floor(t * 30) / 30);
  }
  dispose() {
    this.texture.dispose();
  }
}

// ---------------------------------------------------------------------------

export class ImageSource implements ScreenSource {
  readonly kind = 'image';
  readonly duration = Infinity;
  readonly texture: THREE.Texture;
  readonly aspect: number;
  readonly width: number;
  readonly height: number;
  constructor(readonly image: HTMLImageElement | HTMLCanvasElement | ImageBitmap) {
    const w = 'naturalWidth' in image ? image.naturalWidth : image.width;
    const h = 'naturalHeight' in image ? image.naturalHeight : image.height;
    this.width = w;
    this.height = h;
    this.aspect = w / h;
    this.texture = prepare(new THREE.Texture(image as THREE.Texture['image']));
    if (image instanceof ImageBitmap) this.texture.flipY = false;
    this.texture.needsUpdate = true;
  }
  static async fromUrl(url: string): Promise<ImageSource> {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    try {
      await img.decode();
    } catch {
      throw new Error('This image could not be read. Use PNG, JPEG, WebP or AVIF.');
    }
    return new ImageSource(img);
  }
  seek() {}
  dispose() {
    this.texture.dispose();
  }
}

// ---------------------------------------------------------------------------

function loadVideoElement(url: string): Promise<HTMLVideoElement> {
  const v = document.createElement('video');
  v.muted = true;
  v.loop = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.crossOrigin = 'anonymous';
  v.src = url;
  return new Promise((res, rej) => {
    const fail = (reason: string) => {
      clearTimeout(timer);
      v.onloadeddata = v.onerror = null;
      v.removeAttribute('src');
      v.load();
      rej(new Error(reason));
    };
    const timer = setTimeout(() => fail('timeout'), 15_000);
    v.onloadeddata = () => {
      clearTimeout(timer);
      v.onloadeddata = v.onerror = null;
      res(v);
    };
    v.onerror = () => fail('decode');
  });
}

type Mediabunny = typeof import('mediabunny');
type VideoTrack = Awaited<ReturnType<InstanceType<Mediabunny['Input']>['getPrimaryVideoTrack']>>;

/**
 * Video drawn into a fixed-size canvas that backs the texture. Live preview
 * blits <video> frames as they arrive (requestVideoFrameCallback); export
 * decodes frames in order with WebCodecs. Same texture size either way, so the
 * GPU allocation never changes.
 */
export class VideoSource implements ScreenSource {
  readonly kind = 'video';
  readonly texture: THREE.CanvasTexture;
  readonly aspect: number;
  onUpdate?: () => void;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private frameReady = false;
  private sink: InstanceType<Mediabunny['CanvasSink']> | null = null;
  private frames: AsyncGenerator<WrappedCanvas | null, void, unknown> | null = null;
  private disposed = false;

  private constructor(
    private video: HTMLVideoElement | null,
    private input: InstanceType<Mediabunny['Input']> | null,
    private track: VideoTrack,
    private mb: Mediabunny | null,
    readonly width: number,
    readonly height: number,
    readonly duration: number,
  ) {
    // Cap the backing canvas: 2560 px is sharper than any screen we render.
    const k = Math.min(1, 2560 / Math.max(width, height));
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.max(2, Math.round(width * k));
    this.canvas.height = Math.max(2, Math.round(height * k));
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.aspect = width / height;
    this.texture = prepare(new THREE.CanvasTexture(this.canvas));
    if (video) {
      this.blit();
      const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
      const onFrame = () => {
        if (this.disposed) return;
        this.frameReady = true;
        if (video.paused) this.onUpdate?.();
        v.requestVideoFrameCallback?.(onFrame);
      };
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(onFrame);
      else video.addEventListener('timeupdate', onFrame);
      video.addEventListener('seeked', () => {
        this.frameReady = true;
        this.onUpdate?.();
      });
    }
  }

  /** `preview: false` skips the <video> element (headless rendering). */
  static async fromBlob(blob: Blob, { preview = true } = {}): Promise<VideoSource> {
    let mb: Mediabunny | null = null;
    let input: InstanceType<Mediabunny['Input']> | null = null;
    let track: VideoTrack = null;
    let width = 0;
    let height = 0;
    let duration = Infinity;
    try {
      mb = await import('mediabunny');
      input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(blob) });
      track = await input.getPrimaryVideoTrack();
      if (track && (await track.canDecode())) {
        width = track.displayWidth;
        height = track.displayHeight;
        duration = await input.computeDuration();
      } else {
        track = null;
      }
    } catch {
      track = null;
    }
    if (!track) {
      input?.dispose();
      input = null;
    }
    let video: HTMLVideoElement | null = null;
    if (preview || !track) {
      const url = URL.createObjectURL(blob);
      try {
        video = await loadVideoElement(url);
        if (!track) {
          width = video.videoWidth;
          height = video.videoHeight;
          duration = video.duration;
        }
      } catch {
        URL.revokeObjectURL(url);
        video = null;
      }
    }
    if (!track && !video) {
      throw new Error('This browser can’t decode that video. Use MP4 (H.264) or WebM, or render it with the CLI.');
    }
    return new VideoSource(video, input, track, track ? mb : null, width, height, Number.isFinite(duration) && duration > 0 ? duration : Infinity);
  }

  static async fromUrl(url: string, opts?: { preview?: boolean }) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not load ${url}`);
    return VideoSource.fromBlob(await res.blob(), opts);
  }

  get image() {
    return this.canvas;
  }

  /** Wait for the requested paused frame before averaging its pixels. */
  get seeking() {
    return this.video?.seeking ?? false;
  }

  private blit(source: CanvasImageSource | null = this.video) {
    if (!source) return;
    this.ctx.drawImage(source, 0, 0, this.canvas.width, this.canvas.height);
    this.texture.needsUpdate = true;
  }

  tick(t: number) {
    const v = this.video;
    if (!v || this.frames) return false;
    const target = wrapTime(t, this.duration);
    // Re-sync only on real drift; seeking a playing video every frame stutters.
    if (Math.abs(v.currentTime - target) > (v.paused ? 1 / 120 : 0.3)) v.currentTime = target;
    if (!this.frameReady || v.seeking) return false;
    this.frameReady = false;
    this.blit();
    return true;
  }

  async beginExport(times: number[]) {
    if (!this.track || !this.mb) return;
    this.sink ??= new this.mb.CanvasSink(this.track, { width: this.canvas.width, height: this.canvas.height, fit: 'fill', poolSize: 2 });
    this.frames = this.sink.canvasesAtTimestamps(times.map((t) => wrapTime(t, this.duration)));
  }

  async seek(t: number) {
    if (this.frames) {
      const next = await this.frames.next();
      if (next.value) this.blit(next.value.canvas);
      return;
    }
    const target = wrapTime(t, this.duration);
    if (this.track && this.mb) {
      this.sink ??= new this.mb.CanvasSink(this.track, { width: this.canvas.width, height: this.canvas.height, fit: 'fill', poolSize: 2 });
      const wc = await this.sink.getCanvas(target);
      if (wc) this.blit(wc.canvas);
      return;
    }
    const v = this.video!;
    if (Math.abs(v.currentTime - target) > 1 / 240) {
      await new Promise<void>((res) => {
        v.addEventListener('seeked', () => res(), { once: true });
        v.currentTime = target;
      });
    }
    this.blit();
  }

  endExport() {
    void this.frames?.return().catch(() => {});
    this.frames = null;
    this.frameReady = true;
  }

  play() {
    void this.video?.play().catch(() => {});
  }
  pause() {
    this.video?.pause();
  }
  dispose() {
    this.disposed = true;
    this.endExport();
    // Closing the input releases its decoder even when the reel stops midway through a source.
    this.input?.dispose();
    if (this.video) {
      this.video.pause();
      URL.revokeObjectURL(this.video.src);
      this.video.removeAttribute('src');
      this.video.load();
    }
    this.texture.dispose();
  }
}

// ---------------------------------------------------------------------------

/** Frame sequence served as `${base}/00001.jpg` … — used by the CLI for URL captures. */
export class FramesSource implements ScreenSource {
  readonly kind = 'frames';
  readonly texture: THREE.Texture;
  readonly duration: number;
  readonly aspect: number;
  readonly width: number;
  readonly height: number;
  private current = -1;
  private cache = new Map<number, ImageBitmap>();
  private constructor(
    private base: string,
    private count: number,
    readonly fps: number,
    private ext: string,
    first: ImageBitmap,
  ) {
    this.texture = prepare(new THREE.Texture(first));
    // ImageBitmaps ignore UNPACK_FLIP_Y in WebGL; frames are decoded pre-flipped.
    this.texture.flipY = false;
    this.texture.needsUpdate = true;
    this.width = first.width;
    this.height = first.height;
    this.aspect = first.width / first.height;
    this.duration = count / fps;
    this.cache.set(0, first);
    this.current = 0;
  }
  get image() {
    return this.cache.get(this.current) ?? this.cache.values().next().value!;
  }
  static async load(base: string, count: number, fps: number, ext = 'jpg') {
    const first = await FramesSource.fetchFrame(base, 0, ext);
    return new FramesSource(base, count, fps, ext, first);
  }
  private static async fetchFrame(base: string, i: number, ext: string) {
    const res = await fetch(`${base}/${String(i + 1).padStart(5, '0')}.${ext}`);
    if (!res.ok) throw new Error(`frame ${i} missing`);
    return createImageBitmap(await res.blob(), { imageOrientation: 'flipY' });
  }
  async seek(t: number, nearest = false) {
    const frame = nearest ? Math.round(Math.max(0, t) * this.fps) : Math.floor(wrapTime(t, this.duration) * this.fps + 1e-7);
    const i = Math.min(this.count - 1, frame);
    if (i === this.current) return;
    let bmp = this.cache.get(i);
    if (!bmp) {
      bmp = await FramesSource.fetchFrame(this.base, i, this.ext);
      this.cache.set(i, bmp);
      if (this.cache.size > 12) {
        const oldest = this.cache.keys().next().value!;
        if (oldest !== i) {
          this.cache.get(oldest)?.close();
          this.cache.delete(oldest);
        }
      }
    }
    this.texture.image = bmp;
    this.texture.needsUpdate = true;
    this.current = i;
  }
  dispose() {
    this.cache.forEach((b) => b.close());
    this.texture.dispose();
  }
}

// ---------------------------------------------------------------------------

/**
 * Give one device screen its own view of a shared source, cropped "cover"
 * style so it fills a screen of `screenAspect` without distortion.
 */
export function screenTexture(src: ScreenSource, screenAspect: number): THREE.Texture {
  const tex = src.texture.clone();
  // Clones share the underlying Source; Device.refreshScreen() keeps them in sync.
  tex.source = src.texture.source;
  const a = src.aspect / screenAspect;
  if (a > 1) {
    tex.repeat.set(1 / a, 1);
    tex.offset.set((1 - 1 / a) / 2, 0);
  } else {
    tex.repeat.set(1, a);
    // Top-align portrait crops: the top of an app is the interesting bit.
    tex.offset.set(0, 1 - a);
  }
  tex.needsUpdate = true;
  return tex;
}
