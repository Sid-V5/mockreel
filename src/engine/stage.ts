import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { normalizeFocus, type FocusZoom } from '../../cli/focus.mjs';
import { FocusMove, focusTrack } from './focus';
import { DEFAULT_BACKDROP, getBackdrop } from './backdrops';
import { Device, GLINT, makeDevice, type DeviceKind, type Finish } from './devices';
import { DemoSource, type ScreenSource } from './media';
import { easeOutCubic, easeOutQuint, range } from './motion';
import { getPreset, type Shot } from './presets';
import { StudioSet } from './studio-set';

/** Where titles go: above the device, beside it (landscape frames), or picked from the device's shape. */
export type TitleLayout = 'auto' | 'above' | 'beside';
export const TITLE_LAYOUTS: TitleLayout[] = ['auto', 'above', 'beside'];
export const MIN_ZOOM = 0.8;
export const MAX_ZOOM = 1.25;

export interface StageConfig {
  preset: string;
  device: DeviceKind;
  finish: Finish;
  background: string;
  title: string;
  subtitle: string;
  url: string;
  duration: number;
  layout: TitleLayout;
  /** Camera framing: above 1 moves in, below 1 pulls back. */
  zoom: number;
  focus: FocusZoom[];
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
  layout: 'auto',
  zoom: 1,
  focus: [],
};

export const TITLE_FONT = '"Archivo Variable", Archivo, "Helvetica Neue", Arial, sans-serif';

interface TextBlock {
  lines: string[];
  size: number;
  /** Line advance in pixels. */
  lead: number;
}

/** Titles laid out for one frame size: wrapped, sized and placed. */
interface TextLayout {
  beside: boolean;
  title: TextBlock | null;
  sub: TextBlock | null;
  x: number;
  /** Baseline of the first title line, and of the first subtitle line. */
  titleY: number;
  subY: number;
  /** Extra virtual height (above) or width (beside) the camera renders, to make room. */
  shift: number;
  zoom: number;
}

type Ctx2D = CanvasRenderingContext2D & { letterSpacing?: string; fontStretch?: string };

function setTitleFont(c: Ctx2D, size: number) {
  c.font = `680 ${size}px ${TITLE_FONT}`;
  if ('fontStretch' in c) c.fontStretch = 'semi-expanded';
  if ('letterSpacing' in c) c.letterSpacing = `${(-size * 0.012).toFixed(2)}px`;
}

function setSubFont(c: Ctx2D, size: number) {
  c.font = `450 ${size}px ${TITLE_FONT}`;
  if ('fontStretch' in c) c.fontStretch = 'normal';
  if ('letterSpacing' in c) c.letterSpacing = '0px';
}

