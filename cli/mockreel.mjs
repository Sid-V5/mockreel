#!/usr/bin/env node
// Mockreel CLI: render a 3D launch video from a recording, an image or a live URL.
//   npx mockreel demo
//   npx mockreel recording.mp4 --preset duo --bg cobalt --title "Northwind 2.0" -o launch.mp4
//
// Fast path: the built studio runs in headless Chrome or Edge, decodes the
// input with WebCodecs, renders every frame on the GPU and encodes in the page
// (hardware H.264 or VP9 when available). ffmpeg is only needed for GIF, MOV,
// or when the browser can't decode or encode a format.

import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, '../dist');
const PKG = JSON.parse(readFileSync(resolve(HERE, '../package.json'), 'utf8'));
const REPO = String(PKG.repository?.url ?? PKG.homepage ?? 'https://github.com/sid-v5/mockreel')
  .replace(/^git\+/, '')
  .replace(/\.git$/, '');

const PRESETS = {
  keynote: { duration: 6, blurb: 'The lid opens, the screen powers on and the camera rises to meet it.' },
  reveal: { duration: 6, blurb: 'Lights come up on the device as the camera rises, then a glint crosses the screen.' },
  hero: { duration: 6, blurb: 'A three-quarter arc around the device with a shallow focus.' },
  turntable: { duration: 6, blurb: 'One full turn on the spot, easing in and out.' },
  flip: { duration: 5, blurb: 'Winds up, flips around to face you, then settles as the camera pushes in.' },
  dive: { duration: 5, blurb: 'Flies into the screen until it fills the frame.' },
  float: { duration: 6, blurb: 'A weightless tilt with a slow drift, made for landing pages.' },
  duo: { duration: 6, blurb: 'Your main device with a phone gliding in beside it.' },
};
const DEVICES = ['laptop', 'phone', 'tablet', 'browser'];
const BACKDROPS = ['graphite', 'black', 'white', 'fog', 'sand', 'butter', 'sage', 'cobalt', 'red', 'transparent'];
const FINISHES = ['silver', 'graphite', 'midnight', 'sand'];
const LAYOUTS = ['auto', 'above', 'beside'];
const isHex = (v) => /^#?[0-9a-f]{6}$/i.test(v);
const ASPECTS = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5] };
const QUALITIES = { '720p': 720, '1080p': 1080, '1440p': 1440, '4k': 2160 };
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.bmp'];
const OUT_EXT = ['.mp4', '.webm', '.mov', '.avif', '.gif', '.png'];

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const c = { dim: paint('2'), bold: paint('1'), ok: paint('32'), err: paint('31') };
const list = (xs) => xs.join(', ');

const HELP = `
${c.bold('mockreel')}: 3D launch videos from screen recordings

${c.bold('Usage')}
  mockreel <input> [options]   input: a video, an image, an http(s) URL, or "demo"
  mockreel presets             list the camera shots
  mockreel skill [dir]         install the agent skill in dir ${c.dim('(~/.claude/skills)')}

${c.bold('Options')}
  -p, --preset <id>      ${list(Object.keys(PRESETS))} ${c.dim('(keynote)')}
  -d, --device <kind>    ${list(DEVICES)} ${c.dim('(laptop)')}
  -b, --bg <id>          ${list(BACKDROPS)}, or a color like "#1d3b2a" ${c.dim('(graphite)')}
  -f, --finish <id>      ${list(FINISHES)} ${c.dim('(silver)')}
  -t, --title <text>     headline above the device
  -s, --subtitle <text>  smaller line under the title
      --layout <where>   title position: ${list(LAYOUTS)} ${c.dim('(auto: beside a phone in a landscape frame)')}
      --zoom <n>         camera framing, 0.8 (wider) to 1.25 (closer) ${c.dim('(1)')}
      --address <text>   address bar text for the browser device
  -a, --aspect <ratio>   ${list(Object.keys(ASPECTS))} ${c.dim('(16:9, phone 9:16)')}
  -q, --quality <q>      ${list(Object.keys(QUALITIES))} ${c.dim('(1080p)')}
      --size <WxH>       exact output size, overrides aspect and quality
      --fps <n>          frames per second, up to 120 ${c.dim('(60)')}
      --sharp            no motion blur or depth of field ${c.dim('(faster)')}
      --duration <sec>   clip length ${c.dim("(the shot's default)")}
  -o, --out <file>       .mp4, .webm (keeps transparency), .mov (ProRes 4444), .avif or .gif (animated, for READMEs), or .png
      --at <sec>         moment to save for .png output ${c.dim('(half a second before the end)')}
      --viewport <WxH>   browser size when capturing a URL ${c.dim('(1440x900, phone 390x844)')}
      --no-scroll        capture a URL without scrolling
      --browser <path>   Chrome, Edge or Chromium executable to use
      --ffmpeg           encode with ffmpeg instead of the browser's encoder
  -v, --version
  -h, --help

${c.bold('Examples')}
  mockreel demo
  mockreel https://yourapp.com --preset hero --bg white
  mockreel recording.mov -p duo -b cobalt -t "Introducing Northwind" -o launch.mp4
  mockreel screenshot.png -d phone -p flip -a 9:16 -o reel.mp4
  mockreel clip.mp4 -b transparent -o overlay.webm
`;

