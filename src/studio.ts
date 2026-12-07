/*
 * The studio: a viewer, a shot strip, a timeline and an inspector around one
 * Stage.
 *
 * Performance model
 *  - Render on demand. Nothing draws unless the clip is playing or something
 *    changed; an idle studio costs zero GPU time.
 *  - A governor watches frame intervals and trades pixel density for frame
 *    rate, so playback holds 60 fps (or the display's rate) on modest GPUs.
 *  - Per-frame work is allocation-free; DOM writes happen only when the
 *    displayed frame number changes.
 *  - A single scene uses a preview still. Reels render their scene cards during idle time.
 */
import { REPO_URL } from './config';
import { focusTuple, normalizeFocus } from '../cli/focus.mjs';
import { BACKDROPS, backdropSwatch, getBackdrop, isCustomColor } from './engine/backdrops';
import { FINISH_LIST, type DeviceKind, type Finish } from './engine/devices';
import { canExportInBrowser, exportPng, exportReel, exportVideo, musicFormatProblem, reelDip, supportsVideo, type ExportOptions, type ReelTransition, type VideoFormat } from './engine/exporter';
import { ImageSource, type ScreenSource } from './engine/media';
import { decodeSong, musicTiming, songStart, type MusicSync, type Song } from './engine/music';
import { MusicPreview, drawWaveform, waveformPeaks } from './studio-music';
import { Lookahead, openMedia, type SceneMedia } from './studio-media';
import { shotDiagram, suggestedShots } from './studio-shots';
import { PRESETS, getPreset } from './engine/presets';
import { DEFAULT_CONFIG, MAX_ZOOM, MIN_ZOOM, Stage, TITLE_LAYOUTS, type StageConfig, type TitleLayout } from './engine/stage';

type Aspect = '16:9' | '9:16' | '1:1' | '4:5';
type Res = 720 | 1080 | 1440 | 2160;
type Rate = 60 | 120;

interface State extends StageConfig {
  aspect: Aspect;
  res: Res;
  fps: Rate;
  /** Motion blur and depth of field on export (and on a paused preview). */
  blur: boolean;
}

type SceneSettings = Omit<StageConfig, 'layout' | 'zoom'>;
interface Scene {
  settings: SceneSettings;
  media: SceneMedia | null;
  lengthTouched: boolean;
  duration: number;
  start: number;
  thumb: HTMLCanvasElement;
}

const ASPECTS: Record<Aspect, [number, number]> = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5] };
const ASPECT_IDS = Object.keys(ASPECTS) as Aspect[];
const RESOLUTIONS: { value: Res; name: string }[] = [
  { value: 720, name: '720p' },
  { value: 1080, name: '1080p' },
  { value: 1440, name: '1440p' },
  { value: 2160, name: '4K' },
];
const RATES: Rate[] = [60, 120];
const DEVICES: { id: DeviceKind; name: string }[] = [
  { id: 'laptop', name: 'Laptop' },
  { id: 'phone', name: 'Phone' },
  { id: 'tablet', name: 'Tablet' },
  { id: 'browser', name: 'Browser' },
  { id: 'window', name: 'Window' },
];
const DEFAULTS: State = { ...DEFAULT_CONFIG, aspect: '16:9', res: 1080, fps: 60, blur: true };
/** Sub-frames per exported frame with blur on, and for a saved still (smoother bokeh). */
const EXPORT_SAMPLES = 8;
const STILL_SAMPLES = 24;
/** Until you pick an aspect ratio, each device starts in the one it suits. */
const aspectFor = (device: DeviceKind): Aspect => (device === 'phone' ? '9:16' : '16:9');
const LAYOUT_NAMES: Record<TitleLayout, string> = { auto: 'Auto', above: 'Above', beside: 'Beside' };
/** The custom backdrop swatch's colour before you pick one. */
const CUSTOM_START = '#5e6b78';
const MIN_LEN = 2;
const MAX_LEN = 15;
/** Preview pixel budget, about 2560 × 1600. More is invisible in a preview and costs frames. */
const MAX_PREVIEW_PIXELS = 4.1e6;

const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl';

// ---------------------------------------------------------------- icons

const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"';
const ICON = {
  logo: '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M7.5 8.5 25.5 6v15.5L7.5 24Z" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round"/><path d="m12.5 27.5 9-1.3" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
  laptop: `<svg viewBox="0 0 20 20" ${STROKE} aria-hidden="true"><path d="M4.5 13.25v-8a.75.75 0 0 1 .75-.75h9.5a.75.75 0 0 1 .75.75v8"/><path d="M2.5 13.25h15l-.55 1.35a1 1 0 0 1-.93.65H3.98a1 1 0 0 1-.93-.65Z"/></svg>`,
  phone: `<svg viewBox="0 0 20 20" ${STROKE} aria-hidden="true"><rect x="6" y="2.5" width="8" height="15" rx="2"/><path d="M9 4.75h2"/></svg>`,
  tablet: `<svg viewBox="0 0 20 20" ${STROKE} aria-hidden="true"><rect x="3.75" y="3" width="12.5" height="14" rx="1.75"/></svg>`,
  browser: `<svg viewBox="0 0 20 20" ${STROKE} aria-hidden="true"><rect x="2.5" y="4" width="15" height="12" rx="1.5"/><path d="M2.5 7.25h15"/></svg>`,
  window: `<svg viewBox="0 0 20 20" ${STROKE} aria-hidden="true"><rect x="2.5" y="4" width="15" height="12" rx="2.5"/><path d="M6 7.5h.01m2.5 0h.01m2.5 0h.01"/></svg>`,
  play: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.75 3.1v9.8a.75.75 0 0 0 1.14.64l7.9-4.9a.75.75 0 0 0 0-1.28l-7.9-4.9a.75.75 0 0 0-1.14.64Z"/></svg>',
  pause: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3.75" y="3" width="3" height="10" rx=".75"/><rect x="9.25" y="3" width="3" height="10" rx=".75"/></svg>',
  still: `<svg viewBox="0 0 16 16" ${STROKE} aria-hidden="true"><path d="M2.25 5.5V4A1.75 1.75 0 0 1 4 2.25h1.5m5 0H12A1.75 1.75 0 0 1 13.75 4v1.5m0 5V12A1.75 1.75 0 0 1 12 13.75h-1.5m-5 0H4A1.75 1.75 0 0 1 2.25 12v-1.5"/><circle cx="8" cy="8" r="2"/></svg>`,
  link: `<svg viewBox="0 0 16 16" ${STROKE} aria-hidden="true"><path d="M6.75 9.25a2.5 2.5 0 0 0 3.54 0l2.12-2.12a2.5 2.5 0 0 0-3.54-3.54l-.53.53"/><path d="M9.25 6.75a2.5 2.5 0 0 0-3.54 0L3.59 8.87a2.5 2.5 0 0 0 3.54 3.54l.53-.53"/></svg>`,
  keys: `<svg viewBox="0 0 16 16" ${STROKE} aria-hidden="true"><rect x="1.75" y="3.75" width="12.5" height="8.5" rx="1.5"/><path d="M4.5 6.6h0m2.5 0h0m2.5 0h0m2.5 0h0M5 9.4h6"/></svg>`,
  github:
    '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0c4.42 0 8 3.58 8 8a8.01 8.01 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.99 7.99 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>',
};

function aspectIcon(a: Aspect) {
  const [w, h] = ASPECTS[a];
  const k = 12.5 / Math.max(w, h);
  const rw = w * k;
  const rh = h * k;
  return `<svg viewBox="0 0 20 20" ${STROKE} aria-hidden="true"><rect x="${(10 - rw / 2).toFixed(2)}" y="${(10 - rh / 2).toFixed(2)}" width="${rw.toFixed(2)}" height="${rh.toFixed(2)}" rx="1.25"/></svg>`;
}

// ---------------------------------------------------------------- helpers

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const kbd = (keys: string) =>
  keys
    .split(' ')
    .map((k) => `<kbd>${esc(k)}</kbd>`)
    .join(' ');
const radio = (value: string, inner: string, attrs = '') =>
  `<button type="button" role="radio" aria-checked="false" tabindex="-1" data-value="${esc(value)}" ${attrs}>${inner}</button>`;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const NBSP = ' ';