function wrap(c: Ctx2D, text: string, maxWidth: number) {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    const next = line ? `${line} ${word}` : word;
    if (line && c.measureText(next).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * The largest size, from `size` down to `size * minScale`, at which `text` wraps into
 * `maxLines` or fewer lines of at most `maxWidth`. Null if none does.
 */
function fitText(c: Ctx2D, text: string, font: (c: Ctx2D, size: number) => void, size: number, maxWidth: number, maxLines: number, minScale: number) {
  for (let s = size; s >= size * minScale; s = Math.floor(s * 0.94)) {
    font(c, s);
    let lines = wrap(c, text, maxWidth);
    if (lines.length <= maxLines && lines.every((l) => c.measureText(l).width <= maxWidth)) {
      // Balance the lines, like text-wrap: balance: the narrowest width that keeps the
      // same line count, so a last word never sits alone.
      for (let w = maxWidth * 0.95; lines.length > 1 && w > maxWidth * 0.4; w *= 0.95) {
        const next = wrap(c, text, w);
        if (next.length !== lines.length || next.some((l) => c.measureText(l).width > w)) break;
        lines = next;
      }
      return { lines, size: s };
    }
    if (s < 8) break;
  }
  return null;
}

/** Always fits: tries fewer lines first, then shrinks a word too long for any line. */
function fitBlock(c: Ctx2D, text: string, font: (c: Ctx2D, size: number) => void, size: number, maxWidth: number, tries: [number, number][], lead: number): TextBlock {
  for (const [lines, minScale] of tries) {
    const fit = fitText(c, text, font, size, maxWidth, lines, minScale);
    if (fit) return { ...fit, lead: fit.size * lead };
  }
  const [maxLines, minScale] = tries[tries.length - 1];
  let s = Math.floor(size * minScale);
  font(c, s);
  let lines = wrap(c, text, maxWidth);
  const widest = Math.max(...lines.map((l) => c.measureText(l).width));
  if (widest > maxWidth) {
    s = Math.max(6, Math.floor((s * maxWidth) / widest));
    font(c, s);
    lines = wrap(c, text, maxWidth);
  }
  if (lines.length > maxLines) lines = [...lines.slice(0, maxLines - 1), `${lines.slice(maxLines - 1).join(' ')}`];
  return { lines, size: s, lead: s * lead };
}

/** When the first title word starts to rise, and the delay between words. */
const TITLE_START = 0.3;
const WORD_STAGGER = 0.08;
/** Lens aperture radius as a fraction of the focus distance. Small on purpose: at product distances a wide aperture blurs the UI on screen, which is what people came to see. */
const APERTURE = 0.0022;
/** Samples a paused preview refines to. */
export const REFINE_SAMPLES = 16;

/**
 * Sample i of the cinematic sequence: shutter offset in [-0.5, 0.5] of the open shutter,
 * and a point on the unit aperture disc. An R3 low-discrepancy sequence, so any prefix is
 * evenly spread (a paused preview converges smoothly). Sample 0 is the sharp centre.
 */
function lensSample(i: number, out: [number, number, number]) {
  if (i === 0) {
    out[0] = out[1] = out[2] = 0;
    return out;
  }
  const f = (x: number) => x - Math.floor(x);
  const u = f(0.5 + i * 0.8191725134);
  const v = f(0.5 + i * 0.6710436067);
  const w = f(0.5 + i * 0.5497004779);
  const r = Math.sqrt(v);
  out[0] = u - 0.5;
  out[1] = r * Math.cos(w * Math.PI * 2);
  out[2] = r * Math.sin(w * Math.PI * 2);
  return out;
}

const ACC_VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** The averaging pipeline: each sample is copied off the canvas and summed in half float. */
class Accumulator {
  sum: THREE.WebGLRenderTarget;
  frame: THREE.FramebufferTexture;
  private quad = new FullScreenQuad();
  private add = new THREE.ShaderMaterial({
    uniforms: { map: { value: null } },
    vertexShader: ACC_VERT,
    fragmentShader: `uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = texture2D(map, vUv); }`,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneFactor,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private out = new THREE.ShaderMaterial({
    uniforms: { map: { value: null }, scale: { value: 1 } },
    vertexShader: ACC_VERT,
    // The average has more precision than 8 bits: a triangular dither of one code value keeps dark
    // gradients smooth instead of banding, and gives video encoders grain to hold instead of flat steps.
    fragmentShader: `uniform sampler2D map; uniform float scale; varying vec2 vUv;
      float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
      void main() {
        vec4 c = texture2D(map, vUv) * scale;
        float n = ign(gl_FragCoord.xy) + ign(gl_FragCoord.xy + vec2(47.0, 17.0)) - 1.0;
        c.rgb += n / 255.0 * step(0.002, c.a);
        gl_FragColor = c;
      }`,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  count = 0;

  constructor(width: number, height: number) {
    this.sum = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, depthBuffer: false });
    this.frame = new THREE.FramebufferTexture(width, height);
  }

  fits(width: number, height: number) {
    return this.frame.image.width === width && this.frame.image.height === height;
  }

  /** Add what's on the canvas now. */
  push(renderer: THREE.WebGLRenderer) {
    renderer.copyFramebufferToTexture(this.frame);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.sum);
    if (this.count === 0) {
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
    }
    this.add.uniforms.map.value = this.frame;
    this.quad.material = this.add;
    const autoClear = renderer.autoClear;
    renderer.autoClear = false; // render() would clear the sum before every add
    this.quad.render(renderer);
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(prev);
    this.count++;
  }

  /** Draw the average onto the canvas. */
  show(renderer: THREE.WebGLRenderer) {
    this.out.uniforms.map.value = this.sum.texture;
    this.out.uniforms.scale.value = 1 / Math.max(1, this.count);
    this.quad.material = this.out;
    renderer.setRenderTarget(null);
    this.quad.render(renderer);
  }

  dispose() {
    this.sum.dispose();
    this.frame.dispose();
    this.add.dispose();
    this.out.dispose();
    this.quad.dispose();
  }
}

const _lens: [number, number, number] = [0, 0, 0];
const _v = new THREE.Vector3();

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
  private overlayOpacity = 1;
  private paintedOpacity = 1;
  private titled = false;
  private textKey = REDRAW;
  private text: TextLayout | null = null;
  /** Width / height of the part of the frame the device should fill (excludes a side title). */
  private fitAspect = 16 / 9;
  /** Sub-frames per exported frame: motion blur and depth of field. 1 renders sharp. */
  samples = 1;
  /** The frame rate the shutter is timed to: a 180° shutter stays open half a frame. */
  shutterFps = 60;
  private acc: Accumulator | null = null;
  private refineKey = '';
  private width = 2;
  private height = 2;
  private cssWidth = 0;
  private cssHeight = 0;
  private ratio = 1;
  private shotObj: Shot;
  private focusMove = new FocusMove();
  private track: ReturnType<typeof focusTrack> = [];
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
    const stage = this;
    this.shotObj = {
      t: 0,
      p: 0,
      focus: new THREE.Vector3(),
      aperture: 1,
      exposure: 1,
      glint: -1,
      duration: 1,
      devices: this.devices,
      camera: cam,
      fit(target) {
        const v = THREE.MathUtils.degToRad(cam.fov / 2);
        const h = Math.atan(Math.tan(v) * stage.fitAspect);
        // Spheres for groups; per-axis extents (+ breathing room) for single devices.
        const hx = typeof target === 'number' ? target : target.half[0] * 1.3;
        const hy = typeof target === 'number' ? target : target.half[1] * 1.45;
        return Math.max(hy / Math.tan(v), hx / Math.tan(h)) / stage.cfg.zoom;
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
        this.focus.copy(target);
      },
    };

    // Canvas text (titles, the demo app, the address bar) needs the real
    // typeface: redraw all of it once fonts settle.
    document.fonts?.ready.then(() => {
      this.overlayKey = REDRAW;
      this.textKey = REDRAW; // text widths change with the face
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
    const cfg = { ...this.cfg, ...patch };
    if (patch.focus !== undefined || cfg.duration !== this.cfg.duration) {
      cfg.focus = normalizeFocus(cfg.focus, cfg.duration);
      this.track = focusTrack(cfg.focus);
    }
    this.cfg = cfg;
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

  setSource(src: ScreenSource | null, release?: (source: ScreenSource) => void) {
    const next = src ?? this.demo;
    if (this.source !== this.demo && this.source !== next) {
      this.source.onUpdate = undefined;
      if (release) release(this.source);
      else this.source.dispose();
    }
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

  private deviceFor(kind: DeviceKind, finish = this.cfg.finish, url = this.cfg.url): Device {
    const key = `${kind}|${finish}|${kind === 'browser' ? url : ''}`;
    let d = this.built.get(key);
    if (d) {
      this.built.delete(key);
    } else {
      // Materials pick up the environment at construction; each Stage owns its own GL context.
      Device.env = this.set.environment;
      d = makeDevice(kind, finish, url);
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
  async prewarm(kinds: DeviceKind[], finish = this.cfg.finish, url = this.cfg.url) {
    for (const k of kinds) {
      const d = this.deviceFor(k, finish, url);
      if (this.devices.includes(d)) continue;
      await this.renderer.compileAsync(d, this.camera, this.scene);
      await this.set.compileReflection(this.renderer, d, this.camera);
      // Its geometry may need a depth-pass variant the current cast didn't.
      // A cut can select this device while its shaders are compiling.
      if (this.devices.includes(d) || d.parent) continue;
      this.scene.add(d);
      const shadows = this.set.shadows.compile(this.renderer, this.scene);
      this.scene.remove(d);
      await shadows;
    }
  }

  /** Upload the first screen texture during lookahead so the cut only binds it. */
  prewarmSource(source: ScreenSource | null, kinds: DeviceKind[] = []) {
    if (source) {
      this.renderer.initTexture(source.texture);
      return;
    }
    if (this.source !== this.demo) {
      this.demo.seek(0);
      this.mobileDemo?.seek(0);
    }
    this.renderer.initTexture(this.demo.texture);
    if (kinds.includes('phone') && this.mobileDemo) this.renderer.initTexture(this.mobileDemo.texture);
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
    const { width: w, height: h } = this;
    const text = this.layoutText();
    if (text?.beside) {
      // Make room for a side title: render the left part of a wider virtual view, which
      // puts the device in the right part, and frame it to that part.
      cam.aspect = (w + text.shift) / h;
      cam.setViewOffset(w + text.shift, h, 0, 0, w, h);
      this.fitAspect = (w * 0.56) / h;
    } else if (text) {
      // Make room for a title above: render the top part of a taller virtual view.
      cam.aspect = w / (h + text.shift);
      cam.setViewOffset(w, h + text.shift, 0, 0, w, h);
      this.fitAspect = cam.aspect;
    } else {
      cam.aspect = w / h;
      if (cam.view) cam.clearViewOffset();
      this.fitAspect = cam.aspect;
    }
    cam.zoom = text?.zoom ?? 1;
    const s = this.shotObj;
    s.t = t;
    s.duration = this.cfg.duration;
    s.p = Math.min(1, Math.max(0, t / this.cfg.duration));
    s.exposure = 1;
    s.glint = -1;
    s.aperture = 1;
    getPreset(this.cfg.preset).apply(s);
    const weight = this.track.length && this.focusMove.sample(this.track, t);
    const push = weight && this.focusMove.apply(s, weight);
    this.renderer.toneMappingExposure = s.exposure;
    GLINT.value = s.glint > 0 && s.glint < 1 ? -0.3 + s.glint * 1.6 : -9;
    // The studio lights drift a little through every shot, so reflections slide along the metal.
    this.scene.environmentRotation.y = (s.p - 0.5) * 0.6;
    cam.updateProjectionMatrix();
    if (push && text) {
      // Release the off-centre title composition as the feature takes the frame.
      cam.projectionMatrix.elements[8] *= 1 - push;
      cam.projectionMatrix.elements[9] *= 1 - push;
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    }
    for (const d of this.devices) d.refreshScreen();
    return push;
  }

  private draw(t: number) {
    this.overlayOpacity = 1 - this.pose(t);
    this.set.update(this.renderer);
    this.renderer.render(this.scene, this.camera);
    this.drawOverlay(t);
  }

  /** Pick on the sharp, centre-shutter pose, even after paused lens refinement. */
  pickScreen(t: number, x: number, y: number) {
    this.pose(t);
    this.camera.updateMatrixWorld();
    this.scene.updateMatrixWorld();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), this.camera);
    const hit = ray.intersectObjects(this.devices, true)[0];
    if (hit?.object !== this.devices[0].screenMesh || !hit.uv) return null;
    return { x: hit.uv.x, y: 1 - hit.uv.y };
  }

  /**
   * One sub-frame of the cinematic render: the scene a fraction of a frame from t (motion
   * blur), seen from a point on the lens aperture (depth of field). Moving the camera
   * across the aperture while shearing the frustum keeps the focus plane fixed, the way
   * a real lens does: everything nearer or farther smears into a soft disc.
   */
  private drawSample(t: number, i: number) {
    const [dt, ax, ay] = lensSample(i, _lens);
    const push = this.pose(t + dt * (0.5 / this.shutterFps));
    // Titles are composited once, at the centre of the shutter (sample zero).
    if (i === 0) this.overlayOpacity = 1 - push;
    const cam = this.camera;
    const s = this.shotObj;
    cam.updateMatrixWorld();
    const depth = -_v.copy(s.focus).applyMatrix4(cam.matrixWorldInverse).z;
    const radius = APERTURE * depth * s.aperture;
    if (radius > 1e-5 && depth > 0.01 && (ax || ay)) {
      const dx = ax * radius;
      const dy = ay * radius;
      cam.position.addScaledVector(_v.setFromMatrixColumn(cam.matrixWorld, 0), dx);
      cam.position.addScaledVector(_v.setFromMatrixColumn(cam.matrixWorld, 1), dy);
      cam.updateMatrixWorld();
      const e = cam.projectionMatrix.elements;
      e[8] -= (e[0] * dx) / depth;
      e[9] -= (e[5] * dy) / depth;
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    }
    this.set.update(this.renderer);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, cam);
  }

  private accumulator() {
    const { width, height } = this;
    if (!this.acc || !this.acc.fits(width, height)) {
      this.acc?.dispose();
      this.acc = new Accumulator(width, height);
    }
    return this.acc;
  }

  /** Render the finished frame at t with `samples` sub-frames averaged. */
  private drawCinematic(t: number, samples: number) {
    const acc = this.accumulator();
    acc.count = 0;
    for (let i = 0; i < samples; i++) {
      this.drawSample(t, i);
      acc.push(this.renderer);
    }
    acc.show(this.renderer);
    this.drawOverlay(t);
    this.refineKey = '';
  }

  /**
   * Progressive refinement for a paused preview: each call adds one sub-frame and shows
   * the average so far, converging on exactly what export renders. Returns true when done.
   * `key` names everything that would change the picture; a new key starts over.
   */
  refine(t: number, key: string, samples = REFINE_SAMPLES): boolean {
    const acc = this.accumulator();
    const full = `${key}|${t}|${this.width}x${this.height}`;
    if (full !== this.refineKey) {
      this.refineKey = full;
      acc.count = 0;
    }
    if (acc.count >= samples) return true;
    this.source.tick?.(t);
    if (this.usesMobileDemo()) this.mobileDemo!.tick(t);
    this.drawSample(t, acc.count);
    acc.push(this.renderer);
    acc.show(this.renderer);
    this.drawOverlay(t);
    return acc.count >= samples;
  }

  /** Fast path for live preview. */
  renderLive(t: number) {
    this.source.tick?.(t);
    if (this.usesMobileDemo()) this.mobileDemo!.tick(t);
    this.refineKey = '';
    this.draw(t);
  }

  /** Exact path for export: waits until the media shows precisely time t. */
  async renderExact(t: number, samples = this.samples) {
    await this.source.seek(t);
    if (this.usesMobileDemo()) this.mobileDemo!.seek(t);
    if (samples > 1) this.drawCinematic(t, samples);
    else this.draw(t);
  }

  async beginExport(fps: number, duration: number) {
    this.shutterFps = fps;
    const total = Math.max(1, Math.round(duration * fps));
    const times = Array.from({ length: total }, (_, i) => i / fps);
    await this.source.beginExport?.(times);
  }

  endExport() {
    this.source.endExport?.();
  }

  /** Titles beside the device: asked for, or a portrait device in a landscape frame. */
  private titleBeside() {
    const { layout } = this.cfg;
    const wide = this.width / this.height;
    // Dive ends with the screen filling the frame, centred: a side title would push it off.
    if (layout === 'above' || this.cfg.preset === 'dive') return false;
    if (layout === 'beside') return wide >= 0.99;
    return wide >= 1.3 && this.devices.every((d) => d.portrait);
  }

  /** Wrap, size and place the titles for the current frame; cached until text or size changes. */
  private layoutText(): TextLayout | null {
    const { title, subtitle } = this.cfg;
    if (!title && !subtitle) return null;
    const { width: w, height: h } = this;
    const beside = this.titleBeside();
    // A wide device in a tall frame leaves the top third empty: bring the title down to it.
    const low = w / h < 0.7 && !this.devices.every((d) => d.portrait);
    const key = `${title}\n${subtitle}\n${w}x${h}\n${beside}\n${low}`;
    if (key === this.textKey && this.text) return this.text;
    this.textKey = key;
    const c = this.octx as Ctx2D;
    c.save();
    let out: TextLayout;
    if (beside) {
      const maxW = w * 0.4;
      const t = title ? fitBlock(c, title, setTitleFont, Math.round(Math.min(h * 0.08, w * 0.05)), maxW, [[3, 0.6]], 1.08) : null;
      const sub = subtitle ? fitBlock(c, subtitle, setSubFont, Math.round(Math.min(h * 0.03, w * 0.019)), maxW, [[3, 0.8]], 1.4) : null;
      const gap = t && sub ? t.size * 0.6 : 0;
      // Cap height is about 0.72 of the size: centre the block on the inked area.
      const tH = t ? (t.lines.length - 1) * t.lead + t.size * 0.74 : 0;
      const sH = sub ? (sub.lines.length - 1) * sub.lead + sub.size * 0.74 : 0;
      const top = (h - (tH + gap + sH)) / 2;
      out = {
        beside,
        title: t,
        sub,
        x: Math.round(w * 0.075),
        titleY: top + (t ? t.size * 0.74 : 0),
        subY: top + tH + gap + (sub ? sub.size * 0.74 : 0),
        shift: w * 0.42,
        zoom: 1,
      };
    } else {
      const unit = Math.min(w, h * 1.25);
      const maxW = w * 0.86;
      const t = title ? fitBlock(c, title, setTitleFont, Math.round(unit * 0.054), maxW, [[1, 0.78], [2, 0.6], [3, 0.5]], 1.1) : null;
      const sub = subtitle ? fitBlock(c, subtitle, setSubFont, Math.round(unit * 0.022), maxW * 0.92, [[1, 0.85], [2, 0.75]], 1.4) : null;
      const titleY = h * (low ? 0.24 : 0.118);
      const lastTitle = t ? titleY + (t.lines.length - 1) * t.lead : titleY;
      // Each extra line pushes the device down a little and makes it a little smaller.
      const extra = (t ? (t.lines.length - 1) * t.lead : 0) + (sub ? (sub.lines.length - 1) * sub.lead : 0);
      const shift = h * 0.085 + extra;
      out = {
        beside,
        title: t,
        sub,
        x: w / 2,
        titleY,
        subY: lastTitle + (t ? t.size * 0.85 : unit * 0.046),
        shift,
        zoom: ((0.94 * h * 1.085) / (h + shift)) * (1 - extra / h),
      };
    }
    c.restore();
    this.text = out;
    return out;
  }

  private drawOverlay(t: number) {
    const text = this.layoutText();
    // Words rise out of a mask one after another; the subtitle follows the last word.
    const words = text?.title ? text.title.lines.reduce((n, l) => n + l.split(' ').length, 0) : 0;
    const subStart = TITLE_START + words * WORD_STAGGER + 0.2;
    const done = t >= subStart + 0.9;
    const opacity = this.overlayOpacity;
    const key = text ? `${this.textKey}
${this.cfg.background}
${done ? 'done' : t.toFixed(4)}` : '';
    if (key === this.overlayKey && opacity === this.paintedOpacity) return;
    this.paintedOpacity = opacity;
    this.overlayKey = key;
    const o = this.overlay;
    this.titled = !!key;
    // Without titles the overlay shrinks to 1 px and leaves the compositor: no full-size
    // buffer to reallocate on every resize, and no transparent layer to blend each frame.
    o.hidden = !key;
    if (!text) {
      if (o.width !== 1) o.width = o.height = 1;
      return;
    }
    const ctx = this.octx as Ctx2D;
    const { width: w, height: h } = this;
    if (o.width !== w || o.height !== h) {
      o.width = w; // resizing also clears it
      o.height = h;
    } else {
      ctx.clearRect(0, 0, w, h);
    }
    if (opacity === 0) return;
    const light = getBackdrop(this.cfg.background).light;
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = light ? '#151515' : '#f4f4f4';
    if (text.title) {
      const b = text.title;
      setTitleFont(ctx, b.size);
      const space = ctx.measureText(' ').width;
      let n = 0;
      b.lines.forEach((line, i) => {
        const y = text.titleY + i * b.lead;
        let x = text.beside ? text.x : text.x - ctx.measureText(line).width / 2;
        ctx.save();
        // The mask: a band around this line, so each word slides up from below its baseline.
        ctx.beginPath();
        ctx.rect(0, y - b.size * 1.05, w, b.size * 1.33);
        ctx.clip();
        for (const word of line.split(' ')) {
          const k = easeOutQuint(range(t, TITLE_START + n * WORD_STAGGER, TITLE_START + n * WORD_STAGGER + 0.95));
          n++;
          if (k > 0) {
            ctx.globalAlpha = opacity * Math.min(1, k * 1.6);
            ctx.fillText(word, x, y + (1 - k) * b.size * 0.9);
          }
          x += ctx.measureText(word).width + space;
        }
        ctx.restore();
      });
    }
    if (text.sub) {
      const b = text.sub;
      const k = easeOutCubic(range(t, text.title ? subStart : TITLE_START, (text.title ? subStart : TITLE_START) + 0.9));
      ctx.globalAlpha = opacity * k * 0.74;
      ctx.textAlign = text.beside ? 'left' : 'center';
      setSubFont(ctx, b.size);
      const dy = (1 - k) * b.size * 0.7;
      b.lines.forEach((line, i) => ctx.fillText(line, text.x, text.subY + i * b.lead + dy));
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
    this.acc?.dispose();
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