function fail(msg) {
  console.error(`\n  ${c.err('Error:')} ${msg}\n`);
  process.exit(1);
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      preset: { type: 'string', short: 'p', default: 'keynote' },
      device: { type: 'string', short: 'd', default: 'laptop' },
      bg: { type: 'string', short: 'b', default: 'graphite' },
      finish: { type: 'string', short: 'f', default: 'silver' },
      title: { type: 'string', short: 't', default: '' },
      subtitle: { type: 'string', short: 's', default: '' },
      address: { type: 'string' },
      aspect: { type: 'string', short: 'a' },
      layout: { type: 'string', default: 'auto' },
      zoom: { type: 'string', default: '1' },
      quality: { type: 'string', short: 'q', default: '1080p' },
      size: { type: 'string' },
      fps: { type: 'string', default: '60' },
      duration: { type: 'string' },
      out: { type: 'string', short: 'o' },
      at: { type: 'string' },
      viewport: { type: 'string' },
      'no-scroll': { type: 'boolean', default: false },
      browser: { type: 'string' },
      ffmpeg: { type: 'boolean', default: false },
      sharp: { type: 'boolean', default: false },
      version: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
} catch (e) {
  fail(`${e.message}\n  Run "mockreel --help" for the options.`);
}
const { values: o, positionals } = parsed;

if (o.version) {
  console.log(PKG.version);
  process.exit(0);
}
if (o.help || positionals.length === 0) {
  console.log(HELP);
  process.exit(positionals.length === 0 && !o.help ? 1 : 0);
}
if (positionals[0] === 'presets') {
  console.log('');
  for (const [id, p] of Object.entries(PRESETS)) console.log(`  ${c.bold(id.padEnd(11))} ${p.blurb} ${c.dim(`(${p.duration} s)`)}`);
  console.log('');
  process.exit(0);
}
if (positionals[0] === 'skill') {
  const dest = join(positionals[1] ? resolve(positionals[1]) : join(homedir(), '.claude', 'skills'), 'mockreel');
  cpSync(resolve(HERE, '../skills/mockreel'), dest, { recursive: true });
  console.log(`
  ${c.ok('Installed')} the Mockreel skill in ${dest}
  Ask your agent to make a launch video of your app.
`);
  process.exit(0);
}

// ---------------------------------------------------------------- validate