/** 2.4 → "0:02.40" */
function fmtTime(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
}
/** 6 → "6 s", 6.5 → "6.5 s" */
const fmtSeconds = (s: number) => `${Number.isInteger(s) ? s : s.toFixed(1)}${NBSP}s`;
/** 42.3 → "0:42" */
const fmtSceneLength = (s: number) => `${Number(s.toFixed(3))}${NBSP}s`;
const fmtClock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const fmtBytes = (b: number) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))}${NBSP}KB` : `${(b / 1e6).toFixed(b < 1e8 ? 1 : 0)}${NBSP}MB`);
const errorText = (err: unknown) =>
  err instanceof Error && err.message ? err.message : 'Something went wrong. Try again, or use the command-line tool.';

function outputSize(s: Pick<State, 'aspect' | 'res'>) {
  const [a, b] = ASPECTS[s.aspect];
  const even = (n: number) => Math.round(n / 2) * 2; // H.264 wants even dimensions
  return a >= b ? { width: even((s.res * a) / b), height: s.res } : { width: s.res, height: even((s.res * b) / a) };
}

const sceneSettings = (s: StageConfig): SceneSettings => ({
  preset: s.preset,
  device: s.device,
  finish: s.finish,
  background: s.background,
  title: s.title,
  subtitle: s.subtitle,
  url: s.url,
  windowBar: s.windowBar,
  duration: s.duration,
  focus: s.focus,
});

const stageConfig = (s: State): StageConfig => ({ ...sceneSettings(s), layout: s.layout, zoom: s.zoom });

function makeScene(settings: SceneSettings): Scene {
  const thumb = document.createElement('canvas');
  thumb.width = 168;
  thumb.height = 96;
  thumb.setAttribute('aria-hidden', 'true');
  return { settings, duration: settings.duration, lengthTouched: settings.duration !== getPreset(settings.preset).duration, media: null, start: 0, thumb };
}

function imageSize(img: CanvasImageSource): [number, number] {
  if (img instanceof HTMLImageElement) return [img.naturalWidth, img.naturalHeight];
  if (img instanceof HTMLVideoElement) return [img.videoWidth, img.videoHeight];
  const s = img as unknown as { width: number; height: number };
  return [s.width, s.height];
}

/** Draw `img` to fill w × h, cropping like the device screens do (top-aligned). */
function drawCover(ctx: CanvasRenderingContext2D, img: CanvasImageSource, w: number, h: number) {
  const [iw, ih] = imageSize(img);
  if (!iw || !ih) return;
  const k = Math.max(w / iw, h / ih);
  ctx.drawImage(img, (w - iw * k) / 2, 0, iw * k, ih * k);
}

/** A small still copy of a source, so the thumbnail Stage never shares live media. */
function posterOf(src: ScreenSource) {
  const [w, h] = imageSize(src.image);
  const k = Math.min(1, 1280 / Math.max(w, h, 1));
  const c = document.createElement('canvas');
  c.width = Math.max(2, Math.round(w * k));
  c.height = Math.max(2, Math.round(h * k));
  c.getContext('2d')!.drawImage(src.image, 0, 0, c.width, c.height);
  return c;
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const whenIdle = (fn: () => void) => {
  if ('requestIdleCallback' in window) requestIdleCallback(() => fn(), { timeout: 250 });
  else setTimeout(fn, 32);
};

async function fontsReady() {
  if (!document.fonts) return;
  await Promise.race([document.fonts.load('600 16px "Archivo Variable"'), new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
}

function readHash(q: URLSearchParams, report: (message: string) => void): Partial<State> {
  const s: Partial<State> = {};
  const shot = q.get('shot');
  if (shot && PRESETS.some((p) => p.id === shot)) s.preset = shot;
  const device = q.get('device');
  if (DEVICES.some((d) => d.id === device)) s.device = device as DeviceKind;
  const finish = q.get('finish');
  if (FINISH_LIST.some((f) => f.id === finish)) s.finish = finish as Finish;
  const bg = q.get('bg');
  if (bg && (BACKDROPS.some((b) => b.id === bg) || isCustomColor(bg))) s.background = bg.toLowerCase();
  const title = q.get('title');
  if (title !== null) s.title = title.slice(0, 80);
  const sub = q.get('sub');
  if (sub !== null) s.subtitle = sub.slice(0, 120);
  const url = q.get('url');
  if (url !== null) s.url = url.slice(0, 60);
  if (q.get('window-bar') === '1') s.windowBar = true;
  const len = Number(q.get('len'));
  if (len >= MIN_LEN && len <= MAX_LEN) s.duration = Math.round(len * 2) / 2;
  const focus = q.getAll('focus');
  if (focus.length) {
    s.duration ??= getPreset(s.preset ?? DEFAULTS.preset).duration;
    try {
      s.focus = normalizeFocus(focus.map(focusTuple), s.duration);
    } catch (err) {
      report(errorText(err));
    }
  }
  const layout = q.get('layout');
  if (TITLE_LAYOUTS.includes(layout as TitleLayout)) s.layout = layout as TitleLayout;
  const zoom = Number(q.get('zoom'));
  if (zoom >= MIN_ZOOM && zoom <= MAX_ZOOM) s.zoom = Math.round(zoom * 100) / 100;
  const ar = q.get('ar');
  if (ASPECT_IDS.includes(ar as Aspect)) s.aspect = ar as Aspect;
  const res = Number(q.get('res'));
  if (RESOLUTIONS.some((r) => r.value === res)) s.res = res as Res;
  if (q.get('blur') === '0') s.blur = false;
  const fps = Number(q.get('fps'));
  if (RATES.includes(fps as Rate)) s.fps = fps as Rate;
  return s;
}

function sceneParams(scene: Scene) {
  const s = scene.settings;
  const q = new URLSearchParams();
  if (s.preset !== DEFAULTS.preset) q.set('shot', s.preset);
  if (s.device !== DEFAULTS.device) q.set('device', s.device);
  if (s.finish !== DEFAULTS.finish) q.set('finish', s.finish);
  if (s.background !== DEFAULTS.background) q.set('bg', s.background);
  if (s.title) q.set('title', s.title);
  if (s.subtitle) q.set('sub', s.subtitle);
  if (s.url !== DEFAULTS.url) q.set('url', s.url);
  if (s.windowBar) q.set('window-bar', '1');
  if (s.duration !== getPreset(s.preset).duration) q.set('len', String(s.duration));
  for (const z of s.focus) q.append('focus', [z.at, z.x, z.y, z.scale, z.hold].join(','));
  return q;
}

// ---------------------------------------------------------------- radio groups

const radios = (group: HTMLElement) => group.querySelectorAll<HTMLElement>('[role="radio"]');

/** Reflect the selected value: aria-checked, roving tabindex, and --i for sliding indicators. */
function check(group: HTMLElement, value: string) {
  let index = 0;
  radios(group).forEach((b, i) => {
    const on = b.dataset.value === value;
    if (on) index = i;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  group.style.setProperty('--i', String(index));
}

/** WAI-ARIA radio group: click, or arrows / Home / End to move and select. */
function onRadio(group: HTMLElement, select: (value: string) => void) {
  group.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[role="radio"]');
    if (b?.dataset.value) select(b.dataset.value);
  });
  group.addEventListener('keydown', (e) => {
    if (e.altKey) return;
    const items = [...radios(group)].filter(item => !item.closest('[hidden]'));
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const last = items.length - 1;
    let j = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = i === last ? 0 : i + 1;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = i === 0 ? last : i - 1;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = last;
    if (j < 0) return;
    e.preventDefault();
    e.stopPropagation();
    items[j].focus();
    select(items[j].dataset.value!);
  });
}

// ---------------------------------------------------------------- tooltips & toasts

/** Hover tooltips: a deliberate delay for the first, instant follow-ups while moving along a toolbar. */
function tooltips(tip: HTMLElement) {
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return () => {};
  let timer = 0;
  let current: HTMLElement | null = null;
  let hiddenAt = -1e9;
  const show = (el: HTMLElement, instant: boolean) => {
    current = el;
    tip.textContent = el.dataset.tip ?? '';
    if (el.dataset.kbd) {
      const k = document.createElement('kbd');
      k.textContent = el.dataset.kbd;
      tip.append(k);
    }
    tip.classList.toggle('instant', instant);
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const x = clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8);
    const y = r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8;
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    tip.classList.add('on');
  };
  const hide = () => {
    clearTimeout(timer);
    if (current) hiddenAt = performance.now();
    current = null;
    tip.classList.remove('on');
  };
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const el = (e.target as Element).closest<HTMLElement>('[data-tip]');
    if (!el || el === current) return;
    clearTimeout(timer);
    if (performance.now() - hiddenAt < 400) show(el, true);
    else timer = window.setTimeout(() => show(el, false), 450);
  });
  document.addEventListener('pointerout', (e) => {
    const el = (e.target as Element).closest<HTMLElement>('[data-tip]');
    if (el && !el.contains(e.relatedTarget as Node | null)) hide();
  });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  window.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
  return hide;
}

function toaster(host: HTMLElement) {
  return (message: string, kind: 'info' | 'error' = 'info') => {
    const el = document.createElement('div');
    el.className = kind === 'error' ? 'toast error' : 'toast';
    el.textContent = message;
    host.append(el);
    while (host.childElementCount > 3) host.firstElementChild!.remove();
    window.setTimeout(() => el.remove(), kind === 'error' ? 7000 : 4000);
  };
}

// ---------------------------------------------------------------- governor

/**
 * One playback budget per canvas layout. A real drop at 1x is required before
 * going below it. Probe the GPU after a quiet period, since vsync hides spare time.
 */
class Governor {
  full = 1;
  ratio = 1;
  private layout?: { ratio: number; retried: boolean };
  private layouts = new Map<string, { ratio: number; retried: boolean }>();
  private prev = 0;
  private since = 0;
  private frames = 0;
  private late = 0;
  private slow = 0;
  private quietSince = 0;
  private lastProbe = 0;

  setLayout(width: number, height: number, dpr: number) {
    const key = `${width}x${height}@${dpr}`;
    this.full = Math.min(dpr, Math.sqrt(MAX_PREVIEW_PIXELS / (width * height)));
    if (!this.layouts.has(key)) this.layouts.set(key, { ratio: this.full, retried: false });
    const layout = this.layouts.get(key)!;
    if (layout === this.layout) return;
    this.layout = layout;
    this.ratio = layout.ratio;
    this.reset();
  }

  reset() {
    this.prev = this.since = this.frames = this.late = this.slow = this.quietSince = 0;
  }

  /** A startup estimate affects playback only, and cannot go below 1x. */
  seed(cost: number) {
    if (cost > 15) this.use(Math.max(1, this.full * Math.sqrt(12 / cost)));
  }

  private use(ratio: number) {
    this.ratio = Math.min(this.full, ratio);
    if (this.layout) this.layout.ratio = this.ratio;
    this.reset();
  }

  tick(now: number) {
    const dt = now - this.prev;
    if (!this.prev || dt > 250) {
      this.reset();
      this.prev = this.since = now;
      return;
    }
    this.prev = now;
    this.frames++;
    if (dt > 21) this.late++;
    const elapsed = now - this.since;
    if (elapsed < 650) return;

    const slow = elapsed / this.frames > 17.3 || this.late > this.frames * 0.18;
    this.since = now;
    this.frames = this.late = 0;
    if (slow) {
      this.quietSince = 0;
      if (++this.slow < 2) return;
      if (this.ratio > 1) this.use(1);
      else if (this.ratio > 0.6) this.use(Math.max(0.6, this.ratio * 0.85));
      return;
    }

    this.slow = 0;
    this.quietSince ||= now;
  }

  wantsProbe(now: number) {
    return this.layout && !this.layout.retried && this.ratio < this.full && this.quietSince &&
      now - this.quietSince >= 6500 && now - this.lastProbe >= 3000;
  }

  probe(gl: WebGL2RenderingContext, start: number, now: number) {
    this.lastProbe = now;
    const layout = this.layout!;
    const quiet = this.quietSince;
    const next = this.ratio < 1 ? Math.min(1, this.full) : this.full;
    // Leave room for browser compositing and a larger back buffer. A fence
    // measures submitted work without blocking the main thread or resizing.
    const deadline = start + 12 * (this.ratio / next) ** 2;
    if (performance.now() >= deadline) return;
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) return;
    gl.flush();
    const poll = () => {
      if (this.layout === layout && this.quietSince === quiet && performance.now() < deadline) {
        const status = gl.clientWaitSync(fence, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) {
          setTimeout(poll, 1);
          return;
        }
        if (status !== gl.WAIT_FAILED) {
          // A single upward trial per layout prevents repeated reallocations.
          layout.retried = true;
          this.use(next);
        }
      }
      gl.deleteSync(fence);
    };
    setTimeout(poll, 1);
  }
}

// ---------------------------------------------------------------- markup

const SHORTCUTS: [string, string][] = [
  ['Play or pause', 'Space'],
  ['Step one frame', '← →'],
  ['Step one second', 'Shift ← →'],
  ['Jump to start or end', 'Home End'],
  ['Move selected scene', 'Alt ← →'],
  ['Pick a shot', '1–9'],
  ['Add a focus zoom', 'F'],
  ['Move a focus marker one frame', '← →'],
  ['Choose a file', `${MOD} O`],
  ['Open export settings', `${MOD} E`],
  ['Show shortcuts', '?'],
  ['Show performance stats', '`'],
];

