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
 *  - Shot thumbnails come from a second, low-cost Stage during idle time.
 */
import { REPO_URL } from './config';
import { focusTuple, normalizeFocus } from '../cli/focus.mjs';
import { BACKDROPS, getBackdrop, isCustomColor } from './engine/backdrops';
import { FINISH_LIST, type DeviceKind, type Finish } from './engine/devices';
import { canExportInBrowser, exportPng, exportVideo, supportsVideo } from './engine/exporter';
import { ImageSource, VideoSource, type ScreenSource } from './engine/media';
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
/** The caption line under the frame plus the gap above it. */
const CAPTION_SPACE = 30;
/** Preview pixel budget, about 2560 × 1600. More is invisible in a preview and costs frames. */
const MAX_PREVIEW_PIXELS = 4.1e6;
const THUMB_W = 240;
const THUMB_H = 136;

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
const fmtClock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const fmtBytes = (b: number) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))}${NBSP}KB` : `${(b / 1e6).toFixed(b < 1e8 ? 1 : 0)}${NBSP}MB`);
const errorText = (err: unknown) =>
  err instanceof Error && err.message ? err.message : 'Something went wrong. Try again, or use the command-line tool.';

function outputSize(s: Pick<State, 'aspect' | 'res'>) {
  const [a, b] = ASPECTS[s.aspect];
  const even = (n: number) => Math.round(n / 2) * 2; // H.264 wants even dimensions
  return a >= b ? { width: even((s.res * a) / b), height: s.res } : { width: s.res, height: even((s.res * b) / a) };
}

const stageConfig = (s: State): StageConfig => ({
  preset: s.preset,
  device: s.device,
  finish: s.finish,
  background: s.background,
  title: s.title,
  subtitle: s.subtitle,
  url: s.url,
  duration: s.duration,
  layout: s.layout,
  zoom: s.zoom,
  focus: s.focus,
});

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
function stillOf(src: ScreenSource): ImageSource {
  const [w, h] = imageSize(src.image);
  const k = Math.min(1, 1280 / Math.max(w, h, 1));
  const c = document.createElement('canvas');
  c.width = Math.max(2, Math.round(w * k));
  c.height = Math.max(2, Math.round(h * k));
  c.getContext('2d')!.drawImage(src.image, 0, 0, c.width, c.height);
  return new ImageSource(c);
}

async function loadImage(file: Blob) {
  const url = URL.createObjectURL(file);
  try {
    return await ImageSource.fromUrl(url);
  } finally {
    URL.revokeObjectURL(url);
  }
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

function readHash(report: (message: string) => void): Partial<State> {
  const q = new URLSearchParams(location.hash.slice(1));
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
    const items = [...radios(group)];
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
    void el.offsetWidth; // commit the start state so the entrance transitions
    el.classList.add('on');
    window.setTimeout(
      () => {
        el.classList.remove('on');
        window.setTimeout(() => el.remove(), 260);
      },
      kind === 'error' ? 7000 : 4000,
    );
  };
}

// ---------------------------------------------------------------- governor

/**
 * Holds playback at 60 fps or better (or the display's own rate, if slower) by trading
 * pixel density. It steps down when frames run late and remembers each level that
 * proved too heavy as a budget in device pixels, so a new layout never retries it.
 * It probes upward only when frames show clear headroom, and at most to just under a
 * failed level, so it settles after a step or two: every change resizes the canvas,
 * which costs a visible hitch.
 */
class Governor {
  ratio: number;
  private readonly top: number;
  private readonly floor = 0.6;
  private area = 1; // viewer size, CSS pixels
  private cap: number; // device-pixel budget
  private level = Infinity; // device pixels to aim for
  private safe = 0; // the level before the last step up, to fall back to
  private refresh = 1000 / 60;
  private samples: number[] = [];
  private prev = 0;
  private windowStart = 0;
  private started = 0;
  private slow = 0;
  private roomy = 0;
  private lastChange = 0;

  constructor(dpr: number, maxPixels: number) {
    this.top = clamp(dpr, 1, 2);
    this.ratio = this.top;
    this.cap = maxPixels;
  }

  /** Starts at a device-pixel level measured before the first visible frame. */
  seed(pixels: number) {
    this.level = pixels;
    this.ratio = this.ratioFor(pixels);
  }

  /** New viewer size: keep the device-pixel level that was holding up, not the ratio. */
  setArea(cssPixels: number) {
    this.area = Math.max(1, cssPixels);
    this.ratio = this.ratioFor(this.level);
  }

  private ratioFor(pixels: number) {
    return clamp(Math.sqrt(Math.min(pixels, this.cap) / this.area), this.floor, this.top);
  }

  private apply(level: number, now: number) {
    this.level = level;
    const r = this.ratioFor(level);
    if (Math.abs(r - this.ratio) < 0.01) return false;
    this.ratio = r;
    this.lastChange = now;
    return true;
  }

  /** Call once per rendered frame; true when the ratio changed. */
  tick(now: number): boolean {
    const dt = this.prev ? now - this.prev : 0;
    this.prev = now;
    if (!dt || dt > 250) {
      // First frame, or a gap (paused, hidden tab): start a fresh window.
      this.samples.length = 0;
      this.windowStart = now;
      this.started ||= now;
      return false;
    }
    this.samples.push(dt);
    if (now - this.windowStart < 500 || this.samples.length < 10) return false;
    const s = this.samples.sort((a, b) => a - b);
    const n = s.length;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += s[i];
    const avg = sum / n;
    const median = s[n >> 1];
    const worst = s[n - 1];
    this.refresh = Math.min(this.refresh, Math.max(1000 / 240, s[Math.floor(n * 0.1)]));
    const budget = Math.max(this.refresh, 1000 / 60);
    let late = 0;
    for (let i = n - 1; i >= 0 && s[i] > budget * 1.5; i--) late++;
    s.length = 0;
    this.windowStart = now;
    // A hitch (GC, a first texture upload) is not a trend, and the first second and a
    // half after load is busy with one-off work.
    if (worst > 120 || now - this.started < 1500 || now - this.lastChange < 1000) return false;
    const pixels = this.area * this.ratio * this.ratio;

    // Too slow: the typical frame misses the budget, or one in ten is visibly late.
    if (median > budget * 1.05 || late > n * 0.1 || avg > budget * 1.25) {
      this.roomy = 0;
      if (++this.slow < 2 || this.ratio <= this.floor) return false;
      this.slow = 0;
      this.cap = Math.min(this.cap, pixels * 0.8); // too heavy here: never retry this level
      const back = this.safe && this.safe < pixels ? this.safe : pixels * 0.64;
      this.safe = 0;
      return this.apply(back, now);
    }
    this.slow = 0;

    // Headroom shows only when frames finish well inside the budget (on high-refresh
    // or unsynced displays). On a 60 Hz screen vsync hides it, so this never fires there.
    if (median < budget * 0.7 && this.ratio < this.top) {
      if (++this.roomy < 6) return false; // three seconds of it
      this.roomy = 0;
      const next = Math.min(this.cap, pixels * 1.25);
      if (next < pixels * 1.1) return false; // too close to a failed level to be worth a resize
      this.safe = pixels;
      return this.apply(next, now);
    }
    this.roomy = 0;
    return false;
  }
}

// ---------------------------------------------------------------- markup

const SHORTCUTS: [string, string][] = [
  ['Play or pause', 'Space'],
  ['Step one frame', '← →'],
  ['Step one second', 'Shift ← →'],
  ['Jump to start or end', 'Home End'],
  ['Pick a shot', `1–${PRESETS.length}`],
  ['Choose a file', `${MOD} O`],
  ['Export video', `${MOD} E`],
  ['Show shortcuts', '?'],
  ['Show performance stats', '`'],
];