const input = positionals[0];
const isUrl = /^https?:\/\//i.test(input);
const isDemo = input === 'demo';
if (!(o.preset in PRESETS)) fail(`Unknown shot "${o.preset}". Try one of: ${list(Object.keys(PRESETS))}.`);
if (!DEVICES.includes(o.device)) fail(`Unknown device "${o.device}". Try one of: ${list(DEVICES)}.`);
if (isHex(o.bg)) o.bg = `#${o.bg.replace('#', '').toLowerCase()}`;
else if (!BACKDROPS.includes(o.bg)) fail(`Unknown backdrop "${o.bg}". Try one of: ${list(BACKDROPS)}, or a color like "#1d3b2a".`);
if (!LAYOUTS.includes(o.layout)) fail(`--layout must be one of: ${list(LAYOUTS)}.`);
const zoom = Number(o.zoom);
if (!(zoom >= 0.8 && zoom <= 1.25)) fail('--zoom must be between 0.8 and 1.25.');
o.aspect ??= o.device === 'phone' ? '9:16' : '16:9';
if (!FINISHES.includes(o.finish)) fail(`Unknown finish "${o.finish}". Try one of: ${list(FINISHES)}.`);
const fps = Number(o.fps);
if (!(fps >= 1 && fps <= 120)) fail('--fps must be between 1 and 120.');
const duration = o.duration ? Number(o.duration) : PRESETS[o.preset].duration;
if (!(duration > 0 && duration <= 60)) fail('--duration must be between 0 and 60 seconds.');

let width;
let height;
if (o.size) {
  const m = /^(\d+)x(\d+)$/i.exec(o.size);
  if (!m) fail('--size must look like 1920x1080.');
  [width, height] = [Number(m[1]), Number(m[2])];
} else {
  const ar = ASPECTS[o.aspect];
  if (!ar) fail(`--aspect must be one of: ${list(Object.keys(ASPECTS))}.`);
  const short = QUALITIES[o.quality.toLowerCase()];
  if (!short) fail(`--quality must be one of: ${list(Object.keys(QUALITIES))}.`);
  if (ar[0] >= ar[1]) [width, height] = [Math.round((short * ar[0]) / ar[1]), short];
  else [width, height] = [short, Math.round((short * ar[1]) / ar[0])];
}
width -= width % 2; // H.264 and yuv420p need even dimensions
height -= height % 2;
if (width < 16 || height < 16 || width > 8192 || height > 8192) fail('Output size must be between 16 and 8192 pixels on each side.');

const transparent = o.bg === 'transparent';
const out = resolve(o.out ?? `mockreel-${o.preset}.${transparent ? 'webm' : 'mp4'}`);
const outExt = extname(out).toLowerCase();
if (!OUT_EXT.includes(outExt)) fail(`--out must end in ${list(OUT_EXT)}.`);
if (transparent && (outExt === '.mp4' || outExt === '.gif' || outExt === '.avif')) {
  console.warn(c.dim(`\n  Note: ${outExt.slice(1).toUpperCase()} can't hold transparency, so the backdrop renders black. Use .webm, .mov or .png to keep it.`));
}
if (!existsSync(join(DIST, 'index.html'))) fail(`The built app is missing at ${DIST}. Run "npm run build" first.`);

// ---------------------------------------------------------------- ffmpeg (fallback only)

let ffmpegPath;
async function ffmpeg(reason) {
  if (ffmpegPath) return ffmpegPath;
  if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0) return (ffmpegPath = 'ffmpeg');
  try {
    const mod = await import('ffmpeg-static');
    if (mod.default && existsSync(mod.default)) return (ffmpegPath = mod.default);
  } catch {
    // optional dependency
  }
  fail(`${reason} needs ffmpeg. Install it (winget install ffmpeg, brew install ffmpeg, or https://ffmpeg.org/download.html) and try again.`);
}

function run(bin, args) {
  return new Promise((res, rej) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => (code === 0 ? res() : rej(new Error(err.split('\n').slice(-6).join('\n')))));
  });
}

// ---------------------------------------------------------------- browser