function template() {
  return `
<h1 class="sr-only">Mockreel</h1>
<header class="bar">
  <div class="mark"><span class="brand-icon">${ICON.logo}</span><span>mockreel</span><span class="brand-divider"></span><span class="brand-studio">Studio</span></div>
  <button class="btn output-button" type="button" data-ref="format" popovertarget="studio-format" aria-label="Output settings">
    <span data-ref="aspectSummary"></span><span class="output-divider"></span><span data-ref="sizeSummary"></span><span class="output-short" data-ref="sizeShort"></span>
    <svg viewBox="0 0 16 16" ${STROKE} aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
  </button>
  <div class="bar-actions">
    <button class="btn quiet share-button" type="button" data-ref="copy" aria-label="Copy link to this setup" data-tip="Copy link to this setup">${ICON.link}<span>Share</span></button>
    <a class="btn quiet github-button" href="${esc(REPO_URL)}" target="_blank" rel="noopener" aria-label="Star Mockreel on GitHub">${ICON.github}<span class="gh-label">Star on GitHub</span></a>
    <button class="btn primary" type="button" data-ref="export" data-tip="Export video" data-kbd="${MOD} E" aria-keyshortcuts="Control+E Meta+E">Export</button>
  </div>
</header>
<div class="format-popover" id="studio-format" data-ref="formatPopover" popover>
  <h2>Output settings</h2>
      <div class="label">Aspect ratio</div>
      <div class="seg" role="radiogroup" aria-label="Aspect ratio" data-ref="aspect" style="--n:${ASPECT_IDS.length}">
        <span class="seg-ind" aria-hidden="true"></span>
        ${ASPECT_IDS.map((a) => radio(a, `${aspectIcon(a)}<span>${a}</span>`)).join('')}
      </div>

        <div class="field"><label for="f-res">Resolution</label><select class="select" id="f-res" data-ref="res">${RESOLUTIONS.map((r) => `<option value="${r.value}">${r.name}</option>`).join('')}</select></div>

</div>
<main class="studio" data-ref="main" data-panel="content">
  <aside class="scene-rail" id="studio-scenes" data-ref="strip" aria-label="Scenes">
    <div class="rail-heading"><h2>Scenes</h2><button type="button" class="icon-btn" data-ref="add" aria-label="Add scene" data-tip="Add scene"><svg viewBox="0 0 16 16" ${STROKE} aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg></button></div>
    <div class="scene-list" role="radiogroup" aria-label="Scenes" data-ref="scenes"></div>
    <div class="scene-tools">
      <button type="button" class="icon-btn" data-ref="duplicate" aria-label="Duplicate selected scene" data-tip="Duplicate selected scene"><svg viewBox="0 0 16 16" ${STROKE} aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10 3H4a1 1 0 0 0-1 1v6"/></svg></button>
      <button type="button" class="icon-btn" data-ref="remove" aria-label="Delete selected scene" data-tip="Delete selected scene"><svg viewBox="0 0 16 16" ${STROKE} aria-hidden="true"><path d="M2.5 4.5h11M6 4V2.5h4V4m-6 2 .6 7h6.8l.6-7"/></svg></button>

    </div>
  </aside>
  <div class="stage-column">
  <section class="viewer" data-ref="viewer" aria-label="Preview">
    <div class="preview-label"><span>Preview</span><span class="caption" data-ref="caption"></span></div>
    <div class="frame" data-ref="frame">
      <canvas data-ref="gl" role="img" aria-label="Video preview. Click to play or pause."></canvas>
      <canvas data-ref="overlay" aria-hidden="true"></canvas>
      <div class="dip" data-ref="dip" hidden aria-hidden="true"></div>
      <p class="frame-msg" data-ref="msg" hidden></p>
    </div>
    <p class="stats" data-ref="stats" hidden></p>
    <div class="drop-veil" aria-hidden="true"><p>Drop to add media</p></div>
  </section>

    <section class="timeline" aria-label="Timeline">
      <div class="transport">
        <button class="icon-btn play-btn" type="button" data-ref="play" aria-label="Play" data-tip="Play" data-kbd="Space" aria-keyshortcuts="Space">${ICON.play}</button>
        <div class="timecode"><span data-ref="now">0:00.00</span><span class="time-separator">/</span><span data-ref="total">0:00.00</span></div>
        <div class="transport-actions">
          <button class="btn quiet still-btn" type="button" data-ref="png" aria-label="Save this frame as PNG" data-tip="Save this frame as PNG">${ICON.still}<span>PNG</span></button>
          <button class="icon-btn" type="button" data-ref="help" aria-label="Keyboard shortcuts" data-tip="Keyboard shortcuts" data-kbd="?">${ICON.keys}</button>
        </div>
      </div>
      <div class="track-area">
        <div class="scrub" data-ref="scrubBox">
          <canvas data-ref="ticks" aria-hidden="true"></canvas>
          <input type="range" data-ref="scrub" min="0" max="1" step="1" value="0" aria-label="Playhead">
        </div>
        <div class="scene-track" role="group" data-ref="sceneTrack" aria-label="Scene blocks"></div>
        <div class="marker-track" role="group" data-ref="markerTrack" aria-label="Focus zooms and music beats"></div>
        <div class="playhead" data-ref="playhead" aria-hidden="true"></div>
      </div>
    </section>
  </div>
  <div class="inspector-tabs" role="tablist" aria-label="Studio panels" data-ref="tabs">
    <button type="button" id="tab-scenes" class="mobile-tab" role="tab" aria-controls="studio-scenes" aria-selected="false" tabindex="-1" data-panel="scenes">Scenes</button>
    <button type="button" id="tab-content" role="tab" aria-controls="studio-content" aria-selected="true" data-panel="content">Content</button>
    <button type="button" id="tab-look" role="tab" aria-controls="studio-look" aria-selected="false" tabindex="-1" data-panel="look">Look</button>
    <button type="button" id="tab-camera" role="tab" aria-controls="studio-camera" aria-selected="false" tabindex="-1" data-panel="camera">Camera</button>
  </div>
  <aside class="inspector" aria-label="Inspector">
    <div class="inspector-panel" id="studio-content" role="tabpanel" aria-labelledby="tab-content" data-inspector="content">
    <section class="group" aria-labelledby="g-screen">
      <h2 id="g-screen">Screen media</h2>
      <div class="media">
        <canvas width="112" height="70" data-ref="mediaThumb" aria-hidden="true"></canvas>
        <div class="media-text"><div class="media-name" data-ref="mediaName"></div><div class="media-meta" data-ref="mediaMeta"></div></div>
      </div>
      <div class="media-actions">
        <button class="drop-zone" type="button" data-ref="choose" data-tip="Choose a video or image" data-kbd="${MOD} O" aria-keyshortcuts="Control+O Meta+O"><svg viewBox="0 0 24 24" ${STROKE} aria-hidden="true"><path d="M12 15V3m-4 4 4-4 4 4M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/></svg><span>Choose a file</span></button>
        <button class="btn quiet" type="button" data-ref="demo" hidden>Use demo</button>
      </div>
      <p class="hint intake-hint">Drop a screen recording or <button class="text-btn" type="button" data-ref="site">paste a URL</button></p>
      <input type="file" data-ref="file" accept="video/*,image/*,.mov,.mkv,.m4v" hidden>
    </section>

    <section class="group" aria-labelledby="g-text">
      <h2 id="g-text">Titles</h2>
      <div class="field"><label for="f-title">Title</label><input class="input" id="f-title" data-ref="title" type="text" maxlength="80" placeholder="Add a headline" autocomplete="off"></div>
      <div class="field"><label for="f-sub">Subtitle</label><input class="input" id="f-sub" data-ref="subtitle" type="text" maxlength="120" placeholder="Add a supporting line" autocomplete="off"></div>
      <div class="label spaced">Title position</div>
      <div class="seg" role="radiogroup" aria-label="Title position" data-ref="layout" style="--n:${TITLE_LAYOUTS.length}">
        <span class="seg-ind" aria-hidden="true"></span>
        ${TITLE_LAYOUTS.map((l) => radio(l, `<span>${LAYOUT_NAMES[l]}</span>`)).join('')}
      </div>
      <p class="hint" data-ref="layoutHint"></p>
    </section>

    <section class="group" aria-labelledby="g-music">
      <h2 id="g-music">Music <span class="value" data-ref="bpm"></span></h2>
      <div class="media-name" data-ref="songName" role="status">No music added</div>
      <div data-ref="musicControls" hidden>
        <canvas class="waveform" data-ref="wave" width="540" height="72" role="img" aria-label="Song waveform with beat and bar marks"></canvas>
        <div class="label spaced"><label for="song-start">Start offset</label><output data-ref="startValue" for="song-start"></output></div>
        <input type="range" id="song-start" min="0" step="0.01" data-ref="musicStart">
        <label class="check"><input type="checkbox" data-ref="autoStart"><span>Auto start on a downbeat</span></label>
        <div class="label spaced"><label for="song-volume">Volume</label><output data-ref="volumeValue" for="song-volume"></output></div>
        <input type="range" id="song-volume" min="0" max="1" step="0.01" value="1" data-ref="volume">
        <div class="label spaced">Sync</div>
        <div class="seg" role="radiogroup" aria-label="Music sync" data-ref="musicSync" style="--n:3">
          <span class="seg-ind" aria-hidden="true"></span>${radio('off', 'Off')}${radio('beat', 'Beat')}${radio('bar', 'Bar')}
        </div>
      </div>
      <div class="media-actions">
        <button class="btn raised" type="button" data-ref="chooseMusic">Choose music…</button>
        <button class="btn quiet" type="button" aria-label="Remove music" data-ref="removeMusic" hidden>Remove</button>
      </div>
      <input type="file" data-ref="songFile" accept="audio/*,.mp3,.m4a,.aac,.wav,.ogg,.opus,.flac" hidden>
    </section>

    </div>
    <div class="inspector-panel" id="studio-look" role="tabpanel" aria-labelledby="tab-look" data-inspector="look" hidden>
    <section class="group" aria-labelledby="g-device">
      <h2 id="g-device">Device</h2>
      <div class="seg" role="radiogroup" aria-label="Device" data-ref="device" style="--n:${DEVICES.length}">
        <span class="seg-ind" aria-hidden="true"></span>
        ${DEVICES.map((d) => radio(d.id, `${ICON[d.id]}<span>${d.name}</span>`)).join('')}
      </div>
      <div class="label spaced">Finish <span class="value" data-ref="finishName"></span></div>
      <div class="swatches" role="radiogroup" aria-label="Finish" data-ref="finish">
        ${FINISH_LIST.map((f) => radio(f.id, '', `class="swatch" aria-label="${f.name}" data-tip="${f.name}" style="background:${f.color}"`)).join('')}
      </div>
      <div class="label spaced"><span>Zoom</span><button class="value reset" type="button" data-ref="zoomValue" aria-label="Reset zoom" data-tip="Reset zoom"></button></div>
      <input type="range" data-ref="zoom" min="${MIN_ZOOM}" max="${MAX_ZOOM}" step="0.01" aria-label="Zoom">
      <div class="field spaced" data-ref="urlField"><label for="f-url">Address bar</label><input class="input" id="f-url" data-ref="url" type="text" inputmode="url" maxlength="60" placeholder="yourapp.com" autocomplete="off" spellcheck="false"></div>
      <div data-ref="windowField" hidden><label class="check spaced"><input type="checkbox" data-ref="windowBar"><span>Window title bar</span></label></div>
    </section>

    <section class="group" aria-labelledby="g-bg">
      <h2 id="g-bg">Backdrop <span class="value" data-ref="bgName"></span></h2>
      <div class="swatches" role="radiogroup" aria-label="Backdrop" data-ref="bg">
        ${BACKDROPS.map((b) => radio(b.id, '', `class="swatch paper${b.color ? '' : ' clear'}" aria-label="${b.name}" data-tip="${b.name}"${b.color ? ` style="background:${backdropSwatch(b)}"` : ''}`)).join('')}
        ${radio(CUSTOM_START, '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 4.5v7M4.5 8h7"/></svg>', 'class="swatch paper custom" aria-label="Custom color" data-tip="Custom color" data-ref="customBg"')}
        <input type="color" class="color-input" data-ref="bgColor" value="${CUSTOM_START}" tabindex="-1" aria-hidden="true">
      </div>
    </section>

    </div>
    <div class="inspector-panel" id="studio-camera" role="tabpanel" aria-labelledby="tab-camera" data-inspector="camera" hidden>
    <section class="group shot-group" aria-labelledby="g-shots">
      <h2 id="g-shots">Camera shots</h2>
      <div data-ref="shots" role="radiogroup" aria-label="Shot">
        <p class="shot-label" data-ref="recommendedLabel">Suggested shots</p>
        <div class="shot-list" data-ref="recommended"></div>
        <button class="text-btn more-shots" type="button" data-ref="moreShots" aria-expanded="false" aria-controls="other-shots">More shots</button>
        <div class="shot-list" id="other-shots" data-ref="otherShots" hidden></div>
      </div>
      <p class="shot-description hint" data-ref="shotDescription"></p>
    </section>
    <section class="group" aria-labelledby="g-length">
      <h2 id="g-length">Timing</h2>
      <div class="label spaced">Length <span class="value" data-ref="lenValue"></span></div>
      <input type="range" data-ref="len" min="${MIN_LEN}" max="${MAX_LEN}" step="0.5" aria-label="Length in seconds">

    </section>
    <section class="group" aria-labelledby="g-focus">
      <h2 id="g-focus">Focus zooms</h2>
      <div data-ref="focusList"></div>
      <button type="button" class="btn raised" data-ref="addFocus" aria-keyshortcuts="F" aria-expanded="false" aria-controls="focus-placement">Add at playhead</button>
      <form id="focus-placement" data-ref="placement" hidden>
        <p class="hint" role="status">Click the device screen or enter a point measured from its top left.</p>
        <div class="row">
          <label class="field">X (%)<input class="input" name="x" type="number" min="0" max="100" step="any" value="50" required></label>
          <label class="field">Y (%)<input class="input" name="y" type="number" min="0" max="100" step="any" value="50" required></label>
        </div>
        <button class="btn raised" type="submit">Place zoom</button>
      </form>
    </section>

    </div>
  </aside>
</main>
<div class="tip" data-ref="tip" aria-hidden="true"></div>
<div class="toasts" data-ref="toasts" role="status" aria-live="polite"></div>
<dialog class="keys" data-ref="keys" aria-labelledby="k-title">
  <div class="dialog-title"><h2 id="k-title">Keyboard shortcuts</h2><form method="dialog"><button type="submit" class="icon-btn" aria-label="Close shortcuts">&times;</button></form></div>
  <dl>${SHORTCUTS.map(([what, keys]) => `<dt>${what}</dt><dd>${kbd(keys)}</dd>`).join('')}</dl>
</dialog>
<dialog class="transition-dialog" data-ref="transitionDialog" aria-labelledby="transition-title">
  <div class="dialog-title"><h2 id="transition-title">Scene transitions</h2><form method="dialog"><button type="submit" class="icon-btn" aria-label="Close scene transitions">&times;</button></form></div>
  <p class="hint">Applies to every cut in this reel.</p>
        <div class="seg" role="radiogroup" aria-label="Transition" data-ref="transition" style="--n:2">
          <span class="seg-ind" aria-hidden="true"></span>${radio('cut', 'Cut')}${radio('dip', 'Dip')}
        </div>

</dialog>
<dialog class="site-dialog" data-ref="siteDialog" aria-labelledby="site-title">
  <div class="dialog-title"><h2 id="site-title">Use a website</h2><form method="dialog"><button type="submit" class="icon-btn" aria-label="Close website setup">&times;</button></form></div>
  <form data-ref="siteForm">
    <label class="field">Website URL<input type="url" class="input" data-ref="siteUrl" placeholder="https://example.com" required></label>
    <p class="hint">Run this command in your terminal.</p>
    <code class="command" data-ref="siteCommand">mockreel site &lt;url&gt;</code>
    <button type="submit" class="btn raised">Copy command</button>
    <p class="hint" data-ref="siteStatus" role="status"></p>
  </form>
</dialog>
<dialog class="export-dialog" data-ref="exportDialog" aria-labelledby="export-title">
  <div class="dialog-title"><h2 id="export-title">Export video</h2><button type="button" class="icon-btn" data-ref="closeExport" aria-label="Close export">&times;</button></div>
  <form data-ref="exportForm">
    <div class="row">
      <label class="field">Format<select class="select" data-ref="videoFormat"><option value="mp4">MP4</option><option value="webm">WebM</option><option value="gif">GIF via CLI</option><option value="other">Other formats via CLI</option></select></label>
      <div class="field"><label for="export-res">Size</label><select class="select" id="export-res" data-ref="exportRes">${RESOLUTIONS.map((r) => `<option value="${r.value}">${r.name}</option>`).join('')}</select></div>
    </div>
    <div class="row spaced">
        <div class="field"><label for="f-fps">Frame rate</label><select class="select" id="f-fps" data-ref="fps">${RATES.map((r) => `<option value="${r}">${r} fps</option>`).join('')}</select></div>

      <label class="field">Quality<select class="select" data-ref="quality"><option value="cinema">Cinematic</option><option value="sharp">Sharp</option></select></label>
    </div>
    <p class="hint export-summary" data-ref="exportSummary"></p>
    <p class="hint" data-ref="formatHint" hidden></p>
    <div class="dialog-actions"><button type="submit" class="btn primary" data-ref="startExport">Export video</button></div>
  </form>
  <section data-ref="exportRun" hidden aria-label="Export progress">
    <div class="export-progress-label"><span data-ref="status" role="status">Preparing export…</span><span data-ref="eta"></span></div>
    <progress data-ref="progress" max="1" value="0" aria-label="Export progress"></progress>
    <p class="hint" data-ref="exportDetails"></p>
    <div class="dialog-actions"><button type="button" class="btn raised" data-ref="cancelExport">Cancel export</button></div>
  </section>
  <section data-ref="exportResult" hidden aria-label="Export result">
    <p class="result-message" data-ref="exportResultText" role="status"></p>
    <div class="dialog-actions"><button type="button" class="btn raised" data-ref="finishExport">Done</button></div>
  </section>
</dialog>
`;
}