function template() {
  return `
<h1 class="sr-only">Mockreel</h1>
<header class="bar">
  <div class="mark">${ICON.logo}<span>mockreel</span></div>
  <div class="bar-actions">
    <span class="export-status" data-ref="status"></span>
    <a class="btn quiet" href="${esc(REPO_URL)}" target="_blank" rel="noopener" aria-label="Star Mockreel on GitHub">${ICON.github}<span class="gh-label">Star on GitHub</span></a>
    <button class="icon-btn" type="button" data-ref="copy" aria-label="Copy link to this setup" data-tip="Copy link to this setup">${ICON.link}</button>
    <button class="btn primary" type="button" data-ref="export" data-tip="Export video" data-kbd="${MOD} E" aria-keyshortcuts="Control+E Meta+E">Export</button>
  </div>
  <div class="bar-progress" data-ref="progress" aria-hidden="true"><i></i></div>
</header>
<main class="studio" data-ref="main">
  <section class="viewer" data-ref="viewer" aria-label="Preview">
    <div class="frame" data-ref="frame">
      <canvas data-ref="gl" role="img" aria-label="Video preview. Click to play or pause."></canvas>
      <canvas data-ref="overlay" aria-hidden="true"></canvas>
      <p class="frame-msg" data-ref="msg" hidden></p>
    </div>
    <p class="caption" data-ref="caption"></p>
    <p class="stats" data-ref="stats" hidden></p>
    <div class="drop-veil" aria-hidden="true"><p>Drop to put it on the screen</p></div>
  </section>
  <section class="shots" aria-label="Shots">
    <div class="shot-list" role="radiogroup" aria-label="Shot" data-ref="shots">
      ${PRESETS.map((p, i) => radio(p.id, `<canvas width="${THUMB_W}" height="${THUMB_H}" aria-hidden="true"></canvas><span>${esc(p.name)}</span>`, `class="shot" data-tip="${esc(p.blurb)}" data-kbd="${i + 1}"`)).join('')}
    </div>
  </section>
  <section class="timeline" aria-label="Timeline">
    <button class="icon-btn" type="button" data-ref="play" aria-label="Play" data-tip="Play" data-kbd="Space" aria-keyshortcuts="Space">${ICON.play}</button>
    <span class="tc" data-ref="now">0:00.00</span>
    <div class="scrub" data-ref="scrubBox">
      <canvas data-ref="ticks" aria-hidden="true"></canvas>
      <input type="range" data-ref="scrub" min="0" max="1" step="1" value="0" aria-label="Playhead">
    </div>
    <span class="tc dim" data-ref="total">0:00.00</span>
    <button class="icon-btn" type="button" data-ref="png" aria-label="Save this frame as PNG" data-tip="Save this frame as PNG">${ICON.still}</button>
    <button class="icon-btn kbd-hint" type="button" data-ref="help" aria-label="Keyboard shortcuts" data-tip="Keyboard shortcuts" data-kbd="?">${ICON.keys}</button>
  </section>
  <aside class="inspector" aria-label="Settings">
    <section class="group" aria-labelledby="g-screen">
      <h2 id="g-screen">Screen</h2>
      <div class="media">
        <canvas width="112" height="70" data-ref="mediaThumb" aria-hidden="true"></canvas>
        <div class="media-text"><div class="media-name" data-ref="mediaName"></div><div class="media-meta" data-ref="mediaMeta"></div></div>
      </div>
      <div class="media-actions">
        <button class="btn raised" type="button" data-ref="choose" data-tip="Choose a video or image" data-kbd="${MOD} O" aria-keyshortcuts="Control+O Meta+O">Choose file…</button>
        <button class="btn quiet" type="button" data-ref="demo" hidden>Use demo</button>
      </div>
      <p class="hint">Or drop a recording anywhere. Files stay on this device.</p>
      <input type="file" data-ref="file" accept="video/*,image/*,.mov,.mkv,.m4v" hidden>
    </section>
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
      <div class="label spaced"><span>Zoom</span><button class="value reset" type="button" data-ref="zoomValue" data-tip="Reset zoom"></button></div>
      <input type="range" data-ref="zoom" min="${MIN_ZOOM}" max="${MAX_ZOOM}" step="0.01" aria-label="Zoom">
    </section>
    <section class="group" aria-labelledby="g-focus">
      <h2 id="g-focus">Focus</h2>
      <div data-ref="focusList"></div>
      <button type="button" class="btn raised" data-ref="addFocus" aria-expanded="false" aria-controls="focus-placement">Add at playhead</button>
      <form id="focus-placement" data-ref="placement" hidden>
        <p class="hint" role="status">Click the device screen or enter a point measured from its top left.</p>
        <div class="row">
          <label class="field">X (%)<input class="input" name="x" type="number" min="0" max="100" step="any" value="50" required></label>
          <label class="field">Y (%)<input class="input" name="y" type="number" min="0" max="100" step="any" value="50" required></label>
        </div>
        <button class="btn raised" type="submit">Place zoom</button>
      </form>
    </section>
    <section class="group" aria-labelledby="g-bg">
      <h2 id="g-bg">Backdrop <span class="value" data-ref="bgName"></span></h2>
      <div class="swatches" role="radiogroup" aria-label="Backdrop" data-ref="bg">
        ${BACKDROPS.map((b) => radio(b.id, '', `class="swatch paper${b.color ? '' : ' clear'}" aria-label="${b.name}" data-tip="${b.name}"${b.color ? ` style="background:${b.color}"` : ''}`)).join('')}
        ${radio(CUSTOM_START, '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 4.5v7M4.5 8h7"/></svg>', 'class="swatch paper custom" aria-label="Custom color" data-tip="Custom color" data-ref="customBg"')}
        <input type="color" class="color-input" data-ref="bgColor" value="${CUSTOM_START}" tabindex="-1" aria-hidden="true">
      </div>
    </section>
    <section class="group" aria-labelledby="g-text">
      <h2 id="g-text">Text</h2>
      <div class="field"><label for="f-title">Title</label><input class="input" id="f-title" data-ref="title" type="text" maxlength="80" placeholder="Add a headline" autocomplete="off"></div>
      <div class="field"><label for="f-sub">Subtitle</label><input class="input" id="f-sub" data-ref="subtitle" type="text" maxlength="120" placeholder="Add a supporting line" autocomplete="off"></div>
      <div class="label spaced">Title position</div>
      <div class="seg" role="radiogroup" aria-label="Title position" data-ref="layout" style="--n:${TITLE_LAYOUTS.length}">
        <span class="seg-ind" aria-hidden="true"></span>
        ${TITLE_LAYOUTS.map((l) => radio(l, `<span>${LAYOUT_NAMES[l]}</span>`)).join('')}
      </div>
      <p class="hint" data-ref="layoutHint"></p>
      <div class="field spaced" data-ref="urlField"><label for="f-url">Address bar</label><input class="input" id="f-url" data-ref="url" type="text" inputmode="url" maxlength="60" placeholder="yourapp.com" autocomplete="off" spellcheck="false"></div>
    </section>
    <section class="group" aria-labelledby="g-format">
      <h2 id="g-format">Format</h2>
      <div class="label">Aspect ratio</div>
      <div class="seg" role="radiogroup" aria-label="Aspect ratio" data-ref="aspect" style="--n:${ASPECT_IDS.length}">
        <span class="seg-ind" aria-hidden="true"></span>
        ${ASPECT_IDS.map((a) => radio(a, `${aspectIcon(a)}<span>${a}</span>`)).join('')}
      </div>
      <div class="row spaced">
        <div class="field"><label for="f-res">Resolution</label><select class="select" id="f-res" data-ref="res">${RESOLUTIONS.map((r) => `<option value="${r.value}">${r.name}</option>`).join('')}</select></div>
        <div class="field"><label for="f-fps">Frame rate</label><select class="select" id="f-fps" data-ref="fps">${RATES.map((r) => `<option value="${r}">${r} fps</option>`).join('')}</select></div>
      </div>
      <div class="label spaced">Length <span class="value" data-ref="lenValue"></span></div>
      <input type="range" data-ref="len" min="${MIN_LEN}" max="${MAX_LEN}" step="0.5" aria-label="Length in seconds">
      <label class="check spaced"><input type="checkbox" data-ref="blur"><span>Motion blur and depth of field</span></label>
      <p class="hint">Like a film camera: moving edges smear and the backdrop falls out of focus. Pause the preview to see it.</p>
      <p class="hint" data-ref="formatHint" hidden></p>
    </section>
  </aside>
</main>
<div class="tip" data-ref="tip" aria-hidden="true"></div>
<div class="toasts" data-ref="toasts" role="status" aria-live="polite"></div>
<dialog class="keys" data-ref="keys" aria-labelledby="k-title">
  <h2 id="k-title">Keyboard shortcuts</h2>
  <dl>${SHORTCUTS.map(([what, keys]) => `<dt>${what}</dt><dd>${kbd(keys)}</dd>`).join('')}</dl>
  <form method="dialog"><button class="btn raised" type="submit">Done</button></form>
</dialog>`;
}

