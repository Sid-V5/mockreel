import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { visibleTarget, withSitePage } from './site-page.mjs';
import { clickFocus } from './site.mjs';
import { captureCount, captureDensity, clickFrame, sampleCursor } from './site-motion.mjs';

const ease = t => t * t * t * (t * (t * 6 - 15) + 10);

function scrollAt(stops, phase) {
  if (!stops?.length) return 0;
  let prev = stops[0];
  if (phase <= prev.at) return prev.y;
  for (let i = 1; i < stops.length; i++) {
    const next = stops[i];
    if (phase <= next.at) return prev.y + (next.y - prev.y) * ease((phase - prev.at) / (next.at - prev.at));
    prev = next;
  }
  return prev.y;
}

export function installFrameClock() {
  // Apps can cache requestAnimationFrame at startup. Keep their callbacks in
  // the same queue as we switch from native painting to frame-by-frame capture.
  const native = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const queue = new Map();
  let id = 0, scheduled = 0, frozen = false;
  let frameTime, last;
  function deliver(callback, key) {
    if (key > last) return;
    queue.delete(key);
    try { callback(frameTime); } catch (err) { console.error(err); }
  }
  function paint(time) {
    scheduled = 0;
    frameTime = time;
    last = id;
    queue.forEach(deliver);
  }
  window.requestAnimationFrame = callback => {
    queue.set(++id, callback);
    if (!frozen && !scheduled) scheduled = native(paint);
    return id;
  };
  window.cancelAnimationFrame = key => queue.delete(key);
  window.__mockreelFreeze = () => {
    frozen = true;
    cancel(scheduled);
    const origin = performance.now();
    return ms => paint(origin + ms);
  };
}

export function startTimeline() {
  const paint = window.__mockreelFreeze();
  const starts = new WeakMap();
  const scroll = { top: 0, behavior: 'instant' };
  window.__mockreelFrame = ([ms, y]) => {
    if (scroll.top !== y) {
      scroll.top = y;
      window.scrollTo(scroll);
    }
    paint(ms);
    // CSS compositor animations follow a separate clock from JS. New hover
    // transitions start on the frame they first appear. Preserve authored pauses.
    for (const a of document.getAnimations?.() || []) {
      if (!starts.has(a)) {
        if (a.playState === 'paused' || typeof a.currentTime !== 'number') continue;
        starts.set(a, ms === 0 ? -600 : ms);
        a.pause();
      }
      a.currentTime = (ms - starts.get(a)) * a.playbackRate;
    }
  };
}

export const paintFrame = args => window.__mockreelFrame(args);
export const tickFrame = (tick, frame, fps) => tick(Math.round(frame * 1000 / fps) - Math.round((frame - 1) * 1000 / fps));

export async function captureSite(browser, input, config, capture, root, folder, fps, width, height, progress) {
  const directory = join(root, folder);
  await mkdir(directory);
  const { viewport, stops } = capture;
  const mobile = config.device === 'phone';
  const density = captureDensity(viewport, width, height, mobile ? 2 : 1.5);
  return withSitePage(browser, input, viewport, mobile, async (page, tick) => {
    const session = await page.context().newCDPSession(page);
    await page.evaluate(startTimeline);
    const count = captureCount(config.duration, fps);
    let cursor = capture.cursor && { ...capture.cursor };
    const click = cursor ? clickFrame(cursor.at, config.duration, fps) : -1;
    const focus = capture.target && config.focus.at(-1);
    const focusFrame = focus ? Math.ceil(focus.at * fps) : -1;
    const locate = (selector, action) => page.evaluate(visibleTarget, { selector, action });
    const report = (kind, time, hit, planned) => {
      const result = hit ? JSON.stringify({ ...hit, pixel: [hit.x * viewport.width * hit.dpr, hit.y * viewport.height * hit.dpr] }) : 'target hidden';
      console.log(`  Target ${kind} at ${time.toFixed(3)}s, planned (${planned.x}, ${planned.y}), actual ${result}`);
    };
    const state = [0, 0];
    const point = {};
    const screenshot = { format: 'jpeg', quality: 92, captureBeyondViewport: false };
    for (let i = 0; i < count; i++) {
      if (i) await tickFrame(tick, i, fps);
      const t = i / fps, phase = t / config.duration;
      state[0] = t * 1000;
      state[1] = scrollAt(stops, phase);
      await page.evaluate(paintFrame, state);
      if (cursor?.selector && (i === 0 || i === click)) {
        const hit = await locate(cursor.selector, true);
        if (i === click) report('CTA', t, hit, capture.cursor);
        if (hit) Object.assign(cursor, { x: hit.x, y: hit.y });
        else cursor = undefined;
      }
      if (focus && i === focusFrame) {
        const hit = await locate(capture.target, false);
        report('heading', t, hit, focus);
        if (hit) Object.assign(focus, { x: hit.x, y: hit.y });
        else config.focus = config.focus.filter(point => point !== focus);
      }
      if (cursor) {
        sampleCursor(cursor, t, config.duration, click / fps, point);
        // The render draws the click ring. Only move the real pointer for hover effects.
        if (point.alpha > 0) await page.mouse.move(point.x * viewport.width, point.y * viewport.height);
        else if (point.age > 0 && point.age < 1) await page.mouse.move(-1, -1);
      }
      const { data } = await session.send('Page.captureScreenshot', screenshot);
      await writeFile(join(directory, String(i + 1).padStart(5, '0') + '.jpg'), Buffer.from(data, 'base64'));
      progress(i + 1, count);
    }
    if (cursor) {
      const closeup = clickFocus(cursor, config.duration, viewport, config.device, fps);
      if (closeup) config.focus = [...config.focus, closeup].sort((a, b) => a.at - b.at);
      config.siteCursor = { ...cursor, ...viewport, click: click / fps };
    }
    return { kind: 'frames', base: '/__media/' + folder, count, fps, ext: 'jpg' };
  }, installFrameClock, density);
}