function refs(root: HTMLElement) {
  const get = <T extends HTMLElement = HTMLElement>(name: string) => {
    const el = root.querySelector<T>(`[data-ref="${name}"]`);
    if (!el) throw new Error(`Studio markup is missing ${name}`);
    return el;
  };
  return {
    tabs: get('tabs'),
    format: get<HTMLButtonElement>('format'),
    formatPopover: get('formatPopover'),
    aspectSummary: get('aspectSummary'),
    sizeSummary: get('sizeSummary'),
    sizeShort: get('sizeShort'),
    recommended: get('recommended'),
    recommendedLabel: get('recommendedLabel'),
    otherShots: get('otherShots'),
    moreShots: get<HTMLButtonElement>('moreShots'),
    shotDescription: get('shotDescription'),
    sceneTrack: get('sceneTrack'),
    markerTrack: get('markerTrack'),
    playhead: get('playhead'),
    site: get<HTMLButtonElement>('site'),
    siteDialog: get<HTMLDialogElement>('siteDialog'),
    siteForm: get<HTMLFormElement>('siteForm'),
    siteUrl: get<HTMLInputElement>('siteUrl'),
    siteCommand: get('siteCommand'),
    siteStatus: get('siteStatus'),
    exportDialog: get<HTMLDialogElement>('exportDialog'),
    exportForm: get<HTMLFormElement>('exportForm'),
    videoFormat: get<HTMLSelectElement>('videoFormat'),
    exportRes: get<HTMLSelectElement>('exportRes'),
    quality: get<HTMLSelectElement>('quality'),
    exportSummary: get('exportSummary'),
    exportRun: get('exportRun'),
    exportResult: get('exportResult'),
    exportResultText: get('exportResultText'),
    exportDetails: get('exportDetails'),
    startExport: get<HTMLButtonElement>('startExport'),
    closeExport: get<HTMLButtonElement>('closeExport'),
    finishExport: get<HTMLButtonElement>('finishExport'),
    cancelExport: get<HTMLButtonElement>('cancelExport'),
    eta: get('eta'),
    status: get('status'),
    copy: get<HTMLButtonElement>('copy'),
    exportBtn: get<HTMLButtonElement>('export'),
    progress: get<HTMLProgressElement>('progress'),
    main: get('main'),
    viewer: get('viewer'),
    frame: get('frame'),
    gl: get<HTMLCanvasElement>('gl'),
    overlay: get<HTMLCanvasElement>('overlay'),
    msg: get('msg'),
    caption: get('caption'),
    stats: get('stats'),
    dip: get('dip'),
    scenes: get('scenes'),
    strip: get('strip'),

    add: get<HTMLButtonElement>('add'),
    duplicate: get<HTMLButtonElement>('duplicate'),
    remove: get<HTMLButtonElement>('remove'),
    transition: get('transition'),
    transitionDialog: get<HTMLDialogElement>('transitionDialog'),
    shots: get('shots'),
    play: get<HTMLButtonElement>('play'),
    now: get('now'),
    scrubBox: get('scrubBox'),
    ticks: get<HTMLCanvasElement>('ticks'),
    scrub: get<HTMLInputElement>('scrub'),
    total: get('total'),
    png: get<HTMLButtonElement>('png'),
    help: get<HTMLButtonElement>('help'),
    mediaThumb: get<HTMLCanvasElement>('mediaThumb'),
    mediaName: get('mediaName'),
    mediaMeta: get('mediaMeta'),
    choose: get<HTMLButtonElement>('choose'),
    demo: get<HTMLButtonElement>('demo'),
    file: get<HTMLInputElement>('file'),
    songFile: get<HTMLInputElement>('songFile'),
    songName: get('songName'),
    bpm: get('bpm'),
    musicControls: get('musicControls'),
    chooseMusic: get('chooseMusic'),
    removeMusic: get('removeMusic'),
    wave: get<HTMLCanvasElement>('wave'),
    musicStart: get<HTMLInputElement>('musicStart'),
    startValue: get('startValue'),
    volumeValue: get('volumeValue'),
    autoStart: get<HTMLInputElement>('autoStart'),
    volume: get<HTMLInputElement>('volume'),
    musicSync: get('musicSync'),
    device: get('device'),
    finish: get('finish'),
    finishName: get('finishName'),
    bg: get('bg'),
    focusList: get('focusList'),
    addFocus: get<HTMLButtonElement>('addFocus'),
    placement: get<HTMLFormElement>('placement'),
    bgName: get('bgName'),
    customBg: get('customBg'),
    bgColor: get<HTMLInputElement>('bgColor'),
    zoom: get<HTMLInputElement>('zoom'),
    zoomValue: get<HTMLButtonElement>('zoomValue'),
    layout: get('layout'),
    layoutHint: get('layoutHint'),
    title: get<HTMLInputElement>('title'),
    subtitle: get<HTMLInputElement>('subtitle'),
    url: get<HTMLInputElement>('url'),
    urlField: get('urlField'),
    windowField: get('windowField'),
    windowBar: get<HTMLInputElement>('windowBar'),
    aspect: get('aspect'),
    res: get<HTMLSelectElement>('res'),
    fps: get<HTMLSelectElement>('fps'),
    len: get<HTMLInputElement>('len'),
    lenValue: get('lenValue'),
    formatHint: get('formatHint'),
    tip: get('tip'),
    toasts: get('toasts'),
    keys: get<HTMLDialogElement>('keys'),
  };
}

// ---------------------------------------------------------------- studio