async function launchBrowser() {
  let chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    fail('playwright-core is missing. Reinstall with: npm i -g mockreel');
  }
  const args = ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-unsafe-swiftshader', '--use-angle=default', '--autoplay-policy=no-user-gesture-required'];
  const attempts = o.browser ? [{ executablePath: o.browser }] : [{ channel: 'chrome' }, { channel: 'msedge' }, { channel: 'chromium' }, {}];
  const errors = [];
  for (const a of attempts) {
    try {
      return await chromium.launch({ headless: true, args, ...a });
    } catch (e) {
      errors.push(e.message.split('\n')[0]);
    }
  }
  fail(`Couldn't start Chrome, Edge or Chromium.\n  Install Google Chrome or Microsoft Edge, or run: npx playwright install chromium\n  ${c.dim(errors.join('\n  '))}`);
}

// ---------------------------------------------------------------- static server

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
};

/** Serves the built app, the temp media folder at /__media/, and the input video at /__input. */
function serve(mediaDir, inputFile) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file;
    if (path === '/__input' && inputFile) file = inputFile;
    else {
      const [root, rel] = path.startsWith('/__media/') ? [mediaDir, path.slice('/__media/'.length)] : [DIST, path === '/' ? 'index.html' : path.slice(1)];
      file = normalize(join(root, rel));
      if (!file.startsWith(normalize(root + sep))) file = null;
    }
    if (!file || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': statSync(file).size,
      'cache-control': 'no-store',
    });
    createReadStream(file).pipe(res);
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res(server)));
}

// ---------------------------------------------------------------- progress

const isTTY = process.stdout.isTTY;
let barShown = false;
function bar(label, p, extra = '') {
  if (!isTTY) return;
  const w = 24;
  const n = Math.round(Math.min(1, p) * w);
  barShown = true;
  process.stdout.write(`\r  ${label.padEnd(10)} ${'━'.repeat(n)}${c.dim('━'.repeat(w - n))} ${String(Math.round(p * 100)).padStart(3)}%  ${c.dim(extra)}\x1b[K`);
}
function step(label, extra = '') {
  process.stdout.write(`${barShown && isTTY ? '\r\x1b[K' : ''}  ${c.ok('✔')} ${label.padEnd(10)} ${c.dim(extra)}\n`);
  barShown = false;
}

// ---------------------------------------------------------------- main

const started = Date.now();
const tmp = mkdtempSync(join(tmpdir(), 'mockreel-'));
const framesDir = join(tmp, 'frames');
let browser;
let server;

process.on('SIGINT', () => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    // already gone
  }
  process.exit(130);
});

async function decodeWithFfmpeg(file) {
  const bin = await ffmpeg('Decoding this video');
  mkdirSync(framesDir, { recursive: true });
  bar('Decoding', 0.05, basename(file));
  await run(bin, ['-v', 'error', '-i', file, '-t', String(duration + 0.5), '-vf', `fps=30,scale='min(2560,iw)':-2:flags=lanczos`, '-q:v', '2', join(framesDir, '%05d.jpg')]);
  const count = readdirSync(framesDir).filter((f) => f.endsWith('.jpg')).length;
  if (!count) fail('Could not decode any frames from the input video.');
  step('Decoded', `${count} frames from ${basename(file)} with ffmpeg`);
  return { kind: 'frames', count, fps: 30 };
}

