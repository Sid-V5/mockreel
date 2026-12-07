import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chosen, launch, legacyReelHash, ref, studioUrl, tab } from './check-ui-share.mjs';

const folder = 'out/ui-check';
const sizes = [[1440, 900], [1280, 800], [390, 844]];
const states = ['default', 'look', 'camera', 'reel', 'export-progress', 'shortcuts'];

function clickTrack() {
  const rate = 22050;
  const samples = rate * 20;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const phase = (i / rate) % .5;
    const accent = Math.floor(i / rate / .5) % 4 === 0 ? 1 : .7;
    wav.writeInt16LE(Math.round(17000 * accent * Math.sin(phase * Math.PI * 214) * Math.exp(-phase * 65)), 44 + i * 2);
  }
  return { name: 'Launch click track.wav', mimeType: 'audio/wav', buffer: wav };
}

async function ready(page, hash = '') {
  // A fresh navigation applies the hash just as opening a copied share link does.
  await page.goto(studioUrl);
  if (hash) {
    await page.goto(`${studioUrl}#${hash}`);
    await page.reload();
  }
  await page.waitForSelector('.frame.ready');
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.scene-card canvas');
    return canvas?.getContext('2d').getImageData(10, 10, 1, 1).data[3] > 0;
  });
  assert.equal(await page.evaluate(() => document.querySelector('.viewer').getBoundingClientRect().right <= innerWidth), true);
}