export async function mountStudio(root: HTMLElement) {
  root.innerHTML = template();
  const $ = refs(root);
  const mobileLayout = matchMedia('(max-width: 899px)');
  const tabs = [...$.tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const panels = [...root.querySelectorAll<HTMLElement>('[data-inspector]')];
  let inspectorPanel = 'content';

  function showPanel(panel: string) {
    if (panel === 'scenes' && !mobileLayout.matches) panel = inspectorPanel;
    if (panel !== 'scenes') inspectorPanel = panel;
    if ($.main.dataset.panel !== panel) root.querySelector<HTMLElement>('.inspector')!.scrollTop = 0;
    $.main.dataset.panel = panel;
    $.strip.setAttribute('role', mobileLayout.matches ? 'tabpanel' : 'complementary');
    if (mobileLayout.matches) $.strip.setAttribute('aria-labelledby', 'tab-scenes');
    else $.strip.removeAttribute('aria-labelledby');
    for (const tab of tabs) {
      const selected = tab.dataset.panel === panel;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    for (const content of panels) content.hidden = content.dataset.inspector !== panel;
  }

  for (const tab of tabs) tab.addEventListener('click', () => showPanel(tab.dataset.panel!));
  $.tabs.addEventListener('keydown', e => {
    const choices = mobileLayout.matches ? tabs : tabs.slice(1);
    const index = choices.indexOf(e.target as HTMLButtonElement);
    if (index < 0) return;
    let next: number;
    switch (e.key) {
      case 'ArrowLeft': next = (index + choices.length - 1) % choices.length; break;
      case 'ArrowRight': next = (index + 1) % choices.length; break;
      case 'Home': next = 0; break;
      case 'End': next = choices.length - 1; break;
      default: return;
    }
    e.preventDefault();
    showPanel(choices[next].dataset.panel!);
    choices[next].focus();
  });
  mobileLayout.addEventListener('change', () => showPanel($.main.dataset.panel!));
  showPanel('content');

  const shotButtons = new Map(PRESETS.map((preset, index) => {
    const template = document.createElement('template');
    template.innerHTML = radio(preset.id, `${shotDiagram(preset.id)}<span class="shot-name">${esc(preset.name)}</span>`,
      `class="shot" aria-description="${esc(preset.blurb)}" data-kbd="${index + 1}"`);
    return [preset.id, template.content.firstElementChild as HTMLButtonElement];
  }));
  let shotDevice: DeviceKind | undefined;
  let moreShotsOpen = false;

  function updateShots(device: DeviceKind, preset: string) {
    if (shotDevice !== device) {
      shotDevice = device;
      const suggested = suggestedShots(device);
      $.recommended.replaceChildren(...suggested.map(id => shotButtons.get(id)!));
      $.otherShots.replaceChildren(...[...shotButtons].filter(([id]) => !suggested.includes(id)).map(([, button]) => button));
      $.recommendedLabel.textContent = `For ${device}`;
    }
    const inMore = $.otherShots.contains(shotButtons.get(preset)!);
    $.otherShots.hidden = !moreShotsOpen && !inMore;
    $.moreShots.setAttribute('aria-expanded', String(!$.otherShots.hidden));
    $.moreShots.textContent = inMore ? 'More shots · selected' : moreShotsOpen ? 'Fewer shots' : 'More shots';
    $.moreShots.disabled = inMore;
    check($.shots, preset);
    $.shotDescription.textContent = getPreset(preset).blurb;
  }

  $.moreShots.addEventListener('click', () => {
    moreShotsOpen = !moreShotsOpen;
    updateShots(state.device, state.preset);
  });
  for (const event of ['pointerover', 'focusin']) $.shots.addEventListener(event, e => {
    const button = (e.target as Element).closest<HTMLButtonElement>('.shot');
    if (button) $.shotDescription.textContent = getPreset(button.dataset.value!).blurb;
  });
  $.shots.addEventListener('pointerleave', () => { $.shotDescription.textContent = getPreset(state.preset).blurb; });
  $.shots.addEventListener('focusout', e => {
    if (!$.shots.contains(e.relatedTarget as Node)) $.shotDescription.textContent = getPreset(state.preset).blurb;
  });
  const toast = toaster($.toasts);
  const params = new URLSearchParams(location.hash.slice(1));
  const report = (message: string) => toast(message, 'error');
  const first = readHash(params, report);
  if (params.has('s')) first.duration ??= getPreset(first.preset ?? DEFAULTS.preset).duration;
  const state: State = { ...DEFAULTS, ...first };
  const scenes = [makeScene(sceneSettings(state))];
  const prior = sceneParams(scenes[0]);
  for (const delta of params.getAll('s').slice(0, 7)) {
    const changes = new URLSearchParams(delta);
    for (const key of changes.getAll('-')) prior.delete(key);
    changes.delete('-');
    for (const key of new Set(changes.keys())) {
      prior.delete(key);
      for (const value of changes.getAll(key)) prior.append(key, value);
    }
    const settings = readHash(prior, report);
    settings.duration ??= getPreset(settings.preset ?? DEFAULTS.preset).duration;
    scenes.push(makeScene(sceneSettings({ ...DEFAULTS, ...settings })));
  }
  let active = 0;
  let scene = scenes[0];
  let transition: ReelTransition = params.get('tr') === 'd' ? 'dip' : 'cut';
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let aspectTouched = params.has('ar');
  if (!aspectTouched) state.aspect = aspectFor(state.device);

  // Seed text on selection only so inspector updates preserve the typing caret.
  $.title.value = state.title;
  $.subtitle.value = state.subtitle;
  $.url.value = state.url;

  const hideTip = tooltips($.tip);
  const showMessage = (text: string | null) => {
    $.msg.hidden = !text;
    $.msg.textContent = text ?? '';
  };

  // Canvas text (demo app, titles) must not render in a fallback face.
  await fontsReady();

  let stage: Stage;
  try {
    stage = new Stage($.gl, $.overlay);
  } catch {
    showMessage('Mockreel needs WebGL 2. Turn on hardware acceleration in your browser settings, or use the command-line tool.');
    for (const b of [$.exportBtn, $.png, $.play, $.choose, $.add, $.duplicate]) b.disabled = true;
    return;
  }
  stage.configure(stageConfig(state));
  const gov = new Governor();
  const gl = stage.renderer.getContext();

  // -------------------------------------------------------------- playback state

  let t = 0;
  let playing = false;
  let placingAt: number | null = null;
  let lastNow = 0;
  let previewRatio = 1;
  let lastLive = 0; // when the paused preview last drew sharp; refinement waits for scrubbing to settle
  let dirty = true;
  let warmed = false; // nothing draws until shaders are compiled: a draw would wait on them
  let raf = 0;
  let visible = true;
  let exporting = false;
  let abort: AbortController | null = null;
  let cssW = 0;
  let cssH = 0;
  let availW = 0;
  let availH = 0;
  let shownFrame = -1;
  const lookahead = new Lookahead();
  let attached: SceneMedia | null = null;
  let attachedScene: Scene | null = null;
  let loading = false;
  let reelDuration = state.duration;
  let revision = 0;
  let mediaToken = 0;
  let formatProblem = '';
  const preview = new MusicPreview();
  let song: Song | undefined;
  let peaks: Float32Array = new Float32Array(0);
  let songToken = 0, songLoading = false;
  let offset = Math.max(0, Number(params.get('music-start')) || 0);
  let start = 0, volume = 1;
  let autoStart = params.get('auto-start') === '1';
  const sharedSync = params.get('sync');
  let selectedSync: MusicSync | undefined = sharedSync === 'beat' || sharedSync === 'bar' || sharedSync === 'off' ? sharedSync : undefined;
  const syncMode = () => selectedSync ?? (song && scenes.length > 1 ? 'bar' : 'off');
  const musicTrack = () => song && { buffer: song.buffer, start, volume };

  function startMusic() {
    const track = musicTrack();
    if (playing && track) void preview.play(track, reelDuration, scene.start + t).catch(err => {
      setPlaying(false);
      toast(errorText(err), 'error');
    });
  }

  const totalFrames = () => Math.max(1, Math.round(reelDuration * state.fps));

  const hud = {
    on: false,
    frames: 0,
    since: 0,
    show(first: string) {
      const { width, height } = stage.size;
      $.stats.textContent = `${first}\n${width} × ${height} px, ${previewRatio.toFixed(2)}× density`;
    },
    frame(now: number) {
      if (!this.on || !playing) return;
      if (!this.since) {
        this.since = now;
        return;
      }
      this.frames++;
      if (now - this.since < 500) return;
      const fps = (this.frames * 1000) / (now - this.since);
      this.frames = 0;
      this.since = now;
      this.show(`${Math.round(fps)} fps, ${(1000 / fps).toFixed(1)} ms a frame`);
    },
    idle() {
      this.frames = 0;
      this.since = 0;
      if (this.on) this.show('Paused: draws only on change');
    },
    toggle() {
      this.on = !this.on;
      $.stats.hidden = !this.on;
      this.frames = 0;
      this.since = 0;
      if (this.on) this.show(playing ? 'Measuring…' : 'Paused: draws only on change');
    },
  };

  function requestRender() {
    dirty = true;
    if (!raf) raf = requestAnimationFrame(loop);
  }

  function loop(now: number) {
    raf = 0;
    if (exporting || !warmed) return;
    if (playing) {
      // A cold seek can outrun lookahead. Hold the clock until its first frame is ready.
      if (song) {
        if (preview.running) locate(preview.position);
      } else if (lastNow && !loading) {
        t += Math.min(0.1, (now - lastNow) / 1000);
        if (t >= state.duration) locate((scene.start + t) % reelDuration);
      }
      lastNow = now;
      dirty = true;
      if (!raf) raf = requestAnimationFrame(loop);
    }
    if (!visible || loading) return;
    if (!dirty) {
      // Paused: refine toward the exported look, one sub-frame per display frame, once
      // scrubbing has settled. Converges in REFINE_SAMPLES frames, then goes idle.
      if (playing) return;
      if (now - lastLive < 160) {
        raf = requestAnimationFrame(loop);
        return;
      }
      if (!stage.refine(t, String(revision), state.blur)) raf = requestAnimationFrame(loop);
      else hud.idle();
      return;
    }
    dirty = false;
    if (playing) gov.tick(now);
    // Resize and draw together so the cleared backing buffer is never presented.
    applySize();
    stage.shutterFps = state.fps;
    const probe = playing && gov.wantsProbe(now);
    const started = probe ? performance.now() : 0;
    stage.renderLive(t, !playing);
    if (probe && 'fenceSync' in gl) gov.probe(gl, started, now);
    if (previewThumb === scene) {
      previewThumb = null;
      drawSceneThumb(stage, scene.thumb);
    }
    syncTime();
    hud.frame(now);
    if (!playing) {
      hud.idle();
      lastLive = now;
      if (!raf) raf = requestAnimationFrame(loop);
    }
  }

  stage.onInvalidate = requestRender;
  stage.onContextLost = () => showMessage('The graphics driver restarted. Restoring the preview…');
  stage.onContextRestored = () => {
    showMessage(null);
    requestRender();
  };

  function setPlaying(on: boolean) {
    if (on && placingAt !== null) setPlacement(null);
    if (on === playing) return;
    playing = on;
    gov.reset();
    lastNow = 0;
    if (on) {
      startMusic();
      if (!loading) stage.media.play?.();
    } else {
      preview.stop();
      stage.media.pause?.();
      lookahead.releasePaused();
      // Rest on a whole frame, so what you see is exactly what a PNG or the export shows.
      t = Math.min(Math.round(state.duration * state.fps) - 1, Math.round(t * state.fps)) / state.fps;
      hud.idle();
    }
    $.play.innerHTML = on ? ICON.pause : ICON.play;
    $.play.setAttribute('aria-label', on ? 'Pause' : 'Play');
    $.play.dataset.tip = on ? 'Pause' : 'Play';
    shownFrame = -1;
    requestRender();
  }

  function seekFrame(f: number) {
    if (placingAt !== null) setPlacement(null);
    locate(clamp(Math.round(f), 0, totalFrames() - 1) / state.fps);
    startMusic();
    lastNow = 0;
    requestRender();
  }

  function syncTime() {
    const max = totalFrames() - 1;
    const f = Math.min(max, Math.floor((scene.start + t) * state.fps + 1e-6));
    if (f === shownFrame) return;
    shownFrame = f;
    syncDip(f - Math.round(scene.start * state.fps));
    $.scrub.value = String(f);
    $.playhead.style.setProperty('--position', `${max ? (f / max) * scrubW : 0}px`);
    $.now.textContent = fmtTime(f / state.fps);
    if (!playing) $.scrub.setAttribute('aria-valuetext', `${(f / state.fps).toFixed(2)} seconds`);
  }

  function syncTimeline() {
    reelDuration = 0;
    const lengths = song && musicTiming(scenes.map(s => s.settings), state.fps, song.grid, start, syncMode(), MIN_LEN, MAX_LEN);
    for (const [i, item] of scenes.entries()) {
      item.start = reelDuration;
      item.duration = lengths?.[i] ?? item.settings.duration;
      reelDuration += item.duration;
      refreshCard(i);
    }
    if (state.duration !== scene.duration || stage.config.duration !== scene.duration) {
      state.duration = scene.duration;
      stage.configure({ duration: state.duration });
    }
    syncMusicControls();
    $.scrub.max = String(totalFrames() - 1);
    $.total.textContent = fmtTime(reelDuration);
    t = Math.min(t, state.duration - 1 / state.fps);
    shownFrame = -1;
    drawTicks();
    renderTracks();
    preview.invalidate();
    startMusic();
  }

  // -------------------------------------------------------------- layout

  function layout() {
    if (!availW || !availH) return;
    const [a, b] = ASPECTS[state.aspect];
    const maxH = availH;
    let w = availW;
    let h = (w * b) / a;
    if (h > maxH) {
      h = maxH;
      w = (h * a) / b;
    }
    cssW = Math.max(2, Math.floor(w));
    cssH = Math.max(2, Math.floor(h));
    $.frame.style.width = `${cssW}px`;
    $.frame.style.height = `${cssH}px`;
    gov.setLayout(cssW, cssH, window.devicePixelRatio || 1);
    requestRender();
  }

  /**
   * Milliseconds a frame takes at the current size: a few frames, each waited on with a
   * one-pixel read. Only for startup, while the canvas is invisible; the read stalls.
   */
  function frameCost() {
    const px = new Uint8Array(4);
    const at = getPreset(state.preset).still * state.duration;
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      stage.renderLive(at + i / 60);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      if (i >= 2) times.push(performance.now() - start); // the first frames pay one-time costs
    }
    return times.sort((a, b) => a - b)[1];
  }

  function applySize() {
    if (exporting || !cssW) return;
    previewRatio = playing ? gov.ratio : gov.full;
    stage.setSize(cssW, cssH, previewRatio);
  }

  new ResizeObserver(([entry]) => {
    availW = entry.contentRect.width;
    availH = entry.contentRect.height;
    layout();
  }).observe($.viewer);

  function watchDensity() {
    matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener('change', () => {
      layout();
      watchDensity();
    }, { once: true });
  }
  watchDensity();

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) requestRender();
  }).observe($.frame);

  let scrubW = 0;
  new ResizeObserver(([entry]) => {
    scrubW = entry.contentRect.width;
    drawTicks();
    shownFrame = -1;
    syncTime();
  }).observe($.scrubBox);

  function drawTicks() {
    if (!scrubW) return;
    const h = 32;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const c = $.ticks;
    c.width = Math.round(scrubW * dpr);
    c.height = Math.round(h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const interval = Math.max(1, Math.ceil(reelDuration * 64 / scrubW));
    const theme = getComputedStyle($.scrubBox);
    const majorInk = theme.getPropertyValue('--text-2').trim();
    const minorInk = theme.getPropertyValue('--control-line').trim();
    ctx.font = `${theme.getPropertyValue('--type-tick').trim()} ${theme.getPropertyValue('--font').trim()}`;

    for (let i = 0; i <= reelDuration * 2; i++) {
      const second = i / 2;
      const x = Math.round(second / reelDuration * scrubW);
      const major = i % (interval * 2) === 0;
      ctx.fillStyle = major ? majorInk : minorInk;
      ctx.fillRect(x, major ? 22 : 26, 1, major ? 8 : 4);
      if (major && x < scrubW - 36) ctx.fillText(fmtClock(second), x + 4, 15);
    }
  }

  function renderTracks() {
    $.sceneTrack.innerHTML = scenes.map((item, i) =>
      `<button type="button" class="scene-block" data-scene="${i}" aria-current="${i === active}" aria-label="Go to scene ${i + 1}" style="flex-grow:${item.duration}"><span>${String(i + 1).padStart(2, '0')}</span><span>${esc(item.settings.title || getPreset(item.settings.preset).name)}</span></button>`,
    ).join('');
    const beats = song?.grid.beats.filter(beat => beat >= start && beat < start + reelDuration) ?? [];
    const downbeats = new Set(song?.grid.downbeats);
    const beatMarks = beats.map(beat =>
      `<i class="beat-mark${downbeats.has(beat) ? ' downbeat' : ''}" style="left:${(beat - start) / reelDuration * 100}%" aria-hidden="true"></i>`,
    );
    const markers = scenes.flatMap((item, i) => item.settings.focus.map((z, j) => {
      if (z.at >= item.duration) return '';
      const label = `Scene ${i + 1}, focus ${j + 1} at ${fmtTime(z.at)}`;
      return `<button type="button" class="focus-marker" data-scene="${i}" data-marker="${j}" style="--position:${(item.start + z.at) / reelDuration * 100}cqw" aria-label="${label}" data-tip="${label}" aria-keyshortcuts="ArrowLeft ArrowRight"></button>`;
    }));
    $.markerTrack.innerHTML = [...beatMarks, ...markers].join('');
    $.markerTrack.setAttribute('aria-label', beats.length ? `Focus zooms and ${beats.length} music beats` : 'Focus zooms');
  }

  function moveMarker(button: HTMLButtonElement, at: number) {
    const sceneIndex = Number(button.dataset.scene);
    const index = Number(button.dataset.marker);
    const item = scenes[sceneIndex];
    const moved = { ...item.settings.focus[index], at };
    const focus = item.settings.focus.map((z, i) => i === index ? moved : z).sort((a, b) => a.at - b.at);
    const restoreFocus = document.activeElement === button;
    setPlaying(false);
    if (active !== sceneIndex) selectScene(sceneIndex);
    update({ focus });
    renderFocusList();
    seekFrame((item.start + moved.at) * state.fps);
    if (restoreFocus) $.markerTrack.querySelector<HTMLButtonElement>(`[data-scene="${active}"][data-marker="${focus.indexOf(moved)}"]`)?.focus({ preventScroll: true });
  }

  function markerTime(button: HTMLButtonElement, reelTime: number) {
    const item = scenes[Number(button.dataset.scene)];
    const last = Math.ceil(Math.min(item.duration, item.settings.duration) * state.fps) - 1;
    return clamp(Math.round((reelTime - item.start) * state.fps), 0, last) / state.fps;
  }

  $.sceneTrack.addEventListener('click', e => {
    const block = (e.target as Element).closest<HTMLButtonElement>('.scene-block');
    if (block) selectScene(Number(block.dataset.scene));
  });

  let draggingMarker: { button: HTMLButtonElement; pointer: number; rect: DOMRect; from: number; at: number | null } | null = null;
  $.markerTrack.addEventListener('pointerdown', e => {
    const button = (e.target as Element).closest<HTMLButtonElement>('.focus-marker');
    if (!button || e.button !== 0 || draggingMarker) return;
    button.setPointerCapture(e.pointerId);
    draggingMarker = { button, pointer: e.pointerId, rect: $.markerTrack.getBoundingClientRect(), from: e.clientX, at: null };
  });
  $.markerTrack.addEventListener('pointermove', e => {
    const drag = draggingMarker;
    if (!drag || drag.pointer !== e.pointerId || (drag.at === null && Math.abs(e.clientX - drag.from) < 3)) return;
    setPlaying(false);
    const item = scenes[Number(drag.button.dataset.scene)];
    drag.at = markerTime(drag.button, (e.clientX - drag.rect.left) / drag.rect.width * reelDuration);
    drag.button.style.setProperty('--position', `${(item.start + drag.at) / reelDuration * 100}cqw`);
  });
  $.markerTrack.addEventListener('pointerup', e => {
    const drag = draggingMarker;
    if (!drag || drag.pointer !== e.pointerId) return;
    draggingMarker = null;
    if (drag.at !== null) moveMarker(drag.button, drag.at);
  });
  $.markerTrack.addEventListener('pointercancel', e => {
    if (draggingMarker?.pointer !== e.pointerId) return;
    draggingMarker = null;
    renderTracks();
  });
  $.markerTrack.addEventListener('click', e => {
    const button = (e.target as Element).closest<HTMLButtonElement>('.focus-marker');
    if (!button || !$.markerTrack.contains(button)) return;
    const item = scenes[Number(button.dataset.scene)];
    setPlaying(false);
    seekFrame((item.start + item.settings.focus[Number(button.dataset.marker)].at) * state.fps);
    showPanel('camera');
  });
  $.markerTrack.addEventListener('keydown', e => {
    const button = (e.target as Element).closest<HTMLButtonElement>('.focus-marker');
    if (!button || e.altKey || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const item = scenes[Number(button.dataset.scene)];
    const at = item.settings.focus[Number(button.dataset.marker)].at;
    const frames = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? state.fps : 1);
    moveMarker(button, markerTime(button, item.start + at + frames / state.fps));
  });

  // -------------------------------------------------------------- controls

  function syncControls() {
    updateShots(state.device, state.preset);
    check($.device, state.device);
    check($.finish, state.finish);
    $.finishName.textContent = FINISH_LIST.find((f) => f.id === state.finish)?.name ?? '';
    const backdrop = getBackdrop(state.background);
    if (isCustomColor(state.background)) {
      // The custom swatch carries the colour it stands for.
      $.customBg.dataset.value = backdrop.id;
      $.customBg.style.background = backdrop.id;
      $.customBg.classList.add('picked');
      if ($.bgColor.value !== backdrop.id) $.bgColor.value = backdrop.id;
    }
    check($.bg, state.background);
    $.bgName.textContent = backdrop.name;
    $.zoom.value = String(state.zoom);
    $.zoom.style.setProperty('--p', `${((state.zoom - MIN_ZOOM) / (MAX_ZOOM - MIN_ZOOM)) * 100}%`);
    $.zoomValue.textContent = `${Math.round(state.zoom * 100)}%`;
    $.zoomValue.disabled = state.zoom === 1;
    check($.layout, state.layout);
    $.layoutHint.textContent = layoutHint();
    check($.aspect, state.aspect);
    $.res.value = $.exportRes.value = String(state.res);
    $.fps.value = String(state.fps);
    $.quality.value = state.blur ? 'cinema' : 'sharp';
    $.len.value = String(scene.settings.duration);
    $.len.style.setProperty('--p', `${((scene.settings.duration - MIN_LEN) / (MAX_LEN - MIN_LEN)) * 100}%`);
    $.lenValue.textContent = state.duration === scene.settings.duration ? fmtSeconds(state.duration)
      : `${fmtSeconds(scene.settings.duration)} → ${fmtSceneLength(state.duration)}`;
    $.urlField.hidden = state.device !== 'browser';
    $.windowField.hidden = state.device !== 'window';
    $.windowBar.checked = state.windowBar;
    shownFrame = -1;
    outgoingPaper = backdrop.color;
    incomingPaper = active > 0 && outgoingPaper !== null ? getBackdrop(scenes[active - 1].settings.background).color : null;
    const clear = outgoingPaper === null;
    $.frame.classList.toggle('checker', clear);
    const { width, height } = outputSize(state);
    $.caption.innerHTML = `<span class="preview-dimensions">${width} × ${height} · </span>${state.fps} fps`;
    $.aspectSummary.textContent = state.aspect;
    $.sizeSummary.textContent = `${width} × ${height}`;
    $.sizeShort.textContent = RESOLUTIONS.find(res => res.value === state.res)!.name;
    $.format.setAttribute('aria-label', `Output settings, ${state.aspect}, ${width} by ${height}`);
    syncExportOptions();
  }

  /** What Auto and Beside do with the current frame and device, in a sentence. */
  function reelAlpha() {
    return scenes.some(item => getBackdrop(item.settings.background).color === null);
  }

  function layoutHint() {
    const [a, b] = ASPECTS[state.aspect];
    if (state.layout === 'above') return '';
    if (state.preset === 'dive') return 'Dive in fills the frame with the screen, so the title stays above.';
    if (a < b) return 'Portrait frames keep the title above the device.';
    if (state.layout === 'beside') return '';
    const tall = state.device === 'phone';
    return tall && getPreset(state.preset).id !== 'duo'
      ? 'Auto puts the title beside a phone in a landscape frame.'
      : 'Auto puts the title above this device. Pick Beside to move it left.';
  }

  function update(patch: Partial<State>) {
    const prev = { ...state };
    if (patch.duration !== undefined && state.focus.some(z => z.at >= patch.duration!)) {
      toast('Remove later focus zooms before shortening the clip past them.', 'error');
      delete patch.duration;
    }
    Object.assign(state, patch);
    scene.settings = { ...sceneSettings(state), duration: patch.duration ?? scene.settings.duration };
    revision++;
    const changed = (k: keyof State) => prev[k] !== state[k];
    stage.configure(stageConfig(state));
    if (changed('aspect')) layout();
    if (patch.duration !== undefined || changed('fps') || (song && changed('focus'))) syncTimeline();
    if (changed('focus') || changed('title') || changed('preset')) renderTracks();
    refreshCard(active);
    if (changed('zoom') || changed('layout')) scenes.forEach(queueSceneThumb);
    else queueSceneThumb(scene);
    if (placingAt !== null) setPlacement(null);
    syncControls();
    if ($.exportDialog.open && (changed('aspect') || changed('res') || changed('fps') || changed('background'))) void checkFormat();
    saveHash();
    requestRender();
  }

  function pickShot(id: string) {
    const p = getPreset(id);
    update(scene.lengthTouched ? { preset: p.id } : { preset: p.id, duration: p.duration });
    if (reduceMotion) {
      setPlaying(false);
      seekFrame((scene.start + p.still * state.duration) * state.fps);
    } else {
      seekFrame(scene.start * state.fps);
      setPlaying(true);
    }
  }

  let formatToken = 0;
  /** Warn before export, not after, when this browser can't encode the chosen format. */
  async function checkFormat() {
    const token = ++formatToken;
    const { width, height } = outputSize(state);
    const alpha = reelAlpha();
    const format = outputFormat();
    let problem = '';
    try {
      if (format === 'mp4' || format === 'webm') {
        if (!canExportInBrowser()) {
          problem = 'This browser can’t encode video. Use a recent Chrome, Edge or Safari, or the command-line tool.';
        } else if (!(await supportsVideo(format, width, height, state.fps, alpha))) {
          problem = alpha
            ? 'This browser can’t encode transparent WebM. Choose a colored backdrop or use the CLI.'
            : `This browser can’t encode ${format.toUpperCase()} at this size and frame rate. Try a smaller size or a different format.`;
        } else if (song) problem = await musicFormatProblem(format, song.buffer);
      }
    } catch (err) {
      problem = errorText(err);
    }
    if (token !== formatToken) return;
    formatProblem = problem;
    $.formatHint.hidden = !problem;
    $.formatHint.textContent = problem;
  }

  let hashTimer = 0;
  const saveHash = () => {
    clearTimeout(hashTimer);
    hashTimer = window.setTimeout(writeHash, 300);
  };
  function writeHash() {
    clearTimeout(hashTimer);
    let previous = sceneParams(scenes[0]);
    const q = new URLSearchParams(previous);
    if (scenes.length === 1 && scene.settings.duration !== DEFAULTS.duration) q.set('len', String(scene.settings.duration));
    // Consecutive duplicates cost only "&s=" even with custom titles and focus tracks.
    for (const item of scenes.slice(1)) {
      const current = sceneParams(item);
      const delta = new URLSearchParams();
      for (const key of new Set([...previous.keys(), ...current.keys()])) {
        const values = current.getAll(key);
        const old = previous.getAll(key);
        if (values.length === old.length && values.every((v, i) => v === old[i])) continue;
        if (!values.length) delta.append('-', key);
        for (const value of values) delta.append(key, value);
      }
      q.append('s', delta.toString());
      previous = current;
    }
    if (scenes.length > 1 && transition === 'dip') q.set('tr', 'd');
    const put = (key: string, value: string | number, fallback: string | number) => {
      if (value !== fallback) q.set(key, String(value));
    };
    put('layout', state.layout, DEFAULTS.layout);
    put('zoom', state.zoom, DEFAULTS.zoom);
    if (aspectTouched || state.aspect !== aspectFor(scenes[0].settings.device)) put('ar', state.aspect, '');
    put('res', state.res, DEFAULTS.res);
    put('fps', state.fps, DEFAULTS.fps);
    if (!state.blur) q.set('blur', '0');
    if (song || selectedSync !== undefined) q.set('sync', syncMode());
    if (offset) q.set('music-start', String(offset));
    if (autoStart) q.set('auto-start', '1');
    const s = q.toString();
    history.replaceState(history.state, '', s ? `#${s}` : `${location.pathname}${location.search}`);
  }

  // -------------------------------------------------------------- shot thumbnails

  let thumbStage: Stage | undefined;
  let thumbFailed = false;
  let thumbBusy = false;
  const sceneThumbs = new Set<Scene>();
  let thumbPoster: HTMLCanvasElement | null = null;
  let previewThumb: Scene | null = null;
  let previewThumbTimer = 0;

  function drawSceneThumb(source: Stage, thumb: HTMLCanvasElement) {
    const ctx = thumb.getContext('2d')!;
    const scale = Math.min(thumb.width / source.canvas.width, thumb.height / source.canvas.height);
    const width = source.canvas.width * scale;
    const height = source.canvas.height * scale;
    const x = (thumb.width - width) / 2;
    const y = (thumb.height - height) / 2;
    ctx.clearRect(0, 0, thumb.width, thumb.height);
    ctx.drawImage(source.canvas, x, y, width, height);
    if (!source.overlay.hidden) ctx.drawImage(source.overlay, x, y, width, height);
  }

  function queueSceneThumb(item: Scene) {
    if (scenes.length === 1) {
      clearTimeout(previewThumbTimer);
      previewThumbTimer = window.setTimeout(() => {
        if (scenes.length !== 1 || scene !== item) return;
        previewThumb = item;
        requestRender();
      }, 160);
      return;
    }
    sceneThumbs.add(item);
    pumpThumbs();
  }

  function pumpThumbs() {
    if (!warmed || thumbFailed || thumbBusy || exporting || !sceneThumbs.size) return;
    thumbBusy = true;
    whenIdle(async () => {
      try {
        if (exporting) return;
        const item: Scene | undefined = sceneThumbs.values().next().value;
        if (!item) return;
        sceneThumbs.delete(item);
        if (!thumbStage) {
          thumbStage = new Stage(document.createElement('canvas'), undefined, { lite: true });
          thumbStage.setSize(item.thumb.width, item.thumb.height, 1);
        }
        const poster = item.media?.poster ?? null;
        if (thumbPoster !== poster) {
          thumbPoster = poster;
          thumbStage.setSource(poster ? new ImageSource(poster) : null);
        }
        const config = { ...item.settings, layout: state.layout, zoom: state.zoom };
        thumbStage.configure(config);
        await thumbStage.warm();
        await thumbStage.renderExact(getPreset(config.preset).still * config.duration);
        drawSceneThumb(thumbStage, item.thumb);
      } catch {
        thumbFailed = true;
      } finally {
        thumbBusy = false;
        pumpThumbs();
      }
    });
  }

  // -------------------------------------------------------------- scenes

  let lastDip = Number.NaN;
  let dipPaper: string | null | undefined;
  let incomingPaper: string | null;
  let outgoingPaper: string | null;
  function amountAt(frame: number) {
    return transition === 'dip' ? reelDip(frame, Math.round(state.duration * state.fps), active > 0, active < scenes.length - 1) : 0;
  }
  function paperAt(amount: number) {
    return amount < 0 ? incomingPaper : outgoingPaper;
  }
  function syncDip(frame: number) {
    const amount = amountAt(frame);
    const paper = amount ? paperAt(amount) : undefined;
    if (lastDip === amount && dipPaper === paper) return;
    lastDip = amount;
    dipPaper = paper;
    $.dip.hidden = !amount;
    if (amount) {
      $.dip.style.backgroundColor = paper ?? '';
      $.dip.classList.toggle('checker', paper === null);
      $.dip.style.opacity = String(Math.abs(amount));
    }
  }

  const sceneCard = (index: number) => $.scenes.querySelector<HTMLButtonElement>(`.scene-card[data-value="${index}"]`);

  function refreshCard(i: number) {
    const card = sceneCard(i);
    if (!card) return;
    const item = scenes[i];
    const preset = getPreset(item.settings.preset).name;
    const name = item.settings.title || preset;
    card.querySelector('.scene-name')!.textContent = name;
    card.querySelector('.scene-duration')!.textContent = fmtSceneLength(item.duration);
    card.setAttribute('aria-label', `Scene ${i + 1}, ${name}, ${fmtSceneLength(item.duration)}`);
  }

  function renderCards() {
    $.add.disabled = $.duplicate.disabled = scenes.length >= 8;
    $.remove.disabled = scenes.length === 1;
    $.scenes.replaceChildren();
    for (const [i, item] of scenes.entries()) {
      if (i > 0) {
        const boundary = document.createElement('button');
        boundary.type = 'button';
        boundary.className = 'scene-transition';
        boundary.dataset.boundary = String(i);
        boundary.addEventListener('click', () => $.transitionDialog.showModal());
        $.scenes.append(boundary);
      }
      const button = document.createElement('button');
      button.className = 'scene-card';
      button.type = 'button';
      button.draggable = true;
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown');
      button.dataset.value = String(i);
      button.dataset.tip = 'Drag to reorder';
      button.dataset.kbd = 'Alt ← →';
      button.innerHTML = `<span class="scene-text"><span class="scene-number">${String(i + 1).padStart(2, '0')}</span><span class="scene-name"></span><span class="scene-duration"></span></span>`;
      button.prepend(item.thumb);
      $.scenes.append(button);
      refreshCard(i);
    }
    check($.scenes, String(active));
    syncTransitions();
  }

  function syncTransitions() {
    check($.transition, transition);
    for (const button of $.scenes.querySelectorAll<HTMLButtonElement>('.scene-transition')) {
      const boundary = Number(button.dataset.boundary);
      const name = transition === 'cut' ? 'Cut' : 'Dip';
      button.textContent = name;
      button.setAttribute('aria-label', `${name} between scenes ${boundary} and ${boundary + 1}. Change reel transition`);
      button.setAttribute('aria-haspopup', 'dialog');
    }
  }

  function prepareNext() {
    const next = scenes[(active + 1) % scenes.length];
    const media = next !== scene && (next.media?.video || next.media !== scene.media) ? next.media : null;
    // A duplicated video needs its own first frame while the outgoing copy is still playing.
    lookahead.prepare(media, src => {
      if (!exporting) stage.prewarmSource(src);
    });
    if (next === scene) return;
    whenIdle(async () => {
      if (exporting || next !== scenes[(active + 1) % scenes.length]) return;
      const s = next.settings;
      const cast = getPreset(s.preset).cast(s.device);
      try {
        await stage.prewarm(cast, s.finish, s.url);
        if (!exporting && !next.media && next === scenes[(active + 1) % scenes.length]) stage.prewarmSource(null, cast);
      } catch {
        // The regular render still works if the driver declines a warmup.
      }
    });
  }

  function activate(index: number) {
    active = index;
    scene = scenes[index];
    Object.assign(state, scene.settings, { duration: scene.duration });
    revision++;
    stage.configure(stageConfig(state));
    $.title.value = state.title;
    $.subtitle.value = state.subtitle;
    $.url.value = state.url;
    if (placingAt !== null) setPlacement(null);
    syncControls();
    renderFocusList();
    check($.scenes, String(index));
    const selected = sceneCard(index);
    if (selected && $.scenes.contains(document.activeElement) && document.activeElement?.matches('.scene-card')) {
      selected.focus({ preventScroll: true });
    }
    const current = $.sceneTrack.querySelector('[aria-current="true"]');
    const next = $.sceneTrack.children[index];
    if (current !== next) {
      current?.setAttribute('aria-current', 'false');
      next?.setAttribute('aria-current', 'true');
    }
    attachMedia();
    prepareNext();
    shownFrame = -1;
    requestRender();
  }

  function locate(seconds: number) {
    let index = active;
    while (index > 0 && seconds < scenes[index].start) index--;
    while (index + 1 < scenes.length && seconds >= scenes[index + 1].start) index++;
    t = seconds - scenes[index].start;
    if (index !== active) activate(index);
  }

  function selectScene(index: number) {
    setPlaying(false);
    t = 0;
    activate(index);
  }

  function afterEdit(index: number) {
    active = index;
    renderCards();
    selectScene(index);
    syncTimeline();
    syncControls();
    void checkFormat();
    saveHash();
    sceneCard(index)?.focus();
  }

  function addScene() {
    if (scenes.length >= 8) return;
    setPlaying(false);
    const copy = makeScene({ ...scene.settings, focus: scene.settings.focus.map(z => ({ ...z })) });
    copy.media = scene.media;
    copy.lengthTouched = scene.lengthTouched;
    scenes.splice(active + 1, 0, copy);
    if (scenes.length === 2) queueSceneThumb(scene);
    queueSceneThumb(copy);
    afterEdit(active + 1);
  }

  function moveScene(from: number, to: number) {
    if (from === to || to < 0 || to >= scenes.length) return;
    setPlaying(false);
    scenes.splice(to, 0, scenes.splice(from, 1)[0]);
    afterEdit(to);
  }

  // -------------------------------------------------------------- media

  const uploads = new Map<Scene, File>();

  function showMedia(loadingName?: string) {
    const ctx = $.mediaThumb.getContext('2d')!;
    ctx.fillStyle = getComputedStyle($.mediaThumb).getPropertyValue('--surround').trim();
    ctx.fillRect(0, 0, 112, 70);
    $.demo.hidden = !scene.media;
    if (loadingName) {
      $.mediaName.textContent = loadingName;
      $.mediaMeta.textContent = 'Loading…';
      return;
    }
    const src = stage.media;
    drawCover(ctx, scenes.length > 1 && scene.media ? scene.media.poster : src.image, 112, 70);
    const file = scene.media?.file;
    $.mediaName.textContent = file?.name ?? 'Sample calendar app';
    $.mediaName.title = file?.name ?? '';
    const size = `${src.width} × ${src.height}`;
    $.mediaMeta.textContent = !file ? 'Built-in demo, animated' : Number.isFinite(src.duration) ? `${size}, ${fmtClock(src.duration)}` : size;
  }

  function attachMedia() {
    const token = ++mediaToken;
    const wanted = scene.media;
    loading = false;
    if (attached === wanted && (!wanted?.video || attachedScene === scene)) {
      if (playing) stage.media.play?.();
      showMedia(uploads.get(scene)?.name);
      return;
    }
    const install = (src: ScreenSource | null) => {
      if (token !== mediaToken) { src?.dispose(); return; }
      const outgoing = attached;
      stage.setSource(src, outgoing?.video && playing ? old => lookahead.park(outgoing, old) : undefined);
      attached = wanted;
      attachedScene = scene;
      loading = false;
      revision++;
      if (playing) stage.media.play?.();
      showMedia();
      requestRender();
    };
    if (!wanted) return install(null);
    const next = lookahead.take(wanted);
    if (!(next instanceof Promise)) return install(next);
    stage.media.pause?.();
    loading = true;
    showMedia(wanted.file.name);
    void next.then(install, err => {
      if (token !== mediaToken) return;
      scene.media = null;
      attached = null;
      loading = false;
      stage.setSource(null);
      showMedia();
      requestRender();
      toast(errorText(err), 'error');
    });
  }

  async function loadFile(file: File) {
    if (exporting) return;
    if (file.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|oga|ogg|opus|flac)$/i.test(file.name)) return loadMusic(file);
    const video = file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name);
    const image = file.type.startsWith('image/') || /\.(png|jpe?g|webp|avif|gif|bmp)$/i.test(file.name);
    if (!video && !image) {
      toast('Mockreel takes videos (MP4, MOV, WebM) and images (PNG, JPEG, WebP).', 'error');
      return;
    }
    if (scenes.length > 1) setPlaying(false);
    const target = scene;
    uploads.set(target, file);
    showMedia(file.name);
    try {
      const src = await openMedia(file, video);
      if (uploads.get(target) !== file || !scenes.includes(target)) return src.dispose();
      target.media = { file, video, poster: posterOf(src) };
      const duration = Math.round(src.duration * 2) / 2;
      if (video && src.duration >= MIN_LEN && src.duration <= MAX_LEN && target.settings.focus.every(z => z.at < duration)) {
        target.lengthTouched = true;
        target.settings.duration = duration;
        target.duration = duration;
        if (target === scene) state.duration = duration;
      }
      if (target === scene) {
        mediaToken++;
        stage.setSource(src);
        attached = target.media;
        attachedScene = target;
        loading = false;
        revision++;
        stage.configure(stageConfig(state));
        if (playing) src.play?.();
        showMedia();
        syncControls();
      } else src.dispose();
      queueSceneThumb(target);
      syncTimeline();
      syncControls();
      prepareNext();
      saveHash();
      requestRender();
    } catch (err) {
      if (uploads.get(target) === file) {
        if (target === scene) showMedia();
        toast(errorText(err), 'error');
      }
    } finally {
      if (uploads.get(target) === file) uploads.delete(target);
    }
  }

  function useDemo() {
    uploads.delete(scene);
    scene.media = null;
    attachMedia();
    prepareNext();
    queueSceneThumb(scene);
    requestRender();
  }

  // -------------------------------------------------------------- export

  function outputFormat() {
    return $.videoFormat.value as VideoFormat | 'gif' | 'other';
  }

  let resumeOnExportClose = false;
  let preferredFormat: VideoFormat | 'gif' | 'other' | undefined;

  function syncExportOptions() {
    const alpha = reelAlpha();
    $.videoFormat.querySelector<HTMLOptionElement>('option[value="mp4"]')!.disabled = alpha;
    $.videoFormat.value = alpha && (!preferredFormat || preferredFormat === 'mp4') ? 'webm' : preferredFormat ?? 'mp4';
    const format = outputFormat();
    const { width, height } = outputSize(state);
    $.exportSummary.textContent = format === 'gif'
      ? 'Run mockreel <source> -o launch.gif with your original recording.'
      : format === 'other'
        ? 'Use the Mockreel CLI to export MOV, animated WebP, or AVIF from your original recording.'
        : `${width} × ${height} · ${state.fps} fps · ${fmtSceneLength(reelDuration)}${alpha ? ' · Transparency' : ''}`;
    $.startExport.disabled = format === 'gif' || format === 'other';
  }

  function openExport() {
    if (exporting || $.exportDialog.open) return;
    if ($.formatPopover.matches(':popover-open')) $.formatPopover.hidePopover();
    resumeOnExportClose = playing;
    setPlaying(false);
    hideTip();
    $.exportForm.hidden = false;
    $.exportResult.hidden = true;
    $.exportDialog.showModal();
    void checkFormat();
  }

  async function runExport() {
    if (exporting) return;
    if (songLoading || loading || uploads.size) {
      $.formatHint.hidden = false;
      $.formatHint.textContent = 'Wait for your media to finish loading, then try again.';
      return;
    }
    const format = outputFormat();
    if (format !== 'mp4' && format !== 'webm') return;
    setPlaying(false);
    const { width, height } = outputSize(state);
    const alpha = reelAlpha();
    const multi = scenes.length > 1;
    const controller = new AbortController();
    abort = controller;
    hideTip();
    exporting = true;
    $.main.inert = true;
    $.exportForm.hidden = $.closeExport.hidden = true;
    $.exportRun.hidden = false;
    $.status.textContent = 'Preparing export…';
    $.eta.textContent = 'Estimating time…';
    $.progress.value = 0;
    $.exportDetails.textContent = `${format.toUpperCase()} · ${width} × ${height} · ${state.fps} fps`;
    $.cancelExport.disabled = false;
    $.cancelExport.focus();
    const started = performance.now();
    let shown = -1;
    try {
      await checkFormat();
      controller.signal.throwIfAborted();
      if (formatProblem) throw new Error(formatProblem);
      stage.setSize(width, height, 1);
      stage.samples = state.blur ? EXPORT_SAMPLES : 1;
      const options: ExportOptions = {
        width,
        height,
        fps: state.fps,
        duration: state.duration,
        music: musicTrack(),
        format,
        alpha,
        signal: controller.signal,
        onProgress(done, total) {
          if (controller.signal.aborted) return;
          const fraction = done / total;
          const pct = Math.floor(fraction * 100);
          if (pct === shown) return;
          shown = pct;
          $.progress.value = fraction;
          $.status.textContent = pct >= 100 ? 'Finishing file…' : `Rendering ${pct}%`;
          const remaining = (performance.now() - started) / 1000 * (1 / fraction - 1);
          $.eta.textContent = pct >= 100 ? '' : fraction > .02
            ? `${Math.ceil(remaining)} s remaining`
            : 'Estimating time…';
        },
      };
      let blob: Blob;
      if (multi) {
        lookahead.clear();
        stage.setSource(null);
        attached = null;
        attachedScene = null;
        const reel = scenes.map(({ settings, media, duration }) => ({
          config: { ...settings, duration, layout: state.layout, zoom: state.zoom },
          loadSource: async () => media ? openMedia(media.file, media.video, false) : null,
        }));
        blob = await exportReel(stage, reel, { ...options, transition });
      } else blob = await exportVideo(stage, options);
      controller.signal.throwIfAborted();
      const name = `mockreel-${multi ? 'reel' : state.preset}-${width}x${height}.${format}`;
      download(blob, name);
      $.exportResultText.textContent = `Saved ${name} (${fmtBytes(blob.size)}).`;
      $.exportResult.hidden = false;
      $.finishExport.focus();
    } catch (err) {
      $.exportForm.hidden = false;
      $.formatHint.hidden = false;
      $.formatHint.textContent = controller.signal.aborted ? 'Export cancelled.' : errorText(err);
      $.startExport.focus();
    } finally {
      if (multi) {
        stage.setSource(null);
        attached = null;
        stage.configure(stageConfig(state));
        attachMedia();
      }
      abort = null;
      exporting = false;
      $.main.inert = false;
      $.exportRun.hidden = true;
      $.closeExport.hidden = false;
      applySize();
      prepareNext();
      pumpThumbs();
      requestRender();
    }
  }

  function cancelExport() {
    if (!abort) return;
    abort.abort();
    $.status.textContent = 'Cancelling export…';
    $.eta.textContent = '';
    $.cancelExport.disabled = true;
  }

  async function savePng() {
    if (exporting) return;
    if (loading || uploads.size) return toast('Wait for the screen media to finish loading.');
    setPlaying(false);
    const { width, height } = outputSize(state);
    const f = Math.round(t * state.fps);
    const amount = amountAt(f);
    const dip = amount ? { color: paperAt(amount), amount: Math.abs(amount) } : undefined;
    exporting = true;
    $.main.inert = true;
    stage.setSize(width, height, 1);
    try {
      stage.shutterFps = state.fps;
      const blob = await exportPng(stage, f / state.fps, width, height, state.blur ? STILL_SAMPLES : 1, dip);
      const name = `mockreel-${state.preset}-${(f / state.fps).toFixed(2)}s.png`;
      download(blob, name);
      toast(`Saved ${name}`);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      exporting = false;
      $.main.inert = false;
      pumpThumbs();
      applySize();
      requestRender();
    }
  }

  async function copyLink() {
    writeHash();
    try {
      await navigator.clipboard.writeText(location.href);
      toast(scenes.some(item => item.media) ? 'Link copied. Your recording stays on this device.' : 'Link copied');
    } catch {
      toast('Couldn’t copy the link. Copy it from the address bar instead.', 'error');
    }
  }

  // -------------------------------------------------------------- music

  function syncMusicControls() {
    $.musicControls.hidden = $.removeMusic.hidden = !song;
    if (!song) return;
    const bars = song.grid.downbeats;
    const max = autoStart ? bars.length - 1 : Math.max(0, song.buffer.duration - 0.01);
    const value = autoStart ? bars.indexOf(start) : offset;
    $.musicStart.max = String(max);
    $.musicStart.step = autoStart ? '1' : '0.01';
    $.musicStart.value = String(value);
    $.musicStart.style.setProperty('--p', `${max ? value / max * 100 : 0}%`);
    $.startValue.textContent = fmtTime(start);
    $.musicStart.setAttribute('aria-valuetext', `${start.toFixed(2)} seconds`);
    $.autoStart.checked = autoStart;
    $.autoStart.disabled = !bars.length;
    $.volume.value = String(volume);
    $.volume.style.setProperty('--p', `${volume * 100}%`);
    $.volumeValue.textContent = `${Math.round(volume * 100)}%`;
    check($.musicSync, syncMode());
    drawWaveform($.wave, song, peaks, start, reelDuration);
  }

  function musicChanged() {
    setPlaying(false);
    if (song) {
      const bars = song.grid.downbeats;
      autoStart &&= !!bars.length;
      offset = Math.min(offset, autoStart ? bars[bars.length - 1] : Math.max(0, song.buffer.duration - 0.01));
      start = songStart(song, offset, autoStart);
    }
    syncTimeline();
    syncControls();
    requestRender();
    saveHash();
  }

  async function loadMusic(file: File) {
    if (exporting) return;
    const token = ++songToken;
    songLoading = true;
    $.chooseMusic.textContent = 'Loading…';
    try {
      const decoded = await decodeSong(await file.arrayBuffer());
      if (token !== songToken) return;
      song = decoded;
      peaks = waveformPeaks(song.buffer, $.wave.width);
      $.songName.textContent = file.name;
      $.bpm.textContent = song.grid.bpm ? `${Math.round(song.grid.bpm)} BPM` : 'No beat grid';
      musicChanged();
      void checkFormat();
    } catch (err) {
      if (token === songToken) toast(errorText(err), 'error');
    } finally {
      if (token === songToken) {
        songLoading = false;
        $.chooseMusic.textContent = song ? 'Replace music…' : 'Choose music…';
      }
    }
  }
  $.chooseMusic.addEventListener('click', () => $.songFile.click());
  $.songFile.addEventListener('change', () => {
    const file = $.songFile.files?.[0];
    if (file) void loadMusic(file);
    $.songFile.value = '';
  });
  $.removeMusic.addEventListener('click', () => {
    songToken++;
    songLoading = false;
    preview.release();
    song = undefined;
    peaks = new Float32Array(0);
    offset = start = 0;
    volume = 1;
    autoStart = false;
    selectedSync = undefined;
    $.songName.textContent = 'No music added';
    $.bpm.textContent = '';
    $.chooseMusic.textContent = 'Choose music…';
    musicChanged();
    void checkFormat();
    $.chooseMusic.focus();
  });
  $.musicStart.addEventListener('input', () => {
    const value = $.musicStart.valueAsNumber;
    offset = autoStart && song ? song.grid.downbeats[value] : value;
    musicChanged();
  });
  $.volume.addEventListener('input', () => { volume = $.volume.valueAsNumber; musicChanged(); });
  $.autoStart.addEventListener('change', () => { autoStart = $.autoStart.checked; musicChanged(); });
  onRadio($.musicSync, v => { selectedSync = v as MusicSync; musicChanged(); });

  // -------------------------------------------------------------- wiring

  // Keep the scene under the inspector stable while typing or operating a picker.
  const pauseForEditing = (event: Event) => {
    if (scenes.length > 1 && (event.target as Element).closest('.inspector, .scene-rail')) setPlaying(false);
  };
  $.main.addEventListener('focusin', pauseForEditing);
  $.main.addEventListener('pointerdown', pauseForEditing);
  onRadio($.scenes, value => selectScene(Number(value)));
  onRadio($.transition, value => {
    transition = value as ReelTransition;
    syncTransitions();
    shownFrame = -1;
    requestRender();
    saveHash();
  });
  for (const button of [$.add, $.duplicate]) button.addEventListener('click', addScene);
  $.remove.addEventListener('click', () => {
    if (scenes.length === 1) return;
    setPlaying(false);
    uploads.delete(scene);
    sceneThumbs.delete(scene);
    scenes.splice(active, 1);
    afterEdit(Math.min(active, scenes.length - 1));
  });
  let dragged: Scene | null = null;
  const cardAt = (e: DragEvent) => (e.target as Element).closest<HTMLElement>('.scene-card');
  $.scenes.addEventListener('dragstart', e => {
    const card = cardAt(e);
    if (!card) return;
    dragged = scenes[Number(card.dataset.value)];
    e.dataTransfer!.effectAllowed = 'move';
    e.dataTransfer!.setData('text/plain', card.getAttribute('aria-label')!);
  });
  $.scenes.addEventListener('dragover', e => {
    if (dragged && cardAt(e)) e.preventDefault();
  });
  $.scenes.addEventListener('drop', e => {
    const card = cardAt(e);
    if (!dragged || !card) return;
    e.preventDefault();
    moveScene(scenes.indexOf(dragged), Number(card.dataset.value));
    dragged = null;
  });
  $.scenes.addEventListener('dragend', () => { dragged = null; });

  onRadio($.shots, pickShot);
  onRadio($.device, (v) => {
    const device = v as DeviceKind;
    const preset = device === 'window' && state.preset === 'keynote' ? 'glide' : state.preset;
    if (scenes.length > 1 || aspectTouched || aspectFor(device) === state.aspect) return update({ device, preset });
    update({ device, preset, aspect: aspectFor(device) });
    toast(`Switched to ${state.aspect} for the ${device}. Pick another ratio in Output settings to keep it.`);
  });
  onRadio($.finish, (v) => update({ finish: v as Finish }));
  onRadio($.bg, (v) => update({ background: v }));
  const openPicker = () => {
    try {
      $.bgColor.showPicker();
    } catch {
      $.bgColor.click();
    }
  };
  $.customBg.addEventListener('click', openPicker); // Enter and Space click buttons too
  // Live while dragging in the picker; the swatch and thumbnails follow.
  $.bgColor.addEventListener('input', () => update({ background: $.bgColor.value.toLowerCase() }));
  onRadio($.layout, (v) => update({ layout: v as TitleLayout }));
  $.zoom.addEventListener('input', () => update({ zoom: Number($.zoom.value) }));
  $.zoom.addEventListener('dblclick', () => update({ zoom: 1 }));
  $.zoomValue.addEventListener('click', () => update({ zoom: 1 }));
  onRadio($.aspect, (v) => {
    aspectTouched = true;
    update({ aspect: v as Aspect });
  });
  $.res.addEventListener('change', () => update({ res: Number($.res.value) as Res }));
  $.fps.addEventListener('change', () => update({ fps: Number($.fps.value) as Rate }));
  $.quality.addEventListener('change', () => update({ blur: $.quality.value === 'cinema' }));
  $.windowBar.addEventListener('change', () => update({ windowBar: $.windowBar.checked }));
  $.len.addEventListener('input', () => {
    scene.lengthTouched = true;
    update({ duration: Number($.len.value) });
  });
  $.title.addEventListener('input', () => update({ title: $.title.value }));
  $.subtitle.addEventListener('input', () => update({ subtitle: $.subtitle.value }));
  let urlTimer = 0;
  $.url.addEventListener('input', () => {
    // The address bar is baked into the device, so rebuild once typing pauses.
    clearTimeout(urlTimer);
    const url = $.url.value.trim();
    scene.settings.url = state.url = url;
    const edited = scene;
    saveHash();
    urlTimer = window.setTimeout(() => {
      if (edited === scene) {
        stage.configure({ url });
        revision++;
        requestRender();
      }
      if (scenes.includes(edited)) queueSceneThumb(edited);
    }, 220);
  });

  $.play.addEventListener('click', () => setPlaying(!playing));
  function setPlacement(at: number | null) {
    placingAt = at;
    $.frame.classList.toggle('picking', at !== null);
    $.placement.hidden = at === null;
    $.addFocus.setAttribute('aria-expanded', String(at !== null));
    $.addFocus.textContent = at === null ? 'Add at playhead' : 'Cancel placement';
    $.placement.reset();
  }

  function renderFocusList() {
    $.focusList.innerHTML = state.focus.map((z, i) => `
      <div class="focus-row" data-index="${i}">
        <button class="btn quiet" type="button" data-seek aria-label="Seek to focus ${i + 1} at ${z.at} seconds">${fmtTime(z.at)}</button>
        <label>Scale<input class="input" data-field="scale" type="number" step="any" min="1.5" max="4" required value="${z.scale}" aria-label="Focus ${i + 1} scale"></label>
        <label>Hold (s)<input class="input" data-field="hold" type="number" step="any" min="0" required value="${z.hold}" aria-label="Focus ${i + 1} hold in seconds"></label>
        <button class="icon-btn" type="button" data-remove aria-label="Remove focus ${i + 1}" title="Remove zoom">×</button>
      </div>`).join('');
  }

  function placePoint(x: number, y: number) {
    if (placingAt === null) return;
    if (placingAt >= scene.settings.duration) {
      toast('Increase the requested scene length to place a focus zoom here.', 'error');
      return;
    }
    const focus = normalizeFocus([...state.focus, { at: placingAt, x, y }], state.duration);
    update({ focus });
    renderFocusList();
    $.addFocus.focus();
  }

  $.addFocus.addEventListener('click', () => {
    setPlaying(false);
    setPlacement(placingAt === null ? t : null);
  });
  $.placement.addEventListener('submit', e => {
    e.preventDefault();
    const point = new FormData($.placement);
    placePoint(Number(point.get('x')) / 100, Number(point.get('y')) / 100);
  });
  $.focusList.addEventListener('change', e => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement)) return;
    const index = Number(input.closest<HTMLElement>('.focus-row')!.dataset.index);
    const field = input.dataset.field as 'hold' | 'scale';
    if (!input.reportValidity()) {
      input.value = String(state.focus[index][field]);
      return;
    }
    update({ focus: state.focus.map((z, i) => i === index ? { ...z, [field]: input.valueAsNumber } : z) });
  });
  $.focusList.addEventListener('click', e => {
    const button = (e.target as HTMLElement).closest('button');
    if (!button) return;
    const index = Number(button.closest<HTMLElement>('.focus-row')!.dataset.index);
    if (button.hasAttribute('data-seek')) {
      setPlaying(false);
      seekFrame((scene.start + state.focus[index].at) * state.fps);
    } else {
      update({ focus: state.focus.filter((_, i) => i !== index) });
      renderFocusList();
      $.addFocus.focus();
    }
  });
  $.frame.addEventListener('click', e => {
    if (exporting) return;
    if (placingAt === null) return setPlaying(!playing);
    const rect = $.gl.getBoundingClientRect();
    const point = stage.pickScreen(placingAt, (e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height);
    // A thousandth of the screen is finer than a pixel and keeps share links short.
    if (point) placePoint(Math.round(point.x * 1000) / 1000, Math.round(point.y * 1000) / 1000);
    else toast('Click the visible screen of the main device.');
  });

  let resumeAfterScrub = false;
  $.scrub.addEventListener('pointerdown', () => {
    resumeAfterScrub = playing;
    setPlaying(false);
  });
  $.scrub.addEventListener('input', () => {
    if (playing) setPlaying(false);
    seekFrame(Number($.scrub.value));
  });
  const endScrub = () => {
    if (resumeAfterScrub) setPlaying(true);
    resumeAfterScrub = false;
  };
  $.scrub.addEventListener('pointerup', endScrub);
  $.scrub.addEventListener('pointercancel', endScrub);

  $.png.addEventListener('click', () => void savePng());
  $.help.addEventListener('click', () => $.keys.showModal());
  $.keys.addEventListener('click', (e) => {
    // Clicks on the backdrop land on the dialog element itself, outside its box.
    const r = $.keys.getBoundingClientRect();
    if (e.target === $.keys && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) $.keys.close();
  });
  function chooseFile() {
    if (scenes.length > 1) setPlaying(false);
    $.file.click();
  }
  $.choose.addEventListener('click', chooseFile);
  $.file.addEventListener('change', () => {
    const f = $.file.files?.[0];
    if (f) void loadFile(f);
    $.file.value = '';
  });
  $.demo.addEventListener('click', useDemo);
  $.exportBtn.addEventListener('click', openExport);
  $.exportForm.addEventListener('submit', e => { e.preventDefault(); void runExport(); });
  $.videoFormat.addEventListener('change', () => {
    preferredFormat = outputFormat();
    syncExportOptions();
    void checkFormat();
  });
  $.exportRes.addEventListener('change', () => update({ res: Number($.exportRes.value) as Res }));
  $.closeExport.addEventListener('click', () => $.exportDialog.close());
  $.finishExport.addEventListener('click', () => $.exportDialog.close());
  $.cancelExport.addEventListener('click', cancelExport);
  $.exportDialog.addEventListener('close', () => { if (resumeOnExportClose) setPlaying(true); });
  $.exportDialog.addEventListener('cancel', e => {
    if (!abort) return;
    e.preventDefault();
    cancelExport();
  });
  $.copy.addEventListener('click', () => void copyLink());

  function showSite(url?: string) {
    if (url) $.siteUrl.value = url;
    syncSiteCommand();
    if (!$.siteDialog.open) $.siteDialog.showModal();
    $.siteUrl.focus();
  }

  function siteUrl(value: string) {
    try {
      const url = new URL(value.trim());
      if (url.protocol === 'https:' || url.protocol === 'http:') return url;
    } catch {
      // The input may still be incomplete.
    }
  }

  function syncSiteCommand() {
    const url = siteUrl($.siteUrl.value);
    $.siteCommand.textContent = url ? `mockreel site '${url.href.replaceAll("'", '%27')}'` : 'mockreel site <url>';
    $.siteStatus.textContent = '';
    return url;
  }

  $.site.addEventListener('click', () => showSite());
  $.siteUrl.addEventListener('input', syncSiteCommand);
  $.siteForm.addEventListener('submit', async e => {
    e.preventDefault();
    if (!syncSiteCommand()) {
      $.siteStatus.textContent = 'Enter an HTTP or HTTPS URL.';
      return;
    }
    try {
      await navigator.clipboard.writeText($.siteCommand.textContent!);
      $.siteStatus.textContent = 'Command copied.';
    } catch {
      $.siteStatus.textContent = 'Select the command above to copy it.';
    }
  });

  $.formatPopover.addEventListener('beforetoggle', e => {
    if ((e as ToggleEvent).newState !== 'open') return;
    const anchor = $.format.getBoundingClientRect();
    $.formatPopover.style.top = `${anchor.bottom + 8}px`;
    $.formatPopover.style.left = `clamp(8px, ${anchor.left}px, 100vw - min(304px, 100vw - 16px) - 8px)`;
  });

  // Drop a file anywhere on the page.
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    document.body.classList.add('dragging');
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = exporting ? 'none' : 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--dragDepth <= 0) {
      dragDepth = 0;
      document.body.classList.remove('dragging');
    }
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    const f = e.dataTransfer!.files[0];
    if (f) void loadFile(f);
  });

  const isTyping = (el: EventTarget | null) =>
    el instanceof HTMLInputElement
      ? el.type !== 'range'
      : el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable);

  // Paste a screenshot straight onto the screen.
  window.addEventListener('paste', (e) => {
    if (isTyping(e.target)) return;
    const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/') || x.type.startsWith('video/'));
    if (f) {
      e.preventDefault();
      void loadFile(f);
      return;
    }
    const url = siteUrl(e.clipboardData?.getData('text/plain') ?? '');
    if (!url || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    showPanel('content');
    showSite(url.href);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && placingAt !== null) {
      setPlacement(null);
      $.addFocus.focus();
      return;
    }
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && !e.altKey && !e.shiftKey && key === 'e') {
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) openExport();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && key === 'o') {
      e.preventDefault();
      if (!exporting && !document.querySelector('dialog[open]')) chooseFile();
      return;
    }
    if (e.defaultPrevented || isTyping(e.target) || e.metaKey || e.ctrlKey || exporting || document.querySelector('dialog[open], :popover-open')) return;
    if (e.altKey) {
      if (scenes.length > 1 && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        if (mobileLayout.matches) showPanel('scenes');
        moveScene(active, active + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1));
      }
      return;
    }
    const onRange = e.target instanceof HTMLInputElement && e.target.type === 'range';
    switch (e.key) {
      case ' ':
        if (e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        setPlaying(!playing);
        return;
      case 'ArrowLeft':
      case 'ArrowRight': {
        if (onRange) return;
        e.preventDefault();
        setPlaying(false);
        const step = e.shiftKey ? state.fps : 1;
        seekFrame(Math.round((scene.start + t) * state.fps) + (e.key === 'ArrowLeft' ? -step : step));
        return;
      }
      case 'Home':
      case 'End':
        if (onRange) return;
        e.preventDefault();
        setPlaying(false);
        seekFrame(e.key === 'Home' ? 0 : totalFrames() - 1);
        return;
      case 'f':
      case 'F':
        e.preventDefault();
        showPanel('camera');
        $.addFocus.click();
        $.addFocus.focus();
        return;
      case '?':
        e.preventDefault();
        $.keys.showModal();
        return;
      case '`':
        hud.toggle();
        return;
    }
    const n = Number(e.key);
    if (Number.isInteger(n) && n >= 1 && n <= PRESETS.length) {
      e.preventDefault();
      pickShot(PRESETS[n - 1].id);
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (exporting) e.preventDefault();
  });

  // -------------------------------------------------------------- start

  renderCards();
  syncControls();
  renderFocusList();
  syncTimeline();
  showMedia();
  await stage.warm().catch(() => {});
  warmed = true;
  applySize();
  // Measure a large layout while the stage is still hidden. Paused preview keeps full density.
  const { width, height } = stage.size;
  if (!reduceMotion && cssW && width * height > 1.4e6) gov.seed(frameCost());
  if (scenes.length === 1) {
    // Reuse the preview context so the default scene needs no second shader warmup.
    stage.renderLive(getPreset(state.preset).still * state.duration);
    drawSceneThumb(stage, scene.thumb);
  } else {
    setTimeout(() => scenes.forEach(queueSceneThumb), 250);
    prepareNext();
  }
  requestRender();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  $.frame.classList.add('ready');
  if (reduceMotion) {
    // No autoplay: rest on the shot's most representative frame instead of a blank start.
    seekFrame(getPreset(state.preset).still * state.duration * state.fps);
  } else {
    setPlaying(true);
  }
  requestRender();
  // Background work, staggered so none of it lands on the fade-in or on each other:
  // every device, so switching is instant.
  setTimeout(() => whenIdle(() => {
    if (scenes.length === 1 && !exporting) void stage.prewarm(DEVICES.map(d => d.id)).catch(() => {});
  }), 1200);
  if (import.meta.env.DEV) {
    Object.assign(window, {
      __mockreel: {
        stage,
        state,
        gov,
        update,
        play: setPlaying,
        at(sec: number) {
          setPlaying(false);
          seekFrame(sec * state.fps);
        },
      },
    });
  }
}
