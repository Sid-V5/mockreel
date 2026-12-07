import { measurePage, withSitePage } from './site-page.mjs';
import { clickFrame } from './site-motion.mjs';

const desktop = { width: 1280, height: 800 };
const phone = { width: 390, height: 844 };
const tablet = { width: 1024, height: 748 };
const round = value => Math.round(value * 1000) / 1000;

function responsive(wide, narrow) {
  const a = wide.layout, b = narrow.layout;
  return b.width <= phone.width + 2 && b.overflow <= phone.width + 8 && b.heroRight <= phone.width + 8 &&
    b.heroLeft >= -4 && b.heroWidth > 90 &&
    (b.heroHeight > a.heroHeight * 1.12 || b.font < a.font * .9 || b.navItems < a.navItems ||
      b.lines > a.lines || (b.heroWidth < a.heroWidth * .8 && b.contentHeight > a.contentHeight * 1.12));
}

function paper({ theme, dark, background }) {
  // Mix into opposite-value paper so a dark hero has a light silhouette and
  // a white hero still has a visible edge. Keep the hue of the product.
  const mix = dark ? .68 : .52, target = dark ? 250 : 20;
  const tint = theme.map(c => c * (1 - mix) + target * mix);
  const brightness = rgb => rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
  const value = brightness(tint), hero = brightness(background);
  const correction = dark ? Math.max(0, hero + 55 - value) / (255 - value) : Math.max(0, value - hero + 55) / value;
  return '#' + tint.map(c => Math.round(c + ((dark ? 255 : 0) - c) * correction).toString(16).padStart(2, '0')).join('');
}

function tourCapture(page, cursorOn) {
  const cursor = cursorOn && page.cta ? { x: round(page.cta.x), y: round(page.cta.y), at: .19 } : undefined;
  const start = cursor ? .4 : .07;
  const stops = [{ at: 0, y: 0 }, { at: start, y: 0 }];
  const sections = page.sections.slice(0, cursor ? 2 : 3);
  const positions = sections.map(section => section.y);
  if (!positions.length && page.maxY > 80) positions.push(Math.min(page.maxY, desktop.height));
  const span = (1 - start) / Math.max(1, positions.length);
  for (const [i, y] of positions.entries()) {
    stops.push({ at: round(start + (i + .54) * span), y, label: sections[i]?.label || 'Page detail' }, { at: round(start + (i + 1) * span), y });
  }
  return { viewport: desktop, stops, ...(cursor ? { cursor } : {}) };
}

function featurePlan(input, options, page) {
  const title = options.title ?? page.title, subtitle = options.subtitle ?? page.subtitle;
  const bg = options.bg ?? (page.dark ? 'mist' : 'iris');
  const url = new URL(input);
  const section = page.sections[0];
  const target = { x: round(section?.x ?? .55), y: round(section?.headingY ?? .38) };
  const scroll = section?.y ?? Math.min(page.maxY, desktop.height);
  const cursor = options.cursor && page.cta ? { x: round(page.cta.x), y: round(page.cta.y), at: .34, to: target } : undefined;
  const tour = round(options.length * .625);
  const opening = round(options.length * .20);
  const scene = { input, device: 'window', bg, zoom: options.zoom ?? 1 };
  const stops = [{ at: 0, y: 0 }, { at: .48, y: 0 }, { at: .86, y: scroll, label: section?.label ?? 'Page detail' }, { at: 1, y: scroll }];
  const focus = cursor ? [] : [{ ...target, at: round(tour * .62), scale: 1.5, hold: .15 }];
  return { style: 'feature', transition: 'dip', scenes: [
    { ...scene, preset: 'glide', title, subtitle, duration: opening, capture: { viewport: desktop } },
    { ...scene, preset: 'focus', duration: tour, capture: { viewport: desktop, stops, ...(cursor ? { cursor } : {}) }, focus },
    { ...scene, preset: 'focus', title, subtitle: url.host + url.pathname.replace(/\/$/, '') + url.search + url.hash,
      duration: round(options.length - opening - tour), capture: { viewport: desktop } },
  ] };
}