try {
  console.log(`\n  ${c.bold('mockreel')}  ${o.preset} shot, ${o.device}, ${width}×${height} at ${fps} fps, ${duration} s\n`);
  browser = await launchBrowser();

  // 1. The screen media.
  let media = { kind: 'demo' };
  let inputFile = null;
  if (isDemo) {
    step('Loaded', 'built-in demo app');
  } else if (isUrl) {
    mkdirSync(framesDir);
    const portrait = o.device === 'phone';
    const [vw, vh] = (o.viewport ?? (portrait ? '390x844' : '1440x900')).split('x').map(Number);
    if (!(vw > 0 && vh > 0)) fail('--viewport must look like 1440x900.');
    const ctx = await browser.newContext({
      viewport: { width: vw, height: vh },
      deviceScaleFactor: portrait ? 3 : vw <= 1440 ? 1.5 : 1,
      isMobile: portrait,
      hasTouch: portrait,
      colorScheme: 'dark',
    });
    const page = await ctx.newPage();
    bar('Capturing', 0, input);
    await page.goto(input, { waitUntil: 'networkidle', timeout: 45_000 }).catch(() => page.waitForLoadState('load'));
    await page.waitForTimeout(800);
    // Hide scrollbars so the capture looks native.
    await page.addStyleTag({ content: '::-webkit-scrollbar{display:none} html{scrollbar-width:none}' }).catch(() => {});
    const maxScroll = o['no-scroll'] ? 0 : await page.evaluate(() => Math.max(0, document.documentElement.scrollHeight - innerHeight));
    const MEDIA_FPS = 30;
    const count = Math.ceil(duration * MEDIA_FPS);
    const scrollTo = Math.min(maxScroll, vh * 2.2);
    for (let i = 0; i < count; i++) {
      const t = i / MEDIA_FPS;
      // Hold the hero for 1.4 s, then glide down and ease out before the end.
      const k = Math.min(1, Math.max(0, (t - 1.4) / Math.max(0.5, duration - 2.2)));
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), Math.round(e * scrollTo));
      await page.screenshot({ path: join(framesDir, `${String(i + 1).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 90 });
      bar('Capturing', (i + 1) / count, `${i + 1} of ${count} frames`);
    }
    await ctx.close();
    step('Captured', `${count} frames of ${new URL(input).host}`);
    media = { kind: 'frames', count, fps: MEDIA_FPS };
  } else {
    const file = resolve(input);
    if (!existsSync(file)) fail(`Input not found: ${input}`);
    const ext = extname(file).toLowerCase();
    if (IMAGE_EXT.includes(ext)) {
      const name = `screen${ext}`;
      copyFileSync(file, join(tmp, name));
      media = { kind: 'image', name };
      step('Loaded', basename(file));
    } else {
      inputFile = file;
      media = { kind: 'video' };
    }
  }

  // 2. Boot the renderer.
  server = await serve(tmp, inputFile);
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 320, height: 240 } });
  page.on('pageerror', (e) => console.error(c.err('\n  Page error: ') + e.message));
  await page.exposeFunction('__mockreelProgress', (done, total) => bar('Rendering', done / total, `${done} of ${total} frames`));
  await page.goto(`${base}/index.html?headless`);
  await page.waitForFunction(() => window.mockreel?.ready === true, null, { timeout: 30_000 });
  const address = o.address ?? (isUrl ? new URL(input).host : 'yourapp.com');
  await page.evaluate((cfg) => window.mockreel.setup(cfg), {
    preset: o.preset,
    device: o.device,
    finish: o.finish,
    background: o.bg,
    title: o.title,
    subtitle: o.subtitle,
    layout: o.layout,
    zoom,
    url: address,
    duration,
    width,
    height,
    fps,
    // Sub-frames per frame: motion blur and depth of field. A still gets more, for smooth bokeh.
    samples: o.sharp ? 1 : outExt === '.png' ? 24 : 8,
  });

  if (media.kind === 'video') {
    bar('Loading', 0.1, basename(inputFile));
    const info = await page.evaluate(() => window.mockreel.loadVideo('/__input')).catch(() => null);
    if (info) {
      step('Loaded', `${basename(inputFile)}, ${info.width}×${info.height}, decoded in the browser`);
    } else {
      media = await decodeWithFfmpeg(inputFile);
    }
  }
  if (media.kind === 'frames') await page.evaluate(([n, f]) => window.mockreel.loadFrames('/__media/frames', n, f, 'jpg'), [media.count, media.fps]);
  else if (media.kind === 'image') await page.evaluate((u) => window.mockreel.loadImage(u), `/__media/${media.name}`);

  // 3. Render.
  const total = Math.max(1, Math.round(duration * fps));
  if (outExt === '.png') {
    const at = o.at ? Number(o.at) : Math.max(0, duration - 0.5);
    const b64 = await page.evaluate(([t]) => window.mockreel.frame(t, 'png'), [at]);
    writeFileSync(out, Buffer.from(b64, 'base64'));
    step('Rendered', `the frame at ${at} s`);
  } else {
    const format = outExt === '.webm' ? 'webm' : outExt === '.mp4' ? 'mp4' : null;
    const alpha = transparent && format === 'webm';
    const inPage = format && !o.ffmpeg && (await page.evaluate(([f, r, a]) => window.mockreel.canEncode(f, r, a), [format, fps, alpha]).catch(() => false));
    if (inPage) {
      bar('Rendering', 0, `0 of ${total} frames`);
      const res = await page.evaluate((opts) => window.mockreel.encode(opts), { format, fps, duration, alpha });
      const parts = [];
      for (let i = 0; i < res.chunks; i++) parts.push(Buffer.from(await page.evaluate((n) => window.mockreel.readChunk(n), i), 'base64'));
      writeFileSync(out, Buffer.concat(parts));
      step('Rendered', `${total} frames, encoded in the browser at ${(total / (res.ms / 1000)).toFixed(0)} fps`);
    } else {
      const bin = await ffmpeg(['.gif', '.mov', '.avif'].includes(outExt) ? `Writing ${outExt.slice(1).toUpperCase()}` : 'Encoding this format');
      const keepAlpha = transparent && (outExt === '.webm' || outExt === '.mov');
      // ProRes is a master format and AVIF keeps smooth gradients: both get lossless PNG frames.
      // GIF quantizes to 256 colors anyway, so JPEG is fine there.
      const frameFormat = keepAlpha || outExt === '.mov' || outExt === '.avif' ? 'png' : 'jpeg';
      const enc = {
        '.mp4': ['-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'],
        '.webm': ['-c:v', 'libvpx-vp9', '-pix_fmt', keepAlpha ? 'yuva420p' : 'yuv420p', '-b:v', '0', '-crf', '22', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '3'],
        '.mov': ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', keepAlpha ? 'yuva444p10le' : 'yuv444p10le'],
        // Animated AVIF: AV1 in 10 bits. A tenth the size of WebP and no blocks on dark gradients.
        '.avif': ['-vf', `fps=${Math.min(fps, 30)},scale='min(${width},1600)':-2:flags=lanczos,format=yuv420p10le`, '-c:v', 'libaom-av1', '-crf', '28', '-cpu-used', '6', '-row-mt', '1', '-loop', '0'],
        '.gif': ['-vf', `fps=${Math.min(fps, 30)},scale=${Math.min(width, 960)}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a`, '-loop', '0'],
      }[outExt];
      const ff = spawn(bin, ['-y', '-v', 'error', '-f', 'image2pipe', '-c:v', frameFormat === 'png' ? 'png' : 'mjpeg', '-framerate', String(fps), '-i', '-', ...enc, out], {
        stdio: ['pipe', 'ignore', 'pipe'],
      });
      let ffErr = '';
      ff.stderr.on('data', (d) => (ffErr += d));
      const ffDone = new Promise((res, rej) => ff.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg failed:\n${ffErr}`)))));
      const t0 = Date.now();
      for (let i = 0; i < total; i++) {
        const b64 = await page.evaluate(([t, f]) => window.mockreel.frame(t, f), [i / fps, frameFormat]);
        if (!ff.stdin.write(Buffer.from(b64, 'base64'))) await new Promise((r) => ff.stdin.once('drain', r));
        bar('Rendering', (i + 1) / total, `${i + 1} of ${total} frames, ${((i + 1) / ((Date.now() - t0) / 1000)).toFixed(1)} fps`);
      }
      ff.stdin.end();
      await ffDone;
      step('Rendered', `${total} frames, encoded with ffmpeg`);
    }
  }

  const mb = (statSync(out).size / 1e6).toFixed(1);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n  ${c.bold(out)}\n  ${c.dim(`${mb} MB, done in ${secs} s`)}`);
  console.log(c.dim(`\n  If Mockreel saved you time, a star helps other people find it: ${REPO}\n`));
} catch (e) {
  console.error(`\n  ${c.err('Error:')} ${e.message}\n`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server?.close();
  rmSync(tmp, { recursive: true, force: true });
}