async function capture(browser, width, height) {
  const page = await browser.newPage({
    viewport: { width, height }, reducedMotion: 'reduce', hasTouch: width < 900, acceptDownloads: true,
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const snap = state => page.screenshot({ path: join(folder, `${width}x${height}-${state}.png`) });
  try {
    await ready(page);
    await snap('default');
    await tab(page, 'Look').click();
    await snap('look');
    await tab(page, 'Camera').click();
    await snap('camera');

    const hash = new URLSearchParams(legacyReelHash());
    hash.set('ar', '16:9');
    hash.set('res', '1080');
    hash.set('fps', '60');
    await ready(page, hash);
    await ref(page, 'songFile').setInputFiles(clickTrack());
    await page.waitForSelector('.beat-mark');
    assert.equal(await page.locator('.focus-marker').count(), 3);
    const marker = page.locator('.focus-marker').first();
    const before = await marker.getAttribute('aria-label');
    await marker.focus();
    await page.keyboard.press('Shift+ArrowRight');
    assert.notEqual(await marker.getAttribute('aria-label'), before);
    if (width < 900) await tab(page, 'Scenes').click();
    await snap('reel');

    await ready(page);
    await ref(page, 'export').click();
    await ref(page, 'startExport').click();
    await page.waitForFunction(() => {
      const bar = document.querySelector('[data-ref=progress]');
      return bar.value > .36 && bar.value < .96;
    });
    await snap('export-progress');
    await ref(page, 'cancelExport').click();
    await page.waitForFunction(() => document.querySelector('[data-ref=formatHint]').textContent === 'Export cancelled.');
    await ref(page, 'closeExport').click();
    await ref(page, 'help').click();
    await snap('shortcuts');
    assert.deepEqual(errors, []);
    console.log(`Captured six ${width}×${height} states.`);
  } finally {
    await page.close();
  }
}

async function checkEditing(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  try {
    await ready(page);
    await ref(page, 'add').click();
    await ref(page, 'duplicate').click();
    assert.equal(await page.locator('.scene-card').count(), 3);
    await page.keyboard.press('Alt+ArrowLeft');
    assert.equal(await chosen(page, 'scenes').getAttribute('data-value'), '1');
    await page.locator('.scene-card').nth(1).dragTo(page.locator('.scene-card').nth(0));
    assert.equal(await chosen(page, 'scenes').getAttribute('data-value'), '0');
    await page.locator('.scene-transition').first().click();
    await ref(page, 'transition').locator('[data-value=dip]').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.scene-transition').last().textContent(), 'Dip');
    await ref(page, 'remove').click();
    await ref(page, 'remove').click();
    assert.equal(await page.locator('.scene-card').count(), 1);

    await page.keyboard.press('f');
    await ref(page, 'placement').getByRole('button', { name: 'Place zoom' }).click();
    const marker = page.locator('.focus-marker');
    const at = await marker.getAttribute('aria-label');
    const box = await marker.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 11);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 100, box.y + 11, { steps: 6 });
    await page.mouse.up();
    assert.notEqual(await marker.getAttribute('aria-label'), at);
    await page.locator('[data-remove]').click();
    assert.equal(await marker.count(), 0);

    await tab(page, 'Content').click();
    await ref(page, 'file').setInputFiles({
      name: 'test-screen.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2kAAAAASUVORK5CYII=', 'base64'),
    });
    await ref(page, 'demo').waitFor();
    assert.equal(await ref(page, 'mediaName').textContent(), 'test-screen.png');
    await ref(page, 'demo').click();
    assert.equal(await ref(page, 'mediaName').textContent(), 'Sample calendar app');
    await ref(page, 'site').click();
    await ref(page, 'siteUrl').fill('https://calendar.example/features?from=launch');
    assert.equal(await ref(page, 'siteCommand').textContent(), "mockreel site 'https://calendar.example/features?from=launch'");
    await page.keyboard.press('Escape');

    await ref(page, 'format').click();
    await ref(page, 'aspect').locator('[data-value="9:16"]').click();
    assert.equal(await ref(page, 'sizeSummary').textContent(), '1080 × 1920');
    await page.keyboard.press('Escape');
    await tab(page, 'Look').click();
    await ref(page, 'device').locator('[data-value=window]').click();
    await ref(page, 'windowBar').check();
    await tab(page, 'Camera').click();
    assert.equal(await ref(page, 'recommended').locator('.shot').first().getAttribute('data-value'), 'glide');
    await ref(page, 'moreShots').click();
    assert.equal(await ref(page, 'otherShots').locator('.shot').count(), 5);

    await ready(page, 'len=2&blur=0&res=720');
    await page.keyboard.press('Control+e');
    const video = page.waitForEvent('download');
    await ref(page, 'startExport').click();
    const download = await video;
    assert.equal(download.suggestedFilename(), 'mockreel-keynote-1280x720.mp4');
    assert.match(await ref(page, 'exportResultText').textContent(), /Saved mockreel-keynote-1280x720.mp4/);
    await ref(page, 'finishExport').click();
    await ref(page, 'export').click();
    await ref(page, 'videoFormat').selectOption('webm');
    const webm = page.waitForEvent('download');
    await ref(page, 'startExport').click();
    assert.match((await webm).suggestedFilename(), /\.webm$/);
    await ref(page, 'finishExport').click();
    const still = page.waitForEvent('download');
    await ref(page, 'png').click();
    assert.match((await still).suggestedFilename(), /\.png$/);
    console.log('Verified scene edits, marker drag and keyboard timing, file selection and demo reset, website command, output ratios, shot groups, and MP4, WebM and PNG downloads.');
  } finally {
    await page.close();
  }
}

async function tile(browser) {
  const tiles = [];
  for (const state of states) {
    for (const [width, height] of sizes) {
      const file = `${width}x${height}-${state}.png`;
      const data = (await readFile(join(folder, file))).toString('base64');
      tiles.push(`<figure><figcaption>${state.replaceAll('-', ' ')} · ${width} × ${height}</figcaption><img src="data:image/png;base64,${data}"></figure>`);
    }
  }
  const sheet = await browser.newPage({ viewport: { width: 1290, height: 900 } });
  try {
    await sheet.setContent(`<meta charset="utf-8"><style>
      body{margin:0;padding:16px;background:#191e29;color:#f1f4fb;font:15px system-ui}
      main{display:grid;grid-template-columns:510px 510px 222px;gap:16px}
      figure{margin:0}figcaption{margin:0 0 6px;text-transform:capitalize}
      img{display:block;max-width:100%;height:326px;object-fit:contain;object-position:top left}
    </style><main>${tiles.join('')}</main>`);
    await sheet.screenshot({ path: join(folder, 'sheet.png'), fullPage: true });
  } finally {
    await sheet.close();
  }
}

await mkdir(folder, { recursive: true });
const browser = await launch();
try {
  for (const [width, height] of sizes) await capture(browser, width, height);
  await tile(browser);
  await checkEditing(browser);
} finally {
  await browser.close();
}