export async function directSite(browser, input, options) {
  const inspect = (viewport, mobile = false) => withSitePage(browser, input, viewport, mobile, p => p.evaluate(measurePage));
  const wide = await inspect(desktop);
  if (options.style === 'feature') return featurePlan(input, options, wide);
  const opening = options.device;
  const showMobile = options.mobile && options.scenes >= 4 && opening !== 'phone';
  let mobile;
  if (showMobile) {
    try { mobile = await inspect(phone, true); }
    catch (err) { console.error('  Skipping phone shot: ' + err.message); }
  }
  const bg = options.bg ?? paper(wide);
  const title = options.title ?? wide.title, subtitle = options.subtitle ?? wide.subtitle;
  const viewport = opening === 'phone' ? phone : opening === 'tablet' ? tablet : desktop;
  const capture = tourCapture(wide, options.cursor);
  const scenes = [
    {
      input, device: opening, preset: options.length >= 12 && opening === 'laptop' ? 'keynote' : 'hero',
      bg, title, subtitle, zoom: options.zoom ?? .92, capture: { viewport }, duration: 4
    },
    { input, device: 'browser', preset: 'hero', bg, zoom: options.zoom ?? 1.14, capture, duration: 7 },
  ];
  if (mobile && responsive(wide, mobile)) {
    scenes.push({ input, device: 'phone', preset: 'float', bg, capture: { viewport: phone }, duration: 3 });
  }
  const url = new URL(input);
  scenes.push({
    input, device: opening, preset: 'hero', bg, title, subtitle: url.host + url.pathname.replace(/\/$/, '') + url.search + url.hash,
    zoom: options.zoom ?? .88, capture: { viewport }, duration: 3
  });
  const weight = scenes.reduce((sum, scene) => sum + scene.duration, 0);
  for (const scene of scenes) scene.duration = round(scene.duration * options.length / weight);
  if (!capture.cursor) {
    const section = wide.sections.at(Math.min(2, wide.sections.length - 1));
    const target = section ? { x: section.x, y: section.headingY } : wide.cta || { x: .5, y: .36 };
    scenes[1].focus = [{
      at: round(scenes[1].duration * (section ? capture.stops.at(-2).at : .22)),
      x: round(target.x), y: round(target.y), scale: 1.65, hold: .55
    }];
  }
  return { style: 'product', transition: 'dip', scenes };
}

export function validateCapture(value, input, label) {
  function fields(obj, allowed, name) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(name + ' must be an object.');
    for (const key of Object.keys(obj)) if (!allowed.includes(key)) throw new Error(name + ' has unknown field "' + key + '".');
  }
  const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
  if (!/^https?:\/\//i.test(input)) throw new Error(label + ' requires an HTTP(S) scene input.');
  fields(value, ['viewport', 'stops', 'cursor'], label);
  fields(value.viewport, ['width', 'height'], label + ' viewport');
  for (const n of [value.viewport.width, value.viewport.height]) {
    if (!Number.isInteger(n) || n < 64 || n > 4096) throw new Error(label + ' viewport width and height must be integers from 64 to 4096.');
  }
  if (value.stops !== undefined) {
    if (!Array.isArray(value.stops) || !value.stops.length) throw new Error(label + ' stops must be a nonempty array.');
    let last = -1;
    for (const stop of value.stops) {
      fields(stop, ['at', 'y', 'label'], label + ' stop');
      if (stop.label !== undefined && typeof stop.label !== 'string') throw new Error(label + ' stop label must be text.');
      if (!unit(stop.at) || stop.at <= last || !Number.isFinite(stop.y) || stop.y < 0) {
        throw new Error(label + ' stops need strictly increasing at values from 0 to 1 and nonnegative CSS-pixel y positions.');
      }
      last = stop.at;
    }
  }
  if (value.cursor !== undefined) {
    fields(value.cursor, ['x', 'y', 'at', 'to'], label + ' cursor');
    const { x, y, at } = value.cursor;
    if (!unit(x) || !unit(y) || !unit(at) || at >= 1) throw new Error(label + ' cursor needs normalized x, y and click time at (0 to less than 1).');
    if (value.cursor.to !== undefined) {
      fields(value.cursor.to, ['x', 'y'], label + ' cursor destination');
      if (!unit(value.cursor.to.x) || !unit(value.cursor.to.y) || at >= .48) throw new Error(label + ' cursor destination needs normalized x and y and a click before .48.');
    }
  }
  return value;
}

export function clickFocus(cursor, duration, viewport, device, fps) {
  const click = clickFrame(cursor.at, duration, fps) / fps;
  // The glass dimensions in devices.ts exclude the bezel. screenTexture
  // centers a horizontal crop and anchors a vertical crop to the top edge.
  const glass = device === 'window' ? viewport.width / viewport.height : device === 'phone' ? .724 / 1.564 : device === 'tablet' ? 1.86 / 1.36 : 16 / 10;
  const crop = viewport.width / viewport.height / glass;
  const x = crop > 1 ? .5 + (cursor.x - .5) * crop : cursor.x;
  const y = crop < 1 ? cursor.y / crop : cursor.y;
  if (x < 0 || x > 1 || y < 0 || y > 1) throw new Error('Capture cursor is outside the visible device screen. Adjust its position or viewport.');
  if (cursor.to && device === 'window') {
    const at = duration * .09;
    return { at, x, y, scale: 1.55, hold: Math.max(0, duration - at - 2.1) };
  }
  return { at: Math.max(0, click - .75), x, y, scale: 1.85, hold: Math.min(.55, duration * .065) };
}

