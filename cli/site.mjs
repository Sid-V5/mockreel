import { measurePage, visibleTarget, withSitePage } from './site-page.mjs';
import { captureDensity, clickFrame } from './site-motion.mjs';

const desktop = { width: 1280, height: 800 };
const phone = { width: 390, height: 844 };
const tablet = { width: 1024, height: 748 };
const round = value => Math.round(value * 1000) / 1000;

function responsive(wide, narrow) {
  const a = wide.layout, b = narrow.layout;
  return b.hasHeading && b.width <= phone.width + 2 && b.overflow <= phone.width + 8 && b.heroRight <= phone.width + 8 &&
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

async function inspect(browser, input, options, viewport, mobile) {
  const density = captureDensity(viewport, options.width, options.height, mobile ? 2 : 1.5);
  return withSitePage(browser, input, viewport, mobile, async (page, tick) => {
    const result = await page.evaluate(measurePage);
    const cta = result.cta && await page.evaluate(visibleTarget, { selector: result.cta.selector, action: true });
    const sections = [];
    const labels = new Set();
    for (const section of result.sections) {
      const label = section.label.toLowerCase();
      if (labels.has(label) || sections.some(other => Math.abs(other.y - section.y) < viewport.height * .64)) continue;
      let hit;
      for (const y of [section.y, Math.round(section.y - viewport.height * .14)]) {
        await page.evaluate(y => scrollTo({ top: y, behavior: 'instant' }), y);
        await tick(200);
        hit = await page.evaluate(visibleTarget, { selector: section.selector });
        if (hit && hit.scrollY >= viewport.height * .4 &&
          sections.every(other => Math.abs(other.y - hit.scrollY) >= viewport.height * .64)) break;
        hit = null;
      }
      if (!hit) continue;
      sections.push({ ...section, ...hit, y: hit.scrollY, headingY: hit.y });
      labels.add(label);
      if (sections.length === 3) break;
    }
    return { ...result, cta: cta && { ...result.cta, ...cta }, sections };
  }, undefined, density);
}

function tourCapture(page, duration, feature, cursorOn) {
  const action = cursorOn && page.cta;
  const maxSections = feature ? (action ? 1 : 2) : 3;
  const sections = page.sections.slice(0, Math.min(maxSections, Math.max(1, Math.floor((duration - 1) / 2))))
    .sort((a, b) => a.y - b.y);
  const cursor = action && duration >= (sections.length ? 5.5 : 3.8) ? {
    x: round(action.x), y: round(action.y), at: round(1.35 / duration), selector: action.selector,
  } : undefined;
  if (!cursor && !sections.length) return null;
  const first = cursor ? 0 : sections[0].y;
  const stops = [{ at: 0, y: first, ...(!cursor && { label: sections[0].label }) }];
  const upcoming = cursor ? sections : sections.slice(1);
  const begin = cursor ? 3.3 : .75;
  const last = sections.at(-1);
  const zoom = last && (cursor ? feature && duration >= 8 : duration >= 4.2);
  const settle = zoom ? (feature && duration >= 7 ? 3.75 : 2.65) : 1;
  const hold = settle > 3 ? .85 : .28;
  if (upcoming.length) {
    const travel = (duration - begin - settle) / upcoming.length;
    stops.push({ at: round(begin / duration), y: first });
    for (const [i, section] of upcoming.entries()) {
      const at = begin + travel * (i + 1);
      stops.push({ at: round((at - (i === upcoming.length - 1 ? 0 : travel * .40)) / duration), y: section.y, label: section.label });
      if (i < upcoming.length - 1) stops.push({ at: round(at / duration), y: section.y });
    }
  }
  const at = upcoming.length ? duration - settle + .12 : .32;
  const focus = zoom ? [{ at: round(at), x: round(last.x), y: round(last.headingY), scale: feature ? 1.65 : 1.55, hold }] : [];
  return { capture: { viewport: desktop, stops, ...(cursor && { cursor }), ...(zoom && { target: last.selector }) }, focus };
}

export async function directSite(browser, input, options) {
  const feature = options.style === 'feature';
  const wide = await inspect(browser, input, options, desktop, false);
  const tryPhone = options.device === 'phone' || (!feature && options.mobile && options.scenes >= 4 && options.length >= 13);
  let phonePage;
  if (tryPhone) {
    try { phonePage = await inspect(browser, input, options, phone, true); }
    catch (err) { console.error('  Skipping phone shot: ' + err.message); }
  }
  const mobile = phonePage && responsive(wide, phonePage);
  const device = options.device === 'phone' && !mobile ? 'laptop' : options.device ?? (feature ? 'window' : 'laptop');
  const showPhone = mobile && device !== 'phone' && (wide.sections.length || (wide.cta && options.cursor));
  const viewport = device === 'phone' ? phone : device === 'tablet' ? tablet : desktop;
  const bg = options.bg ?? (feature ? (wide.dark ? 'mist' : 'iris') : paper(wide));
  const url = new URL(input);
  const address = url.host + url.pathname.replace(/\/$/, '');
  const end = Math.min(3.2, Math.max(1.8, options.length * .18));
  const opening = Math.min(5, Math.max(1.8, options.length * .23));
  const mobileTime = showPhone ? 2.6 : 0;
  const available = options.length - end - opening - mobileTime;
  // A single section without a CTA has enough motion for a shorter tour.
  const sparse = !options.fixedLength && wide.sections.length + Number(!!(wide.cta && options.cursor)) === 1;
  const tourTime = round(sparse ? Math.min(5.4, available) : available);
  const tour = tourCapture(wide, tourTime, feature, options.cursor);
  const scenes = [{
    input, device, bg,
    preset: options.preset ?? (device === 'window' ? 'glide' : device === 'laptop' && opening >= 3.4 ? 'keynote' : 'hero'),
    title: options.title ?? wide.title, subtitle: options.subtitle ?? wide.subtitle,
    zoom: options.zoom ?? .94, capture: { viewport }, duration: round(tour ? opening : options.fixedLength ? options.length - end : Math.min(5, options.length - end)),
  }];
  if (tour) scenes.push({ input, device: 'window', bg, preset: 'focus', zoom: options.zoom ?? 1.07, duration: tourTime, ...tour });
  if (showPhone) scenes.push({ input, device: 'phone', bg, preset: 'float', capture: { viewport: phone }, duration: mobileTime });
  const rest = round(options.length - scenes.reduce((sum, scene) => sum + scene.duration, 0));
  // A short page still gets a readable opener and card; leave out an empty tour.
  scenes.push({
    input, device: 'window', preset: 'focus', bg, card: true, duration: Math.min(3.2, rest),
    title: wide.brand || address,
    subtitle: wide.brand && wide.brand !== address ? address : '',
  });
  return { style: options.style, transition: 'dip', scenes };
}

export function validateCapture(value, input, label) {
  function fields(obj, allowed, name) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(name + ' must be an object.');
    for (const key of Object.keys(obj)) if (!allowed.includes(key)) throw new Error(name + ' has unknown field "' + key + '".');
  }
  const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
  if (!/^https?:\/\//i.test(input)) throw new Error(label + ' requires an HTTP(S) scene input.');
  fields(value, ['viewport', 'stops', 'cursor', 'target'], label);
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
  const selector = text => typeof text === 'string' && text.length > 0 && text.length < 4096;
  if (value.target !== undefined && !selector(value.target)) throw new Error(label + ' target must be a CSS selector.');
  if (value.cursor !== undefined) {
    fields(value.cursor, ['x', 'y', 'at', 'to', 'selector'], label + ' cursor');
    if (value.cursor.selector !== undefined && !selector(value.cursor.selector)) throw new Error(label + ' cursor selector must be text.');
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
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  const at = click * .80; // the cursor arrives at .79 of the time to the click
  const until = cursor.to && device === 'window' ? duration * .86 : click + .55;
  const hold = Math.max(0, until - at - 1);
  if (at + 2.25 + hold > duration) return null;
  return { at, x, y, scale: 1.75, hold };
}