function refs(root: HTMLElement) {
  const get = <T extends HTMLElement = HTMLElement>(name: string) => {
    const el = root.querySelector<T>(`[data-ref="${name}"]`);
    if (!el) throw new Error(`Studio markup is missing ${name}`);
    return el;
  };
  return {
    status: get('status'),
    copy: get<HTMLButtonElement>('copy'),
    exportBtn: get<HTMLButtonElement>('export'),
    progress: get('progress'),
    main: get('main'),
    viewer: get('viewer'),
    frame: get('frame'),
    gl: get<HTMLCanvasElement>('gl'),
    overlay: get<HTMLCanvasElement>('overlay'),
    msg: get('msg'),
    caption: get('caption'),
    stats: get('stats'),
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
    aspect: get('aspect'),
    res: get<HTMLSelectElement>('res'),
    fps: get<HTMLSelectElement>('fps'),
    blur: get<HTMLInputElement>('blur'),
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
  const toast = toaster($.toasts);
  const state: State = { ...DEFAULTS, ...readHash((message) => toast(message, 'error')) };
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let lengthTouched = state.duration !== getPreset(state.preset).duration;
  let aspectTouched = new URLSearchParams(location.hash.slice(1)).has('ar');
  if (!aspectTouched) state.aspect = aspectFor(state.device);

  // Text fields get their value once; while typing, the DOM leads and state follows.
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
    for (const b of [$.exportBtn, $.png, $.play, $.choose]) b.disabled = true;
    return;
  }
  stage.configure(stageConfig(state));
  const gov = new Governor(window.devicePixelRatio || 1, MAX_PREVIEW_PIXELS);

  // -------------------------------------------------------------- playback state

  let t = 0;
  let playing = false;
  let placingAt: number | null = null;
  let lastNow = 0;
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
  let media: { name: string; src: ScreenSource } | null = null;
  let mediaToken = 0;
  let formatProblem = '';

  const totalFrames = () => Math.max(1, Math.round(state.duration * state.fps));

  const hud = {
    on: false,
    frames: 0,
    since: 0,
    show(first: string) {
      const { width, height } = stage.size;
      $.stats.textContent = `${first}\n${width} × ${height} px, ${gov.ratio.toFixed(2)}× density`;
    },
    frame(now: number) {
      if (!this.on || !playing) return;
      if (!this.since) this.since = now;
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
      if (lastNow) {
        t += Math.min(0.1, (now - lastNow) / 1000);
        if (t >= state.duration) t %= state.duration;
      }
      lastNow = now;
      dirty = true;
      raf = requestAnimationFrame(loop);
    }
    if (!visible) return;
    if (!dirty) {
      // Paused: refine toward the exported look, one sub-frame per display frame, once
      // scrubbing has settled. Converges in REFINE_SAMPLES frames, then goes idle.
      if (playing || !state.blur || reduceMotion) return;
      if (now - lastLive < 160) {
        raf = requestAnimationFrame(loop);
        return;
      }
      if (!stage.refine(t, `${JSON.stringify(stage.config)}|${mediaToken}`)) raf = requestAnimationFrame(loop);
      return;
    }
    dirty = false;
    stage.renderLive(t);
    syncTime();
    if (gov.tick(now)) applySize();
    hud.frame(now);
    if (!playing && state.blur && !reduceMotion) {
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
    lastNow = 0;
    if (on) {
      stage.media.play?.();
    } else {
      stage.media.pause?.();
      // Rest on a whole frame, so what you see is exactly what a PNG or the export shows.
      t = Math.min(totalFrames() - 1, Math.round(t * state.fps)) / state.fps;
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
    t = clamp(Math.round(f), 0, totalFrames() - 1) / state.fps;
    lastNow = 0;
    requestRender();
  }

  function syncTime() {
    const max = totalFrames() - 1;
    const f = Math.min(max, Math.floor(t * state.fps + 1e-6));
    if (f === shownFrame) return;
    shownFrame = f;
    $.scrub.value = String(f);
    $.scrub.style.setProperty('--p', `${max ? (f / max) * 100 : 0}%`);
    $.now.textContent = fmtTime(f / state.fps);
    if (!playing) $.scrub.setAttribute('aria-valuetext', `${(f / state.fps).toFixed(2)} seconds`);
  }

  function syncTimeline() {
    $.scrub.max = String(totalFrames() - 1);
    $.total.textContent = fmtTime(state.duration);
    t = Math.min(t, (totalFrames() - 1) / state.fps);
    shownFrame = -1;
    drawTicks();
  }

  // -------------------------------------------------------------- layout

  function layout() {
    if (!availW || !availH) return;
    const [a, b] = ASPECTS[state.aspect];
    $.viewer.style.setProperty('--ar', (a / b).toFixed(4)); // narrow screens size the viewer from it
    const maxH = Math.max(60, availH - CAPTION_SPACE);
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
    gov.setArea(cssW * cssH);
    applySize();
  }

  /**
   * Milliseconds a frame takes at the current size: a few frames, each waited on with a
   * one-pixel read. Only for startup, while the canvas is invisible; the read stalls.
   */
  function frameCost() {
    const gl = stage.renderer.getContext();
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
    if (stage.setSize(cssW, cssH, gov.ratio)) requestRender();
  }

  new ResizeObserver(([entry]) => {
    availW = entry.contentRect.width;
    availH = entry.contentRect.height;
    layout();
  }).observe($.viewer);

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) requestRender();
  }).observe($.frame);

  // The shot strip fits most widths; when it can't, fade the side that has more shots.
  const shotEdges = () => {
    const el = $.shots;
    const more = el.scrollWidth - el.clientWidth;
    el.classList.toggle('more-left', more > 1 && el.scrollLeft > 1);
    el.classList.toggle('more-right', more > 1 && el.scrollLeft < more - 1);
  };
  $.shots.addEventListener('scroll', shotEdges, { passive: true });
  new ResizeObserver(shotEdges).observe($.shots);

  let scrubW = 0;
  new ResizeObserver(([entry]) => {
    scrubW = entry.contentRect.width;
    drawTicks();
  }).observe($.scrubBox);

  /** A ruler under the playhead: seconds and half seconds, aligned with the thumb's travel. */
  function drawTicks() {
    if (!scrubW) return;
    const h = 32;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const c = $.ticks;
    c.width = Math.round(scrubW * dpr);
    c.height = Math.round(h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, scrubW, h);
    const max = totalFrames() - 1;
    const inset = 1.5; // half the playhead's width
    for (let half = 0; half <= state.duration * 2; half++) {
      const f = Math.min(max, half * 0.5 * state.fps);
      const x = Math.round(inset + (scrubW - inset * 2) * (max ? f / max : 0) - 0.5);
      const major = half % 2 === 0;
      ctx.fillStyle = major ? '#585858' : '#404040';
      ctx.fillRect(x, major ? 23 : 25, 1, major ? 5 : 3);
    }
    ctx.fillStyle = '#ddd';
    for (const z of state.focus) {
      const x = inset + (scrubW - inset * 2) * Math.min(1, z.at * state.fps / Math.max(1, max));
      ctx.beginPath();
      ctx.moveTo(x - 3, 4);
      ctx.lineTo(x + 3, 4);
      ctx.lineTo(x, 9);
      ctx.fill();
    }
  }

  // -------------------------------------------------------------- controls

  function syncControls() {
    check($.shots, state.preset);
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
    $.res.value = String(state.res);
    $.fps.value = String(state.fps);
    $.blur.checked = state.blur;
    $.len.value = String(state.duration);
    $.len.style.setProperty('--p', `${((state.duration - MIN_LEN) / (MAX_LEN - MIN_LEN)) * 100}%`);
    $.lenValue.textContent = fmtSeconds(state.duration);
    $.urlField.hidden = state.device !== 'browser';
    const clear = backdrop.color === null;
    $.frame.classList.toggle('checker', clear);
    const { width, height } = outputSize(state);
    $.caption.textContent = `${width} × ${height} at ${state.fps} fps${clear ? ', transparent WebM' : ''}`;
  }

  /** What Auto and Beside do with the current frame and device, in a sentence. */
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
    const changed = (k: keyof State) => prev[k] !== state[k];
    stage.configure(stageConfig(state));
    if (changed('aspect')) layout();
    if (changed('duration') || changed('fps')) syncTimeline();
    if (changed('focus')) drawTicks();
    if (placingAt !== null) setPlacement(null);
    if (changed('device') || changed('finish') || changed('background') || changed('zoom') || (changed('url') && state.device === 'browser')) {
      scheduleThumbs();
    }
    if (changed('aspect') || changed('res') || changed('fps') || changed('background')) void checkFormat();
    syncControls();
    saveHash();
    requestRender();
  }

  function pickShot(id: string) {
    const p = getPreset(id);
    update(lengthTouched ? { preset: p.id } : { preset: p.id, duration: p.duration });
    radios($.shots).forEach((b) => {
      if (b.dataset.value === p.id) b.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
    });
    if (reduceMotion) {
      setPlaying(false);
      seekFrame(p.still * state.duration * state.fps);
    } else {
      seekFrame(0);
      setPlaying(true);
    }
  }

  let formatToken = 0;
  /** Warn before export, not after, when this browser can't encode the chosen format. */
  async function checkFormat() {
    const token = ++formatToken;
    const { width, height } = outputSize(state);
    const clear = getBackdrop(state.background).color === null;
    let problem = '';
    if (!canExportInBrowser()) {
      problem = 'This browser can’t encode video. Use a recent Chrome, Edge or Safari, or the command-line tool.';
    } else if (!(await supportsVideo(clear ? 'webm' : 'mp4', width, height, state.fps, clear).catch(() => true))) {
      const res = RESOLUTIONS.find((r) => r.value === state.res)?.name ?? `${state.res}p`;
      problem = clear
        ? 'This browser can’t encode transparent video. Pick a backdrop color, or use the command-line tool.'
        : `This browser can’t encode ${res} at ${state.fps} fps. Try a lower resolution or frame rate.`;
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
    const q = new URLSearchParams();
    const put = (key: string, value: string | number, fallback: string | number) => {
      if (value !== fallback) q.set(key, String(value));
    };
    put('shot', state.preset, DEFAULTS.preset);
    put('device', state.device, DEFAULTS.device);
    put('finish', state.finish, DEFAULTS.finish);
    put('bg', state.background, DEFAULTS.background);
    put('title', state.title, DEFAULTS.title);
    put('sub', state.subtitle, DEFAULTS.subtitle);
    put('url', state.url, DEFAULTS.url);
    put('layout', state.layout, DEFAULTS.layout);
    put('zoom', state.zoom, DEFAULTS.zoom);
    for (const z of state.focus) q.append('focus', [z.at, z.x, z.y, z.scale, z.hold].join(','));
    if (lengthTouched || state.focus.length) put('len', state.duration, getPreset(state.preset).duration);
    if (aspectTouched) put('ar', state.aspect, '');
    put('res', state.res, DEFAULTS.res);
    put('fps', state.fps, DEFAULTS.fps);
    if (!state.blur) q.set('blur', '0');
    const s = q.toString();
    history.replaceState(history.state, '', s ? `#${s}` : `${location.pathname}${location.search}`);
  }

  // -------------------------------------------------------------- shot thumbnails

  const thumbCtx = [...$.shots.querySelectorAll('canvas')].map((c) => c.getContext('2d')!);
  let thumbStage: Stage | null = null;
  let thumbQueue: number[] = [];
  let thumbBusy = false;
  let thumbTimer = 0;

  function scheduleThumbs(delay = 160) {
    clearTimeout(thumbTimer);
    thumbTimer = window.setTimeout(startThumbs, delay);
  }

  let thumbFailed = false;

  /** The thumbnail renderer: a second, small GL context with its own environment. */
  function makeThumbStage() {
    if (thumbStage || thumbFailed) return thumbStage;
    try {
      thumbStage = new Stage(document.createElement('canvas'), undefined, { lite: true });
      thumbStage.setSize(THUMB_W, THUMB_H, 1);
    } catch {
      thumbFailed = true; // No second context: the shot names still work.
    }
    return thumbStage;
  }

  function startThumbs() {
    if (exporting) return scheduleThumbs(800);
    if (!makeThumbStage()) return;
    thumbStage!.setSource(media ? stillOf(media.src) : null);
    thumbQueue = PRESETS.map((_, i) => i);
    if (!thumbBusy) pumpThumbs();
  }

  function pumpThumbs() {
    const i = thumbQueue.shift();
    const ts = thumbStage;
    if (i === undefined || !ts || exporting) {
      thumbBusy = false;
      return;
    }
    thumbBusy = true;
    whenIdle(async () => {
      const p = PRESETS[i];
      ts.configure({ ...stageConfig(state), preset: p.id, title: '', subtitle: '', duration: p.duration, focus: [] });
      await ts.warm(); // a new cast compiles off the main thread instead of stalling playback
      await ts.renderExact(p.still * p.duration);
      const ctx = thumbCtx[i];
      ctx.clearRect(0, 0, THUMB_W, THUMB_H);
      ctx.drawImage(ts.canvas, 0, 0, THUMB_W, THUMB_H);
      pumpThumbs();
    });
  }

  // -------------------------------------------------------------- media

  function showMedia(loadingName?: string) {
    const ctx = $.mediaThumb.getContext('2d')!;
    ctx.fillStyle = '#191919';
    ctx.fillRect(0, 0, 112, 70);
    if (loadingName) {
      $.mediaName.textContent = loadingName;
      $.mediaMeta.textContent = 'Loading…';
      return;
    }
    const src = stage.media;
    drawCover(ctx, src.image, 112, 70);
    $.demo.hidden = !media;
    if (!media) {
      $.mediaName.textContent = 'Sample calendar app';
      $.mediaName.removeAttribute('title');
      $.mediaMeta.textContent = 'Built-in demo, animated';
      return;
    }
    $.mediaName.textContent = media.name;
    $.mediaName.title = media.name;
    const size = `${src.width} × ${src.height}`;
    $.mediaMeta.textContent = Number.isFinite(src.duration) ? `${size}, ${fmtClock(src.duration)}` : size;
  }

  async function loadFile(file: File) {
    if (exporting) return;
    const isVideo = file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name);
    const isImage = !isVideo && (file.type.startsWith('image/') || /\.(png|jpe?g|webp|avif|gif|bmp)$/i.test(file.name));
    if (!isVideo && !isImage) {
      toast('Mockreel takes videos (MP4, MOV, WebM) and images (PNG, JPEG, WebP).', 'error');
      return;
    }
    const token = ++mediaToken;
    showMedia(file.name);
    let src: ScreenSource;
    try {
      src = isVideo ? await VideoSource.fromBlob(file) : await loadImage(file);
    } catch (err) {
      if (token === mediaToken) {
        showMedia();
        toast(errorText(err), 'error');
      }
      return;
    }
    if (token !== mediaToken) return src.dispose();
    media = { name: file.name, src };
    stage.setSource(src);
    if (isVideo && src.duration >= MIN_LEN && src.duration <= MAX_LEN) {
      // Short recordings set the clip length, so the video plays exactly once.
      lengthTouched = true;
      update({ duration: Math.round(src.duration * 2) / 2 });
    }
    if (playing) src.play?.();
    showMedia();
    scheduleThumbs();
    requestRender();
  }

  function useDemo() {
    mediaToken++;
    media = null;
    stage.setSource(null);
    showMedia();
    scheduleThumbs();
    requestRender();
  }

  // -------------------------------------------------------------- export

  function setProgress(p: number | null) {
    const bar = $.progress.firstElementChild as HTMLElement;
    if (p === null) {
      $.progress.classList.remove('on');
      $.status.textContent = '';
      bar.style.transform = 'scaleX(0)';
      return;
    }
    $.progress.classList.add('on');
    bar.style.transform = `scaleX(${p})`;
    $.status.textContent = `Exporting ${Math.floor(p * 100)}%`;
  }

  async function runExport() {
    if (abort) {
      abort.abort();
      return;
    }
    const { width, height } = outputSize(state);
    const alpha = getBackdrop(state.background).color === null;
    const format = alpha ? 'webm' : 'mp4';
    await checkFormat();
    if (formatProblem) {
      toast(formatProblem, 'error');
      return;
    }
    abort = new AbortController();
    const resume = playing;
    setPlaying(false);
    hideTip();
    exporting = true;
    $.main.inert = true;
    $.exportBtn.textContent = 'Cancel';
    $.exportBtn.classList.replace('primary', 'raised');
    $.exportBtn.dataset.tip = 'Cancel export';
    $.exportBtn.dataset.kbd = 'Esc';
    setProgress(0);
    stage.setSize(width, height, 1);
    stage.samples = state.blur ? EXPORT_SAMPLES : 1;
    const started = performance.now();
    let shown = -1;
    try {
      const blob = await exportVideo(stage, {
        width,
        height,
        fps: state.fps,
        duration: state.duration,
        format,
        alpha,
        signal: abort.signal,
        onProgress(done, total) {
          const pct = Math.floor((done / total) * 100);
          if (pct !== shown) {
            shown = pct;
            setProgress(done / total);
          }
        },
      });
      const name = `mockreel-${state.preset}-${width}x${height}.${format}`;
      download(blob, name);
      const secs = (performance.now() - started) / 1000;
      toast(`Exported ${name} (${fmtBytes(blob.size)}) in ${secs.toFixed(1)}${NBSP}s`);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') toast('Export cancelled');
      else toast(errorText(err), 'error');
    } finally {
      abort = null;
      exporting = false;
      $.main.inert = false;
      $.exportBtn.textContent = 'Export';
      $.exportBtn.classList.replace('raised', 'primary');
      $.exportBtn.dataset.tip = 'Export video';
      $.exportBtn.dataset.kbd = `${MOD} E`;
      setProgress(null);
      applySize();
      requestRender();
      if (resume) setPlaying(true);
    }
  }

  async function savePng() {
    if (exporting) return;
    const { width, height } = outputSize(state);
    setPlaying(false);
    const f = Math.round(t * state.fps);
    exporting = true;
    stage.setSize(width, height, 1);
    try {
      stage.shutterFps = state.fps;
      const blob = await exportPng(stage, f / state.fps, width, height, state.blur ? STILL_SAMPLES : 1);
      const name = `mockreel-${state.preset}-${(f / state.fps).toFixed(2)}s.png`;
      download(blob, name);
      toast(`Saved ${name}`);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      exporting = false;
      applySize();
      requestRender();
    }
  }

  async function copyLink() {
    writeHash();
    try {
      await navigator.clipboard.writeText(location.href);
      toast(media ? 'Link copied. Your recording stays on this device.' : 'Link copied');
    } catch {
      toast('Couldn’t copy the link. Copy it from the address bar instead.', 'error');
    }
  }

  // -------------------------------------------------------------- wiring

  onRadio($.shots, pickShot);
  onRadio($.device, (v) => {
    const device = v as DeviceKind;
    if (aspectTouched || aspectFor(device) === state.aspect) return update({ device });
    update({ device, aspect: aspectFor(device) });
    toast(`Switched to ${state.aspect} for the ${device}. Pick another aspect ratio under Format to keep it.`);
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
  $.blur.addEventListener('change', () => update({ blur: $.blur.checked }));
  $.len.addEventListener('input', () => {
    lengthTouched = true;
    update({ duration: Number($.len.value) });
  });
  $.title.addEventListener('input', () => update({ title: $.title.value }));
  $.subtitle.addEventListener('input', () => update({ subtitle: $.subtitle.value }));
  let urlTimer = 0;
  $.url.addEventListener('input', () => {
    // The address bar is baked into the device, so rebuild once typing pauses.
    clearTimeout(urlTimer);
    urlTimer = window.setTimeout(() => update({ url: $.url.value.trim() }), 220);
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
      seekFrame(state.focus[index].at * state.fps);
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
  $.choose.addEventListener('click', () => $.file.click());
  $.file.addEventListener('change', () => {
    const f = $.file.files?.[0];
    if (f) void loadFile(f);
    $.file.value = '';
  });
  $.demo.addEventListener('click', useDemo);
  $.exportBtn.addEventListener('click', () => void runExport());
  $.copy.addEventListener('click', () => void copyLink());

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
    if (!f) return;
    e.preventDefault();
    void loadFile(f);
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
      void runExport();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && key === 'o') {
      e.preventDefault();
      if (!exporting) $.file.click();
      return;
    }
    if (e.key === 'Escape' && abort) {
      e.preventDefault();
      abort.abort();
      return;
    }
    if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey || exporting || $.keys.open) return;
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
        seekFrame(Math.round(t * state.fps) + (e.key === 'ArrowLeft' ? -step : step));
        return;
      }
      case 'Home':
      case 'End':
        if (onRange) return;
        e.preventDefault();
        setPlaying(false);
        seekFrame(e.key === 'Home' ? 0 : totalFrames() - 1);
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

  syncControls();
  renderFocusList();
  syncTimeline();
  showMedia();
  // Compile shaders in parallel instead of freezing the page on the first frame. The main
  // thread is free while that runs, so the thumbnail renderer is built now, not mid-playback.
  const warming = stage.warm().catch(() => {});
  await new Promise((r) => setTimeout(r, 0)); // a task boundary: input and paint get through
  makeThumbStage();
  await warming;
  warmed = true;
  // On a dense display, a GPU that can't hold full density starts at one it can, instead
  // of stepping down (a visible resize) a second into playback. Smaller canvases skip the
  // measurement: it delays the first frame, and any GPU holds them.
  const { width, height } = stage.size;
  if (cssW && width * height > 1.5e6) {
    const ms = frameCost();
    if (ms > 14) {
      gov.seed(width * height * clamp(9 / (ms - 2), 0.36, 1));
      applySize();
    }
  }
  // First frames pay one-time GPU costs (texture uploads, buffers): draw the preview and
  // the first thumbnail while the canvas is still invisible, so the fade-in runs smooth.
  requestRender();
  startThumbs();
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
  setTimeout(() => whenIdle(() => void stage.prewarm(DEVICES.map((d) => d.id)).catch(() => {})), 1200);
  // The encoder probe can stall the GPU for a moment (it wakes the hardware encoder), so
  // it waits for a sign of export instead of landing mid-playback. Settings changes and
  // export itself also run it. Without WebCodecs the answer needs no probe: show it now.
  if (!canExportInBrowser()) void checkFormat();
  const warmEncoder = () => void checkFormat();
  $.exportBtn.addEventListener('pointerenter', warmEncoder, { once: true });
  $.exportBtn.addEventListener('focus', warmEncoder, { once: true });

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
