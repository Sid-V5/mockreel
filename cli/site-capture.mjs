import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withSitePage } from './site-page.mjs';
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
  const { viewport, stops, cursor } = capture;
  const mobile = config.device === 'phone';
  const density = captureDensity(viewport, width, height, mobile ? 2 : 1.5);
  return withSitePage(browser, input, viewport, mobile, async (page, tick) => {
    const session = await page.context().newCDPSession(page);
    await page.evaluate(startTimeline);
    const count = captureCount(config.duration, fps);
    const click = cursor ? clickFrame(cursor.at, config.duration, fps) : -1;
    const state = [0, 0];
    const point = {};
    const screenshot = { format: 'jpeg', quality: 92, captureBeyondViewport: false };
    for (let i = 0; i < count; i++) {
      if (i) await tickFrame(tick, i, fps);
      const t = i / fps, phase = t / config.duration;
      state[0] = t * 1000;
      state[1] = scrollAt(stops, phase);
      if (cursor) {
        sampleCursor(cursor, t, config.duration, click / fps, point);
        const x = (i === click ? cursor.x : point.x) * viewport.width;
        const y = (i === click ? cursor.y : point.y) * viewport.height;
        if (i <= click || cursor.to) await page.mouse.move(x, y);
        if (i === click) await page.mouse.click(x, y);
      }
      await page.evaluate(paintFrame, state);
      const { data } = await session.send('Page.captureScreenshot', screenshot);
      await writeFile(join(directory, String(i + 1).padStart(5, '0') + '.jpg'), Buffer.from(data, 'base64'));
      progress(i + 1, count);
    }
    return { kind: 'frames', base: '/__media/' + folder, count, fps, ext: 'jpg' };
  }, installFrameClock, density);
}
