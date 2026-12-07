import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

export const studioUrl = process.argv[2] ?? 'http://127.0.0.1:4173/';

export function legacyReelHash() {
  // The original flat settings and repeated scene deltas predate the editor tabs.
  const params = new URLSearchParams({
    device: 'window', shot: 'tilt', finish: 'midnight', bg: '#354f71',
    title: 'A better workweek', sub: 'Plan together in one place',
    'window-bar': '1', len: '5', layout: 'beside', zoom: '1.12', ar: '4:5',
    res: '1440', fps: '120', blur: '0', tr: 'd', sync: 'beat', 'music-start': '0.5',
  });
  params.append('focus', '1.25,0.32,0.48,2.6,1.2');
  params.append('s', new URLSearchParams({
    '-': 'window-bar', device: 'laptop', shot: 'hero', title: 'A clearer calendar',
    bg: 'iris', len: '4', focus: '2,0.68,0.43,2,1',
  }).toString());
  params.append('s', new URLSearchParams({
    device: 'browser', shot: 'glide', url: 'calendar.example',
    title: 'Ready for launch', bg: 'mist', len: '6', focus: '3,0.45,0.62,2.4,1',
  }).toString());
  return params.toString();
}

export const ref = (page, name) => page.locator(`[data-ref="${name}"]`);
export const chosen = (page, name) => ref(page, name).locator('[aria-checked="true"]');
export const tab = (page, name) => page.getByRole('tab', { name, exact: true });
export const launch = () => chromium.launch({
  channel: process.env.MOCKREEL_BROWSER_CHANNEL ?? 'chrome',
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-unsafe-swiftshader'],
});

export async function checkLegacyShare(page, base = studioUrl) {
  const value = name => ref(page, name).inputValue();
  const selected = name => chosen(page, name).getAttribute('data-value');
  await page.goto(`${base}#${legacyReelHash()}`);
  await page.waitForSelector('.frame.ready');
  assert.equal(await ref(page, 'title').inputValue(), 'A better workweek');
  assert.equal(await value('subtitle'), 'Plan together in one place');
  assert.equal(await selected('layout'), 'beside');
  assert.equal(await selected('device'), 'window');
  assert.equal(await selected('finish'), 'midnight');
  assert.equal(await selected('bg'), '#354f71');
  assert.equal(await ref(page, 'windowBar').isChecked(), true);
  assert.equal(await value('zoom'), '1.12');
  assert.equal(await selected('shots'), 'tilt');
  assert.equal(await value('len'), '5');
  assert.equal(await ref(page, 'focusList').locator('[data-field=scale]').inputValue(), '2.6');
  assert.equal(await ref(page, 'focusList').locator('[data-field=hold]').inputValue(), '1.2');
  assert.equal(await ref(page, 'markerTrack').locator('.focus-marker').count(), 3);
  assert.equal(await ref(page, 'total').textContent(), '0:15.00');
  assert.equal(await selected('transition'), 'dip');
  assert.equal(await selected('aspect'), '4:5');
  assert.equal(await value('res'), '1440');
  assert.equal(await value('fps'), '120');
  assert.equal(await value('quality'), 'sharp');
  assert.equal(await ref(page, 'sizeSummary').textContent(), '1440 × 1800');

  await page.getByRole('button', { name: 'Go to scene 2' }).click();
  assert.equal(await value('title'), 'A clearer calendar');
  assert.equal(await selected('device'), 'laptop');
  assert.equal(await selected('shots'), 'hero');
  assert.equal(await selected('bg'), 'iris');
  assert.equal(await ref(page, 'windowBar').isChecked(), false);
  await page.getByRole('button', { name: 'Go to scene 3' }).click();
  assert.equal(await selected('device'), 'browser');
  assert.equal(await value('url'), 'calendar.example');
  assert.equal(await selected('shots'), 'glide');
  assert.equal(await selected('bg'), 'mist');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const browser = await launch();
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    await checkLegacyShare(page);
    console.log('Legacy share link restored ratio, size, FPS, quality, look, titles, three scenes, transitions and focus zooms.');
  } finally {
    await browser.close();
  }
}
