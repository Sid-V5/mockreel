// Measures the studio the way a person uses it: loads the production build in headless
// Chrome, clicks through devices, shots, backdrops and aspect ratios, and reports frame
// pacing and long tasks for each step.
//
// Usage: npm run build && npm run preview   (in one terminal)
//        npm run bench -- [url] [pixel density]   (in another; defaults to http://localhost:4173/ and 1.25)
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://localhost:4173/';
const dpr = Number(process.argv[3] ?? 1.25);

let browser;
for (const channel of ['chrome', 'msedge', 'chromium']) {
  try {
    browser = await chromium.launch({ channel, headless: true, args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization'] });
    break;
  } catch {
    // try the next browser
  }
}
if (!browser) throw new Error('Install Google Chrome or Microsoft Edge, or run: npx playwright install chromium');

const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr });
await ctx.addInitScript(() => {
  window.__phase = 'load';
  window.__long = [];
  window.__frames = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__long.push([Math.round(e.startTime), Math.round(e.duration), window.__phase]);
  }).observe({ type: 'longtask', buffered: true });
  let last = 0;
  const tick = (now) => {
    if (last) window.__frames.push([now - last, window.__phase]);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto(url);
await page.waitForSelector('.frame.ready', { timeout: 30000 });
const ready = await page.evaluate(() => Math.round(performance.now()));
const gpu = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const ext = gl?.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
});
const phase = (name) => page.evaluate((n) => (window.__phase = n), name);

await phase('fade in');
await page.waitForTimeout(600);
await phase('play');
await page.waitForTimeout(5000);
const steps = [
  ['phone', '[data-ref=device] [data-value=phone]'],
  ['browser', '[data-ref=device] [data-value=browser]'],
  ['tablet', '[data-ref=device] [data-value=tablet]'],
  ['window', '[data-ref=device] [data-value=window]'],
  ['backdrop iris', '[data-ref=bg] [data-value=iris]'],
  ['backdrop graphite', '[data-ref=bg] [data-value=graphite]'],
  ['laptop', '[data-ref=device] [data-value=laptop]'],
  ['shot duo', '[data-ref=shots] [data-value=duo]'],
  ['shot turntable', '[data-ref=shots] [data-value=turntable]'],
  ['backdrop white', '[data-ref=bg] [data-value=white]'],
  ['finish midnight', '[data-ref=finish] [data-value=midnight]'],
  ['aspect 9:16', '[data-ref=aspect] [data-value="9:16"]'],
  ['aspect 16:9', '[data-ref=aspect] [data-value="16:9"]'],
];
let openTab;
for (const [name, selector] of steps) {
  const control = page.locator(selector);
  if (!(await control.isVisible())) {
    if (name.startsWith('aspect')) {
      await page.locator('[data-ref=format]').click();
    } else {
      const tab = name.startsWith('shot') ? 'Camera' : 'Look';
      if (tab !== openTab) {
        await page.getByRole('tab', { name: tab }).click();
        openTab = tab;
      }
    }
  }
  await phase(name);
  await page.click(selector);
  await page.waitForTimeout(1200);
}
if (await page.locator('#studio-format:popover-open').count()) await page.keyboard.press('Escape');
await phase('play again');
await page.waitForTimeout(4000);

const { frames, long } = await page.evaluate(() => ({ frames: window.__frames, long: window.__long }));
const stats = (ms) => {
  const s = [...ms].sort((a, b) => a - b);
  const avg = s.reduce((a, b) => a + b, 0) / s.length;
  return [s.length, (1000 / avg).toFixed(0), s[s.length >> 1].toFixed(1), s[Math.floor(s.length * 0.95)].toFixed(1), s[s.length - 1].toFixed(1)];
};
const pad = (row) => row.map((v, i) => String(v)[i ? 'padStart' : 'padEnd'](i ? 7 : 16)).join('');

console.log(`GPU: ${gpu}`);
console.log(`Pixel density: ${dpr}x. Stage visible ${ready} ms after navigation.\n`);
console.log(pad(['step', 'frames', 'fps', 'p50 ms', 'p95 ms', 'max ms']));
for (const p of [...new Set(frames.map((f) => f[1]))]) {
  const ms = frames.filter((f) => f[1] === p).map((f) => f[0]);
  if (ms.length) console.log(pad([p, ...stats(ms)]));
}
console.log(`\nLong tasks (over 50 ms): ${long.length ? '' : 'none'}`);
for (const [start, ms, p] of long) console.log(`  ${ms} ms at ${start} ms (${p})`);
if (errors.length) console.log('\nErrors:', errors);
await browser.close();
