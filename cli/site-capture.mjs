import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withSitePage } from './site-page.mjs';
import { CAPTURE_FPS as FPS, clickFrame } from './site.mjs';

const ease = t => t * t * t * (t * (t * 6 - 15) + 10);
const clamp = t => Math.min(1, Math.max(0, t));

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

function installFrameClock() {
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

function startTimeline(cursor) {
  const paint = window.__mockreelFreeze();
  const starts = new WeakMap();
  const scroll = { top: 0, behavior: 'instant' };
  let arrow, ring;
  if (cursor) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = '<style>svg,b{position:absolute;left:0;top:0;transform-origin:0 0}svg{filter:drop-shadow(0 1px 2px #0008)}b{border:2px solid white;box-shadow:0 0 0 1px #0005;border-radius:50%;width:32px;height:32px;opacity:0;transform-origin:center;}</style><b></b><svg width="22" height="29" viewBox="0 0 22 29"><path d="M2 2L19 17L11 17L15 25L11 27L7 18L2 23Z" fill="#202126" stroke="white" stroke-width="1.7" stroke-linejoin="round"/></svg>';
    ring = shadow.querySelector('b'); arrow = shadow.querySelector('svg');
    document.documentElement.append(host);
  }
  window.__mockreelFrame = ([ms, y, x, cy, age]) => {
    if (Math.abs(scrollY - y) > .5) {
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
    if (arrow) {
      const press = age >= 0 && age < .22 ? 1 - .14 * Math.sin(Math.PI * age / .22) : 1;
      arrow.style.transform = 'translate(' + x + 'px,' + cy + 'px) scale(' + press + ')';
      arrow.style.opacity = age < .55 ? 1 : Math.max(0, 1 - (age - .55) / .4);
      ring.style.opacity = age < 0 ? 0 : Math.max(0, 1 - age / .46);
      ring.style.transform = 'translate(' + (x - 17) + 'px,' + (cy - 17) + 'px) scale(' + (.25 + Math.min(1, Math.max(0, age / .46))) + ')';
    }
  };
}

export async function captureSite(browser, input, config, capture, root, folder, progress) {
  const directory = join(root, folder);
  await mkdir(directory);
  const { viewport, stops, cursor } = capture;
  return withSitePage(browser, input, viewport, config.device === 'phone', async (page, tick) => {
    const session = await page.context().newCDPSession(page);
    await page.evaluate(startTimeline, !!cursor);
    const count = Math.max(1, Math.ceil(config.duration * FPS));
    const click = cursor ? clickFrame(cursor.at, config.duration) : -1;
    const paint = args => window.__mockreelFrame(args);
    const state = [0, 0, 0, 0, -1];
    const screenshot = { format: 'jpeg', quality: 92, captureBeyondViewport: false };
    for (let i = 0; i < count; i++) {
      if (i) await tick(Math.round(i * 1000 / FPS) - Math.round((i - 1) * 1000 / FPS));
      const t = i / FPS, phase = t / config.duration;
      state[0] = t * 1000;
      state[1] = Math.round(scrollAt(stops, phase));
      if (cursor) {
        const k = ease(clamp(i / Math.max(1, click * .72)));
        state[2] = (cursor.x + (.80 - cursor.x) * (1 - k)) * viewport.width;
        state[3] = (cursor.y + (.84 - cursor.y) * (1 - k) - .045 * Math.sin(k * Math.PI)) * viewport.height;
        if (i === click) { state[2] = cursor.x * viewport.width; state[3] = cursor.y * viewport.height; }
        if (i <= click) await page.mouse.move(state[2], state[3]);
        if (i === click) await page.mouse.click(state[2], state[3]);
        state[4] = (i - click) / FPS;
      }
      await page.evaluate(paint, state);
      const { data } = await session.send('Page.captureScreenshot', screenshot);
      await writeFile(join(directory, String(i + 1).padStart(5, '0') + '.jpg'), Buffer.from(data, 'base64'));
      progress(i + 1, count);
    }
    return { kind: 'frames', base: '/__media/' + folder, count, fps: FPS, ext: 'jpg' };
  }, installFrameClock);
}
