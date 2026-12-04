import * as THREE from 'three';
import { DEFAULT_BACKDROP, getBackdrop } from './backdrops';
import { Device, GLINT, makeDevice, type DeviceKind, type Finish } from './devices';
import { DemoSource, type ScreenSource } from './media';
import { easeOutCubic, range } from './motion';
import { getPreset, type Shot } from './presets';
import { StudioSet } from './studio-set';

export interface StageConfig {
  preset: string;
  device: DeviceKind;
  finish: Finish;
  background: string;
  title: string;
  subtitle: string;
  url: string;
  duration: number;
}

/** Never equal to a real overlay key: forces the next draw to repaint (or clear) titles. */
const REDRAW = '\u0000';

export const DEFAULT_CONFIG: StageConfig = {
  preset: 'keynote',
  device: 'laptop',
  finish: 'silver',
  background: DEFAULT_BACKDROP,
  title: '',
  subtitle: '',
  url: 'yourapp.com',
  duration: 6,
};

export const TITLE_FONT = '"Archivo Variable", Archivo, "Helvetica Neue", Arial, sans-serif';

export interface StageOptions {
  /** Thumbnail renderer: smaller shadow buffers. */
  lite?: boolean;
}

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.05, 200);
  readonly overlay: HTMLCanvasElement;
  onContextLost?: () => void;
  onContextRestored?: () => void;
  /** Fired when something changes without a call from the UI (fonts, video frames). */
  onInvalidate?: () => void;

  private octx: CanvasRenderingContext2D;
  private set: StudioSet;
  private devices: Device[] = [];
  /** Built devices by kind, finish and address, most recently used last. Switching back never rebuilds. */
  private built = new Map<string, Device>();
  private source: ScreenSource;
  private demo: DemoSource;
  private mobileDemo: DemoSource | null = null;
  private cfg: StageConfig = { ...DEFAULT_CONFIG };
  private castKey = '';
  private paperKey = '';
  private overlayKey = REDRAW;
  private titled = false;
  private width = 2;
  private height = 2;
  private cssWidth = 0;
  private cssHeight = 0;
  private ratio = 1;
  private shotObj: Shot;
  private bgColor = new THREE.Color();
  private lite: boolean;

  constructor(
    readonly canvas: HTMLCanvasElement,
    overlay?: HTMLCanvasElement,
    opts: StageOptions = {},
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      // Every readback (export, PNG, thumbnails) composites in the same task as the draw,
      // so the buffer can be swapped rather than copied each frame.
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    // Each check is a synchronous GPU round trip per program on first use: 20-40 ms of
    // stalls on a fresh context. Keep them for development only.
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);

    this.overlay = overlay ?? document.createElement('canvas');
    this.octx = this.overlay.getContext('2d')!;

    // Thumbnails skip the floor reflection: at 240 px it's invisible, and it's a second render.
    this.set = new StudioSet(this.scene, this.renderer, opts.lite ? 256 : 512, !opts.lite);

    // Thumbnails are 240 px wide: a full-size demo screen would only cost paint and upload time.
    this.lite = !!opts.lite;
    this.demo = this.lite ? new DemoSource(800, 500) : new DemoSource(1920, 1200);
    this.source = this.demo;

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.onContextLost?.();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.castKey = '';
      this.configure({});
      this.onContextRestored?.();
    });

    const cam = this.camera;
    this.shotObj = {
      t: 0,
      p: 0,
      exposure: 1,
      glint: -1,
      duration: 1,
      devices: this.devices,
      camera: cam,
      fit(target) {
        const v = THREE.MathUtils.degToRad(cam.fov / 2);
        const h = Math.atan(Math.tan(v) * cam.aspect);
        // Spheres for groups; per-axis extents (+ breathing room) for single devices.
        const hx = typeof target === 'number' ? target : target.half[0] * 1.3;
        const hy = typeof target === 'number' ? target : target.half[1] * 1.45;
        return Math.max(hy / Math.tan(v), hx / Math.tan(h));
      },
      orbit(target, az, el, dist) {
        const a = THREE.MathUtils.degToRad(az);
        const e = THREE.MathUtils.degToRad(el);
        cam.position.set(
          target.x + dist * Math.sin(a) * Math.cos(e),
          target.y + dist * Math.sin(e),
          target.z + dist * Math.cos(a) * Math.cos(e),
        );
        cam.lookAt(target);
      },
    };

    // Canvas text (titles, the demo app, the address bar) needs the real
    // typeface: redraw all of it once fonts settle.
    document.fonts?.ready.then(() => {
      this.overlayKey = REDRAW;
      this.demo.invalidate();
      this.mobileDemo?.invalidate();
      // The address bar is baked into browser devices: rebuild them.
      const stale = [...this.built].filter(([, d]) => d.kind === 'browser');
      for (const [k] of stale) this.built.delete(k);
      if (stale.length) {
        this.castKey = '';
        this.configure({});
        for (const [, d] of stale) disposeDevice(d, this.set.environment);
      }
      this.onInvalidate?.();
    });

    this.configure(this.cfg);
  }

  get config(): Readonly<StageConfig> {
    return this.cfg;
  }

  get media() {
    return this.source;
  }

  get size() {
    return { width: this.width, height: this.height };
  }

  configure(patch: Partial<StageConfig>) {
    this.cfg = { ...this.cfg, ...patch };
    const preset = getPreset(this.cfg.preset);
    const kinds = preset.cast(this.cfg.device);
    const key = [kinds.join('+'), this.cfg.finish, this.cfg.url].join('|');
    if (key !== this.castKey) {
      this.castKey = key;
      for (const d of this.devices) this.scene.remove(d);
      this.devices.length = 0;
      for (const k of kinds) {
        const d = this.deviceFor(k);
        this.devices.push(d);
        this.scene.add(d);
      }
    }
    if (this.cfg.background !== this.paperKey) {
      this.paperKey = this.cfg.background;
      const b = getBackdrop(this.cfg.background);
      this.set.setPaper(b.color, b.gloss);
      if (b.color) {
        this.bgColor.set(b.color).multiplyScalar(0.3);
        this.scene.background = this.bgColor;
      } else {
        this.scene.background = null;
      }
    }
    this.overlayKey = REDRAW;
  }

  setSource(src: ScreenSource | null) {
    const next = src ?? this.demo;
    if (this.source !== this.demo && this.source !== next) this.source.dispose();
    this.source = next;
    this.source.onUpdate = () => this.onInvalidate?.();
    // Every built device, on stage or not, so none keeps the old media alive.
    for (const d of this.built.values()) this.assignMedia(d);
  }

  private assignMedia(d: Device) {
    if (d.portrait && this.source === this.demo) {
      this.mobileDemo ??= this.lite ? new DemoSource(320, 693) : new DemoSource(640, 1386);
      d.setMedia(this.mobileDemo);
    } else {
      d.setMedia(this.source);
    }
  }

  private deviceFor(kind: DeviceKind): Device {
    const key = `${kind}|${this.cfg.finish}|${kind === 'browser' ? this.cfg.url : ''}`;
    let d = this.built.get(key);
    if (d) {
      this.built.delete(key);
    } else {
      // Materials pick up the environment at construction; each Stage owns its own GL context.
      Device.env = this.set.environment;
      d = makeDevice(kind, this.cfg.finish, this.cfg.url);
      this.assignMedia(d);
    }
    this.built.set(key, d);
    for (const [k, old] of this.built) {
      if (this.built.size <= 8) break;
      if (old === d || this.devices.includes(old)) continue;
      this.built.delete(k);
      disposeDevice(old, this.set.environment);
    }
    return d;
  }

  /** Compile shaders for what's on stage without blocking the main thread (KHR_parallel_shader_compile). */
  warm(): Promise<void> {
    return Promise.all([
      this.renderer.compileAsync(this.scene, this.camera),
      this.set.shadows.compile(this.renderer, this.scene),
      this.set.compileReflection(this.renderer, this.scene, this.camera),
    ]).then(() => {});
  }

  /** Build and compile devices ahead of time, so switching to them later doesn't stall. */
  async prewarm(kinds: DeviceKind[]) {
    for (const k of kinds) {
      const d = this.deviceFor(k);
      if (this.devices.includes(d)) continue;
      await this.renderer.compileAsync(d, this.camera, this.scene);
      await this.set.compileReflection(this.renderer, d, this.camera);
      // Its geometry may need a depth-pass variant the current cast didn't.
      this.scene.add(d);
      const shadows = this.set.shadows.compile(this.renderer, this.scene);
      this.scene.remove(d);
      await shadows;
    }
  }

  private usesMobileDemo() {
    return this.source === this.demo && this.devices.some((d) => d.portrait);
  }

  /** Size in CSS pixels plus the device-pixel ratio to render at. No-op when unchanged. */
  setSize(cssWidth: number, cssHeight: number, pixelRatio = 1) {
    if (cssWidth === this.cssWidth && cssHeight === this.cssHeight && pixelRatio === this.ratio) return false;
    this.cssWidth = cssWidth;
    this.cssHeight = cssHeight;
    this.ratio = pixelRatio;
    this.width = Math.max(2, Math.round(cssWidth * pixelRatio));
    this.height = Math.max(2, Math.round(cssHeight * pixelRatio));
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(cssWidth, cssHeight, false);
    this.set.setSize(this.width, this.height);
    this.overlayKey = REDRAW; // the overlay is resized when it next has titles to draw
    return true;
  }

  private pose(t: number) {
    const cam = this.camera;
    const hasTitle = !!(this.cfg.title || this.cfg.subtitle);
    if (hasTitle) {
      // Make room for the title: render the top part of a taller virtual view.
      const shift = this.height * 0.085;
      cam.aspect = this.width / (this.height + shift);
      cam.setViewOffset(this.width, this.height + shift, 0, 0, this.width, this.height);
      cam.zoom = 0.94;
    } else {
      cam.aspect = this.width / this.height;
      if (cam.view) cam.clearViewOffset();
      cam.zoom = 1;
    }
    const s = this.shotObj;
    s.t = t;
    s.duration = this.cfg.duration;
    s.p = Math.min(1, Math.max(0, t / this.cfg.duration));
    s.exposure = 1;
    s.glint = -1;
    getPreset(this.cfg.preset).apply(s);
    this.renderer.toneMappingExposure = s.exposure;
    GLINT.value = s.glint > 0 && s.glint < 1 ? -0.3 + s.glint * 1.6 : -9;
    // The studio lights drift a little through every shot, so reflections slide along the metal.
    this.scene.environmentRotation.y = (s.p - 0.5) * 0.6;
    cam.updateProjectionMatrix();
    for (const d of this.devices) d.refreshScreen();
  }

  private draw(t: number) {
    this.pose(t);
    this.set.update(this.renderer);
    this.renderer.render(this.scene, this.camera);
    this.drawOverlay(t);
  }

  /** Fast path for live preview. */
  renderLive(t: number) {
    this.source.tick?.(t);
    if (this.usesMobileDemo()) this.mobileDemo!.tick(t);
    this.draw(t);
  }

  /** Exact path for export: waits until the media shows precisely time t. */
  async renderExact(t: number) {
    await this.source.seek(t);
    if (this.usesMobileDemo()) this.mobileDemo!.seek(t);
    this.draw(t);
  }

  async beginExport(fps: number, duration: number) {
    const total = Math.max(1, Math.round(duration * fps));
    const times = Array.from({ length: total }, (_, i) => i / fps);
    await this.source.beginExport?.(times);
  }

  endExport() {
    this.source.endExport?.();
  }

  private drawOverlay(t: number) {
    const { title, subtitle } = this.cfg;
    const k = easeOutCubic(range(t, 0.35, 1.25));
    const k2 = easeOutCubic(range(t, 0.55, 1.45));
    const key = title || subtitle ? `${title}\n${subtitle}\n${this.cfg.background}\n${k.toFixed(3)}\n${k2.toFixed(3)}` : '';
    if (key === this.overlayKey) return; // static titles cost nothing per frame
    this.overlayKey = key;
    const o = this.overlay;
    this.titled = !!key;
    // Without titles the overlay shrinks to 1 px and leaves the compositor: no full-size
    // buffer to reallocate on every resize, and no transparent layer to blend each frame.
    o.hidden = !key;
    if (!key) {
      if (o.width !== 1) o.width = o.height = 1;
      return;
    }
    const ctx = this.octx;
    const { width: w, height: h } = this;
    if (o.width !== w || o.height !== h) {
      o.width = w; // resizing also clears it
      o.height = h;
    } else {
      ctx.clearRect(0, 0, w, h);
    }
    const light = getBackdrop(this.cfg.background).light;
    const unit = Math.min(w, h * 1.25);
    const c = ctx as CanvasRenderingContext2D & { letterSpacing?: string; fontStretch?: string };
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = light ? '#151515' : '#f4f4f4';
    if (title) {
      ctx.globalAlpha = k;
      const size = Math.round(unit * 0.054);
      ctx.font = `680 ${size}px ${TITLE_FONT}`;
      if ('fontStretch' in c) c.fontStretch = 'semi-expanded';
      if ('letterSpacing' in c) c.letterSpacing = `${(-size * 0.012).toFixed(2)}px`;
      ctx.fillText(title, w / 2, h * 0.118 + (1 - k) * h * 0.02);
    }
    if (subtitle) {
      ctx.globalAlpha = k2 * 0.74;
      const size = Math.round(unit * 0.022);
      ctx.font = `450 ${size}px ${TITLE_FONT}`;
      if ('fontStretch' in c) c.fontStretch = 'normal';
      if ('letterSpacing' in c) c.letterSpacing = '0px';
      ctx.fillText(subtitle, w / 2, h * 0.118 + unit * 0.046 + (1 - k2) * h * 0.016);
    }
    ctx.restore();
  }

  /** Draw the finished frame (3D + titles) into a 2D context of the same size. */
  composite(target: CanvasRenderingContext2D) {
    target.drawImage(this.canvas, 0, 0, this.width, this.height);
    if (this.titled) target.drawImage(this.overlay, 0, 0);
  }

  /** The current screen image, for thumbnails. */
  snapshot(): CanvasImageSource {
    return this.source.image;
  }

  dispose() {
    this.setSource(null);
    for (const d of this.built.values()) disposeDevice(d, this.set.environment);
    this.built.clear();
    this.demo.dispose();
    this.mobileDemo?.dispose();
    this.set.dispose();
    this.renderer.dispose();
  }
}

function disposeDevice(d: Device, keep: THREE.Texture) {
  d.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    if (!m.geometry.userData.shared) m.geometry.dispose();
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      // Screen maps are clones of a shared, ref-counted Source: disposing them is safe.
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture && v !== keep) v.dispose();
      mat.dispose();
    }
  });
}
