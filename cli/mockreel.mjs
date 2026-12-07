#!/usr/bin/env node
// Mockreel CLI: render a 3D launch video from a recording, an image or a live URL.
//   mockreel demo
//   mockreel recording.mp4 --preset duo --bg cobalt --title "Northwind 2.0" -o launch.mp4
//
// Fast path: the built studio runs in headless Chrome or Edge, decodes the
// input with WebCodecs, renders every frame on the GPU and encodes in the page
// (hardware H.264 or VP9 when available). ffmpeg is only needed for GIF, MOV,
// or when the browser can't decode or encode a format.

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { focusTuple, normalizeFocus } from './focus.mjs';
import { directSite, validateCapture } from './site.mjs';
import { captureSite, installFrameClock, paintFrame, startTimeline, tickFrame } from './site-capture.mjs';
import { captureCount, captureDensity, captureFps } from './site-motion.mjs';
import { freezeClock } from './site-page.mjs';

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
  glide: { duration: 6, blurb: 'Settles into a flat window with a slow drift.' },
  tilt: { duration: 6, blurb: 'A calm three-dimensional angle eases toward the front.' },
  focus: { duration: 6, blurb: 'A nearly flat view that leaves room for cursor-led close-ups.' },
  duo: { duration: 6, blurb: 'Your main device with a phone gliding in beside it.' },
};
const DEVICES = ['laptop', 'phone', 'tablet', 'browser', 'window'];
const BACKDROPS = ['graphite', 'black', 'white', 'fog', 'sand', 'butter', 'sage', 'cobalt', 'red', 'iris', 'peach', 'mist', 'transparent'];
const FINISHES = ['silver', 'graphite', 'midnight', 'sand'];
const LAYOUTS = ['auto', 'above', 'beside'];
const isHex = (v) => /^#?[0-9a-f]{6}$/i.test(v);
const ASPECTS = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5] };
const QUALITIES = { '720p': 720, '1080p': 1080, '1440p': 1440, '4k': 2160 };
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.bmp'];
const OUT_EXT = ['.mp4', '.webm', '.mov', '.avif', '.gif', '.webp', '.png'];
const REEL_EXT = ['.mp4', '.webm', '.mov', '.avif', '.gif', '.webp'];

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const c = { dim: paint('2'), bold: paint('1'), ok: paint('32'), err: paint('31') };
const list = (xs) => xs.join(', ');

const HELP = `
${c.bold('mockreel')}: 3D launch videos from screen recordings

${c.bold('Usage')}
  mockreel <input> [options]   input: a video, an image, an http(s) URL, or "demo"
  mockreel reel <file.json> [options]   render 2 to 8 scenes into one video
  mockreel site <url> [options]   direct a website launch film
  mockreel mcp                 serve render tools over stdio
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
      --title-bar        show Window traffic lights; --no-title-bar hides them (default on for URLs)
      --focus <tuple>    push to at,x,y[,scale[,hold]] (repeatable, coordinates from top left)
  -a, --aspect <ratio>   ${list(Object.keys(ASPECTS))} ${c.dim('(16:9, phone 9:16)')}
  -q, --quality <q>      ${list(Object.keys(QUALITIES))} ${c.dim('(1080p)')}
      --size <WxH>       exact output size, overrides aspect and quality
      --fps <n>          frames per second, up to 120 ${c.dim('(60)')}
      --sharp            no motion blur or depth of field ${c.dim('(faster)')}
      --duration <sec>   clip length ${c.dim("(the shot's default)")}
  -o, --out <file>       .mp4, .webm (keeps transparency), .mov (ProRes 4444), .avif, .gif or .webp (animated, for READMEs), or .png
      --music <file>     local soundtrack (MP3, M4A/AAC, WAV, Ogg/Opus or FLAC)
      --music-start <s>  offset into the song (default 0)
      --music-volume <n> gain from 0 to 1 (default 1)
      --sync <mode>      off, beat or bar (default bar for reels with music, off for single shots)
      --auto-start       advance the offset to the next downbeat
      --at <sec>         moment to save for .png output ${c.dim('(half a second before the end)')}
      --viewport <WxH>   browser size when capturing a URL ${c.dim('(1440x900, phone 390x844)')}
      --no-scroll        capture a URL without scrolling
      --browser <path>   Chrome, Edge or Chromium executable to use
      --ffmpeg           encode with ffmpeg instead of the browser's encoder
      --length <seconds> website film length, 6 to 60 (16)
      --style <style>    product (default) or feature (window with a cursor-led tour)
      --scenes <n>       maximum website scenes, 3 to 5 (5)
      --no-mobile        omit the responsive phone shot
      --no-cursor        omit the website cursor and click
      --plan <file>      save the editable website reel JSON
  -v, --version
  -h, --help

${c.bold('Reels')}
  JSON: { "transition": "cut", "scenes": [{ "input": "demo" }, { "input": "shot.png", "preset": "hero" }] }
  Transition: cut (default) or dip. Scene paths are relative to the JSON file.
  Optional music: { "file": "song.mp3", "start": 12.5, "volume": 0.8, "sync": "bar", "autoStart": true }.
  Scene fields: input (required), preset, device, bg, finish, title, subtitle, zoom, duration (seconds), focus, capture.
  Shot flags supply defaults for omitted fields. Output aspect defaults to the first scene's device.
  Reel outputs: ${list(REEL_EXT)}. Default: mockreel-reel.mp4 (WebM if any scene is transparent).

${c.bold('Examples')}
  mockreel demo
  mockreel https://yourapp.com --preset hero --bg white
  mockreel recording.mov -p duo -b cobalt -t "Introducing Northwind" -o launch.mp4
  mockreel screenshot.png -d phone -p flip -a 9:16 -o reel.mp4
  mockreel clip.mp4 -b transparent -o overlay.webm
  mockreel reel launch.json --fps 30 -o launch.mp4
`;

function fail(msg) {
  console.error(`\n  ${c.err('Error:')} ${msg}\n`);
  process.exit(1);
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    tokens: true,
    options: {
      length: { type: 'string' },
      scenes: { type: 'string' },
      'no-mobile': { type: 'boolean' },
      'no-cursor': { type: 'boolean' },
      style: { type: 'string', default: 'product' },
      plan: { type: 'string' },
      preset: { type: 'string', short: 'p', default: 'keynote' },
      device: { type: 'string', short: 'd', default: 'laptop' },
      bg: { type: 'string', short: 'b', default: 'graphite' },
      finish: { type: 'string', short: 'f', default: 'silver' },
      title: { type: 'string', short: 't', default: '' },
      subtitle: { type: 'string', short: 's', default: '' },
      address: { type: 'string' },
      'title-bar': { type: 'boolean' },
      'no-title-bar': { type: 'boolean' },
      focus: { type: 'string', multiple: true },
      aspect: { type: 'string', short: 'a' },
      layout: { type: 'string', default: 'auto' },
      zoom: { type: 'string', default: '1' },
      quality: { type: 'string', short: 'q', default: '1080p' },
      size: { type: 'string' },
      fps: { type: 'string', default: '60' },
      duration: { type: 'string' },
      music: { type: 'string' },
      'music-start': { type: 'string' },
      'music-volume': { type: 'string' },
      sync: { type: 'string' },
      'auto-start': { type: 'boolean' },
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

if (positionals[0] === 'mcp') {
  const { serveMcp } = await import('./mcp.mjs');
  await serveMcp(PKG.version);
  process.exit(0);
}
const site = positionals[0] === 'site';
const reel = site || positionals[0] === 'reel';
const supplied = new Set(parsed.tokens.filter(t => t.kind === 'option').map(t => t.name));
const length = Number(o.length ?? 16);
const sceneLimit = Number(o.scenes ?? 5);
const isUrl = (input) => /^https?:\/\//i.test(input);
if (!site && ['length','scenes','no-mobile','no-cursor','plan','style'].some(key => supplied.has(key))) fail('Website options require the site command.');
if (o['title-bar'] && o['no-title-bar']) fail('Use either --title-bar or --no-title-bar.');
if (o.device === 'window' && !supplied.has('preset')) o.preset = 'glide';
const titleBar = o['title-bar'] ? true : o['no-title-bar'] ? false : undefined;
if (site) {
  if (positionals.length !== 2 || !URL.canParse(positionals[1]) || !isUrl(positionals[1])) fail('Usage: mockreel site <http(s) URL> [options].');
  if (!(length >= 6 && length <= 60)) fail('--length must be from 6 to 60 seconds.');
  if (!['product', 'feature'].includes(o.style)) fail('--style must be product or feature.');
  if (!Number.isInteger(sceneLimit) || sceneLimit < 3 || sceneLimit > 5) fail('--scenes must be 3, 4 or 5.');
}
if (reel && positionals.length !== 2) fail('Usage: mockreel reel <file.json> [options].');
if (!(o.preset in PRESETS)) fail(`Unknown shot "${o.preset}". Try one of: ${list(Object.keys(PRESETS))}.`);
if (!DEVICES.includes(o.device)) fail(`Unknown device "${o.device}". Try one of: ${list(DEVICES)}.`);
if (isHex(o.bg)) o.bg = `#${o.bg.replace('#', '').toLowerCase()}`;
else if (!BACKDROPS.includes(o.bg)) fail(`Unknown backdrop "${o.bg}". Try one of: ${list(BACKDROPS)}, or a color like "#1d3b2a".`);
if (!LAYOUTS.includes(o.layout)) fail(`--layout must be one of: ${list(LAYOUTS)}.`);
const zoom = Number(o.zoom);
if (!(zoom >= 0.8 && zoom <= 1.25)) fail('--zoom must be between 0.8 and 1.25.');
if (!FINISHES.includes(o.finish)) fail(`Unknown finish "${o.finish}". Try one of: ${list(FINISHES)}.`);
const fps = Number(o.fps);
if (!(fps >= 1 && fps <= 120)) fail('--fps must be between 1 and 120.');
const mediaFps = captureFps(fps);
let duration = o.duration ? Number(o.duration) : PRESETS[o.preset].duration;
if (!(duration > 0 && duration <= 60)) fail('--duration must be between 0 and 60 seconds.');

let flagFocus;
try {
  flagFocus = (o.focus ?? []).map(focusTuple);
} catch (err) {
  fail(err.message);
}

function shotConfig(settings, input, duration, rawFocus = flagFocus, label = 'Focus') {
  let focus;
  try {
    focus = normalizeFocus(rawFocus, duration, label);
  } catch (err) {
    fail(err.message);
  }
  return {
    focus,
    preset: settings.preset,
    device: settings.device,
    finish: settings.finish,
    background: settings.bg,
    title: settings.title,
    subtitle: settings.subtitle,
    layout: o.layout,
    zoom: Number(settings.zoom),
    url: o.address ?? (isUrl(input) && URL.canParse(input) ? new URL(input).host : 'yourapp.com'),
    windowBar: titleBar ?? settings.windowBar ?? isUrl(input),
    siteCursor: null,
    card: settings.card ?? false,
    duration,
  };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function validateMusic(value, folder) {
  if (!isObject(value)) fail('Music must be an object with a local file.');
  const fields = ['file', 'start', 'volume', 'sync', 'autoStart'];
  for (const key of Object.keys(value)) if (!fields.includes(key)) fail(`Unknown music field "${key}".`);
  const { file, start = 0, volume = 1, sync = reel ? 'bar' : 'off', autoStart = false } = value;
  if (typeof file !== 'string' || !file.trim()) fail('Music needs a local file.');
  const path = resolve(folder, file);
  if (!existsSync(path) || !statSync(path).isFile()) fail(`Music file not found: ${path}`);
  if (!Number.isFinite(start) || start < 0) fail('Music start must be a finite number of seconds at or after 0.');
  if (!Number.isFinite(volume) || volume < 0 || volume > 1) fail('Music volume must be a number between 0 and 1.');
  if (!['off', 'beat', 'bar'].includes(sync)) fail('Music sync must be off, beat or bar.');
  if (typeof autoStart !== 'boolean') fail('Music autoStart must be true or false.');
  return { file: path, start, volume, sync, autoStart };
}

function readReel(file) {
  let spec;
  try {
    spec = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    fail(`Could not read reel JSON "${file}": ${e.message}`);
  }
  return validateReel(spec, dirname(resolve(file)));
}

function validateReel(spec, folder) {
  if (!isObject(spec)) fail('Reel JSON must be an object with a scenes array and an optional transition.');
  for (const field of Object.keys(spec)) {
    if (!['transition', 'scenes', 'music', 'style'].includes(field)) fail(`Reel field "${field}" is unknown. Use transition, scenes, music or style.`);
  }
  if (spec.style !== undefined && !['product', 'feature'].includes(spec.style)) fail('Reel style must be product or feature.');
  const transition = spec.transition === undefined ? 'cut' : spec.transition;
  if (transition !== 'cut' && transition !== 'dip') fail('Reel transition must be "cut" or "dip".');
  if (!Array.isArray(spec.scenes) || spec.scenes.length < 2 || spec.scenes.length > 8) fail('Reel scenes must be an array of 2 to 8 scenes.');

  const choices = { preset: Object.keys(PRESETS), device: DEVICES, bg: BACKDROPS, finish: FINISHES };
  const fields = ['input', ...Object.keys(choices), 'title', 'subtitle', 'duration', 'focus', 'capture', 'zoom', 'windowBar', 'card'];
  const scenes = spec.scenes.map((scene, i) => {
    const label = `Scene ${i + 1}`;
    if (!isObject(scene)) fail(`${label} must be an object with an input.`);
    for (const field of Object.keys(scene)) {
      if (!fields.includes(field)) fail(`${label} field "${field}" is unknown. Use ${list(fields)}.`);
    }
    let { input } = scene;
    if (typeof input !== 'string' || !input.trim()) fail(`${label} input must be a file path, an HTTP(S) URL, or "demo".`);
    if (isUrl(input)) {
      if (!URL.canParse(input)) fail(`${label} input must be a valid HTTP(S) URL.`);
    } else if (input !== 'demo') {
      input = resolve(folder, input);
      try {
        if (!statSync(input).isFile()) fail(`${label} input must point to a file: ${input}`);
      } catch (err) {
        fail(`${label} input could not be opened: ${err.message}`);
      }
    }
    const settings = { ...o, ...scene };
    if (scene.preset === undefined && !supplied.has('preset')) settings.preset = settings.device === 'window' ? 'glide' : 'keynote';
    if (scene.card !== undefined && typeof scene.card !== 'boolean') fail(`${label} card must be boolean.`);
    if (scene.windowBar !== undefined && typeof scene.windowBar !== 'boolean') fail(`${label} windowBar must be boolean.`);
    if (scene.zoom !== undefined && !(typeof scene.zoom === 'number' && scene.zoom >= .8 && scene.zoom <= 1.25)) fail(label + ' zoom must be between 0.8 and 1.25.');
    for (const [field, allowed] of Object.entries(choices)) {
      const value = settings[field];
      const hex = field === 'bg' && typeof value === 'string' && isHex(value);
      if (hex) settings.bg = `#${value.replace('#', '').toLowerCase()}`;
      else if (!allowed.includes(value)) fail(`${label} ${field} must be one of: ${list(allowed)}${field === 'bg' ? ', or a hex color like "#1d3b2a"' : ''}.`);
    }
    for (const field of ['title', 'subtitle']) {
      if (typeof settings[field] !== 'string') fail(`${label} ${field} must be a string.`);
    }
    const seconds = scene.duration === undefined ? (o.duration ? duration : PRESETS[settings.preset].duration) : scene.duration;
    if (typeof seconds !== 'number' || !(seconds > 0 && seconds <= 60)) fail(`${label} duration must be a number greater than 0 and at most 60 seconds.`);
    let capture;
    if (scene.capture !== undefined) {
      try { capture = validateCapture(scene.capture, input, label + ' capture'); }
      catch (err) { fail(err.message); }
    }
    return { input, capture, config: shotConfig(settings, input, seconds, scene.focus, `${label} focus`) };
  });
  return { scenes, transition, music: spec.music === undefined ? undefined : validateMusic(spec.music, folder) };
}

const initialInput = site ? positionals[1] : positionals[0];
let { scenes, transition, music: reelMusic } = reel && !site
  ? readReel(positionals[1])
  : { scenes: [{ input: initialInput, config: shotConfig(o, initialInput, duration) }] };
let music = reelMusic;
if (['music', 'music-start', 'music-volume', 'sync', 'auto-start'].some(key => o[key] !== undefined)) {
  if (reel && !site) fail('Set music in the reel JSON.');
  if (!o.music) fail('Music options require --music <file>.');
  const numberFlag = key => o[key] === undefined ? undefined : o[key].trim() ? Number(o[key]) : NaN;
  music = validateMusic({ file: o.music, start: numberFlag('music-start'), volume: numberFlag('music-volume'),
    sync: o.sync, autoStart: o['auto-start'] }, process.cwd());
}
o.aspect ??= scenes[0].config.device === 'phone' ? '9:16' : '16:9';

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

const transparent = scenes.some(({ config }) => config.background === 'transparent');
const out = resolve(o.out ?? `mockreel-${site ? 'site' : reel ? 'reel' : o.preset}.${transparent ? 'webm' : 'mp4'}`);
if (site && supplied.has('plan') && (!o.plan || [out,music?.file].includes(resolve(o.plan)))) fail('--plan must name a separate file.');
const requestedMusic = music;
const outExt = extname(out).toLowerCase();
const outExtensions = reel ? REEL_EXT : OUT_EXT;
if (!outExtensions.includes(outExt)) fail(`--out must end in ${list(outExtensions)}.`);
if (music && !['.mp4', '.webm', '.mov'].includes(outExt)) {
  console.log(`  Note: music was ignored because ${outExt.slice(1).toUpperCase()} has no audio track.`);
  music = undefined;
}
if (transparent && (outExt === '.mp4' || outExt === '.gif' || outExt === '.avif')) {
  console.warn(c.dim(`\n  Note: ${outExt.slice(1).toUpperCase()} can't hold transparency, so the backdrop renders black. Use .webm, .mov or ${reel ? '.webp' : '.png'} to keep it.`));
}
if (!existsSync(join(DIST, 'index.html'))) fail(`The built app is missing at ${DIST}. Run "npm run build" first.`);

// ---------------------------------------------------------------- ffmpeg (fallback only)

let ffmpegPath;
async function ffmpeg(reason, bundledFirst = false) {
  if (ffmpegPath) return ffmpegPath;
  const systemAvailable = () => spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  if (!bundledFirst && systemAvailable()) return (ffmpegPath = 'ffmpeg');
  try {
    const mod = await import('ffmpeg-static');
    if (mod.default && existsSync(mod.default)) return (ffmpegPath = mod.default);
  } catch {
    // optional dependency
  }
  if (bundledFirst && systemAvailable()) return (ffmpegPath = 'ffmpeg');
  throw new Error(`${reason} needs ffmpeg. Install it (winget install ffmpeg, brew install ffmpeg, or https://ffmpeg.org/download.html) and try again.`);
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
    fail('playwright-core is missing. Reinstall with: npm install -g github:sid-v5/mockreel');
  }
  const softwareRendering = process.env.MOCKREEL_SOFTWARE_RENDERING === '1';
  const args = ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-unsafe-swiftshader',
    `--use-angle=${softwareRendering ? 'swiftshader' : 'default'}`, '--autoplay-policy=no-user-gesture-required'];
  if (softwareRendering) args.push('--disable-accelerated-video-encode', '--disable-accelerated-video-decode');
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
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
};

/** Serves the built app, generated frames under /__media/, and the selected input files. */
function serve(mediaDir, inputFiles) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = inputFiles.get(path);
    if (!file) {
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
const inputFiles = new Map();
const frameFolder = (index) => (reel ? `scene-${index + 1}` : 'frames');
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

async function decodeWithFfmpeg(file, duration, folder) {
  const bin = await ffmpeg('Decoding this video');
  const framesDir = join(tmp, folder);
  mkdirSync(framesDir, { recursive: true });
  bar('Decoding', 0.05, basename(file));
  await run(bin, ['-v', 'error', '-i', file, '-t', String(duration + 0.5), '-vf', `fps=30,scale='min(2560,iw)':-2:flags=lanczos`, '-q:v', '2', join(framesDir, '%05d.jpg')]);
  const count = readdirSync(framesDir).filter((f) => f.endsWith('.jpg')).length;
  if (!count) throw new Error('Could not decode any frames from the input video.');
  step('Decoded', `${count} frames from ${basename(file)} with ffmpeg`);
  return { kind: 'frames', base: `/__media/${folder}`, count, fps: 30, ext: 'jpg' };
}

async function captureUrl(input, { device, duration }, folder) {
  const framesDir = join(tmp, folder);
  mkdirSync(framesDir);
  const portrait = device === 'phone';
  const [vw, vh] = (o.viewport ?? (portrait ? '390x844' : '1440x900')).split('x').map(Number);
  if (!(vw > 0 && vh > 0)) throw new Error('--viewport must look like 1440x900.');
  const viewport = { width: vw, height: vh };
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: captureDensity(viewport, width, height, portrait ? 3 : vw <= 1440 ? 1.5 : 1),
    isMobile: portrait,
    hasTouch: portrait,
    colorScheme: 'dark',
  });
  try {
    const page = await ctx.newPage();
    const tick = await freezeClock(page);
    await page.addInitScript(installFrameClock);
    bar('Capturing', 0, input);
    await page.goto(input, { waitUntil: 'networkidle', timeout: 45_000 }).catch(() => page.waitForLoadState('load'));
    await tick(800);
    // Hide scrollbars so the capture looks native.
    await page.addStyleTag({ content: '::-webkit-scrollbar{display:none} html{scrollbar-width:none}' }).catch(() => {});
    const maxScroll = o['no-scroll'] ? 0 : await page.evaluate(() => Math.max(0, document.documentElement.scrollHeight - innerHeight));
    await page.evaluate(startTimeline);
    const count = captureCount(duration, mediaFps);
    const scrollTo = Math.min(maxScroll, vh * 2.2);
    const state = [0, 0];
    for (let i = 0; i < count; i++) {
      if (i) await tickFrame(tick, i, mediaFps);
      const t = i / mediaFps;
      // Hold the hero for 1.4 s, then glide down and ease out before the end.
      const k = Math.min(1, Math.max(0, (t - 1.4) / Math.max(0.5, duration - 2.2)));
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      state[0] = t * 1000;
      state[1] = e * scrollTo;
      await page.evaluate(paintFrame, state);
      await page.screenshot({ path: join(framesDir, `${String(i + 1).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 90 });
      bar('Capturing', (i + 1) / count, `${i + 1} of ${count} frames`);
    }
    step('Captured', `${count} frames of ${new URL(input).host}`);
    return { kind: 'frames', base: `/__media/${folder}`, count, fps: mediaFps, ext: 'jpg' };
  } finally {
    await ctx.close();
  }
}

async function prepareMedia({ input, config, capture }, index) {
  if (config.card) return { kind: 'demo' };
  if (capture) {
    const media = await captureSite(browser, input, config, capture, tmp, frameFolder(index), mediaFps, width, height,
      (done, count) => bar('Capturing', done / count));
    step('Captured', `${media.count} directed frames of ${new URL(input).host}`);
    return media;
  }
  if (input === 'demo') {
    step('Loaded', 'built-in demo app');
    return { kind: 'demo' };
  }
  if (isUrl(input)) return captureUrl(input, config, frameFolder(index));
  const file = resolve(input);
  if (!existsSync(file)) throw new Error(`Input not found: ${input}`);
  const url = reel ? `/__input/${index + 1}` : '/__input';
  inputFiles.set(url, file);
  const image = IMAGE_EXT.includes(extname(file).toLowerCase());
  if (image) step('Loaded', basename(file));
  return { kind: image ? 'image' : 'video', url };
}

let total = scenes.reduce((sum, { config }) => sum + Math.max(1, Math.round(config.duration * fps)), 0);

try {
  if (site) {
    browser = await launchBrowser();
    const plan = await directSite(browser, initialInput, {
      length, width, height, fixedLength: supplied.has('length'), style: o.style, scenes: sceneLimit,
      device: supplied.has('device') ? o.device : undefined, preset: supplied.has('preset') ? o.preset : undefined,
      cursor: !o['no-cursor'], mobile: !o['no-mobile'],
      zoom: supplied.has('zoom') ? zoom : undefined,
      bg: supplied.has('bg') ? o.bg : undefined, title: supplied.has('title') ? o.title : undefined,
      subtitle: supplied.has('subtitle') ? o.subtitle : undefined,
    });
    if (titleBar !== undefined) for (const scene of plan.scenes) if (scene.device === 'window') scene.windowBar = titleBar;
    ({scenes, transition} = validateReel(plan, process.cwd()));
    total = scenes.reduce((sum, s) => sum + Math.max(1, Math.round(s.config.duration * fps)), 0);
    if (o.plan) {
      if (requestedMusic) plan.music = {...requestedMusic, file: relative(dirname(resolve(o.plan)), requestedMusic.file)};
      writeFileSync(o.plan, JSON.stringify(plan, null, 2) + '\n');
    }
  }
  const shot = reel ? `${scenes.length}-scene reel (${transition})` : `${o.preset} shot, ${o.device}`;
  console.log(`\n  ${c.bold('mockreel')}  ${shot}, ${width}×${height} at ${fps} fps, ${reel ? Number((total / fps).toFixed(3)) : duration} s\n`);
  browser ??= await launchBrowser();

  // Resolve music timing before capturing URLs so every scene has enough source frames.
  server = await serve(tmp, inputFiles);
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 320, height: 240 } });
  page.on('pageerror', (e) => console.error(c.err('\n  Page error: ') + e.message));
  await page.exposeFunction('__mockreelProgress', (done, total) => bar('Rendering', done / total, `${done} of ${total} frames`));
  await page.goto(`${base}/index.html?headless`);
  await page.waitForFunction(() => window.mockreel?.ready === true, null, { timeout: 30_000 });
  if (music) {
    const { file, ...settings } = music;
    inputFiles.set('/__song', file);
    try {
      await page.evaluate(() => window.mockreel.loadSong('/__song'));
    } catch {
      const bin = await ffmpeg('Decoding this music file', true);
      try {
        await run(bin, ['-v', 'error', '-i', file, '-map', '0:a:0', '-c:a', 'pcm_f32le', '-ar', '48000', join(tmp, 'decoded.wav')]);
      } catch (err) {
        throw new Error(`Could not decode music "${basename(file)}": ${err.message}`);
      }
      step('Decoded', `${basename(file)} to WAV with ffmpeg`);
      await page.evaluate(() => window.mockreel.loadSong('/__media/decoded.wav'));
    }
    const info = await page.evaluate(opts => window.mockreel.prepareSong(opts), { ...settings, fps, scenes: scenes.map(s => s.config) });
    step('Music', `${info.bpm ? info.bpm.toFixed(2) + ' BPM' : 'No beat grid detected'}, start ${info.start.toFixed(3)} s`);
    if (info.lengths.some((v, i) => v !== scenes[i].config.duration)) {
      let end = 0;
      const joins = info.lengths.slice(0, -1).map(length => (end += length).toFixed(3));
      step('Synced', `lengths ${info.lengths.map(s => s.toFixed(3)).join(', ')} s${joins.length ? '; joins ' + joins.join(', ') + ' s' : ''}`);
    }
    scenes.forEach((s, i) => {
      if (s.capture) {
        for (const point of s.config.focus) point.at *= info.lengths[i] / s.config.duration;
      }
      s.config.duration = info.lengths[i];
    });
    duration = info.lengths[0];
    total = info.lengths.reduce((sum, sec) => sum + Math.max(1, Math.round(sec * fps)), 0);
  }
  const prepared = [];
  for (const [i, scene] of scenes.entries()) {
    const { config, capture } = scene;
    if (site) {
      const detail = capture?.stops ? ['tour', capture.cursor && 'CTA click', ...capture.stops.map(s => s.label)].filter(Boolean).join(' · ')
        : i === 0 ? config.title : i === scenes.length - 1 ? (config.subtitle || config.title) : 'responsive layout';
      step(`Scene ${i + 1}`, `${config.duration.toFixed(2)}s · ${config.device} / ${config.preset} · ${detail}`);
    }
  }
  for (const [i, scene] of scenes.entries()) {
    try {
      prepared.push({ config: scene.config, media: await prepareMedia(scene, i) });
    } catch (err) {
      if (!reel) throw err;
      throw new Error(`Scene ${i + 1} input: ${err.message}`);
    }
  }

  async function saveResult(result, path) {
    const parts = [];
    for (let i = 0; i < result.chunks; i++) parts.push(Buffer.from(await page.evaluate(n => window.mockreel.readChunk(n), i), 'base64'));
    writeFileSync(path, Buffer.concat(parts));
  }
  await page.evaluate((cfg) => window.mockreel.setup(cfg), {
    ...(reel ? {} : prepared[0].config),
    width,
    height,
    fps,
    // Sub-frames per frame: motion blur and depth of field. A still gets more, for smooth bokeh.
    samples: o.sharp ? 1 : outExt === '.png' ? 24 : 8,
  });

  const reelRequest = reel ? { scenes: prepared, fps, transition } : null;
  if (reel) {
    await page.exposeFunction('__mockreelDecodeVideo', (i) => decodeWithFfmpeg(scenes[i].input, scenes[i].config.duration, frameFolder(i)));
  } else {
    let { media } = prepared[0];
    if (media.kind === 'video') {
      const file = inputFiles.get(media.url);
      bar('Loading', 0.1, basename(file));
      const info = await page.evaluate((url) => window.mockreel.loadVideo(url), media.url).catch(() => null);
      if (info) step('Loaded', `${basename(file)}, ${info.width}×${info.height}, decoded in the browser`);
      else media = await decodeWithFfmpeg(file, duration, frameFolder(0));
    }
    if (media.kind === 'frames') await page.evaluate(({ base, count, fps, ext }) => window.mockreel.loadFrames(base, count, fps, ext), media);
    else if (media.kind === 'image') await page.evaluate((url) => window.mockreel.loadImage(url), media.url);
  }

  // 3. Render.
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
      const res = reelRequest
        ? await page.evaluate((opts) => window.mockreel.encodeReel(opts), { ...reelRequest, format, alpha })
        : await page.evaluate((opts) => window.mockreel.encode(opts), { format, fps, duration, alpha });
      await saveResult(res, out);
      step('Rendered', `${total} frames, encoded in the browser at ${(total / (res.ms / 1000)).toFixed(0)} fps`);
    } else {
      const bin = await ffmpeg(format ? 'Encoding this format' : `Writing ${outExt.slice(1).toUpperCase()}`);
      const keepAlpha = transparent && ['.webm', '.mov', '.webp'].includes(outExt);
      // ProRes is a master format and AVIF keeps smooth gradients: both get lossless PNG frames.
      // GIF quantizes to 256 colors anyway, so JPEG is fine there.
      const frameFormat = keepAlpha || ['.mov', '.avif', '.webp'].includes(outExt) ? 'png' : 'jpeg';
      const enc = {
        '.mp4': ['-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'],
        '.webm': ['-c:v', 'libvpx-vp9', '-pix_fmt', keepAlpha ? 'yuva420p' : 'yuv420p', '-b:v', '0', '-crf', '22', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '3'],
        '.mov': ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', keepAlpha ? 'yuva444p10le' : 'yuv444p10le'],
        // Animated AVIF: AV1 in 10 bits. A tenth the size of WebP and no blocks on dark gradients.
        '.avif': ['-vf', `fps=${Math.min(fps, 30)},scale='min(${width},1600)':-2:flags=lanczos,format=yuv420p10le`, '-c:v', 'libaom-av1', '-crf', '28', '-cpu-used', '6', '-row-mt', '1', '-loop', '0'],
        '.gif': ['-vf', `fps=${Math.min(fps, 30)},scale=${Math.min(width, 960)}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a`, '-loop', '0'],
        '.webp': ['-c:v', 'libwebp_anim', '-quality', '85', '-loop', '0'],
      }[outExt];
      const audioArgs = [];
      if (music) {
        const wav = join(tmp, 'mix.wav');
        await saveResult(await page.evaluate(s => window.mockreel.mixSong(s), total / fps), wav);
        audioArgs.push('-i', wav, '-map', '0:v:0', '-map', '1:a:0', '-c:a', outExt === '.webm' ? 'libopus' : 'aac', '-b:a', '192k');
      }
      const ff = spawn(bin, ['-y', '-v', 'error', '-f', 'image2pipe', '-c:v', frameFormat === 'png' ? 'png' : 'mjpeg', '-framerate', String(fps), '-i', '-', ...audioArgs, ...enc, out], {
        stdio: ['pipe', 'ignore', 'pipe'],
      });
      let ffErr = '';
      ff.stderr.on('data', (d) => (ffErr += d));
      const ffDone = new Promise((res, rej) => {
        ff.once('error', rej);
        ff.once('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg failed:\n${ffErr}`))));
      });
      ff.stdin.on('error', () => {}); // The write callback reports a failed pipe.
      const t0 = Date.now();
      let done = 0;
      const writeFrame = async (b64) => {
        await new Promise((res, rej) => ff.stdin.write(Buffer.from(b64, 'base64'), (err) => (err ? rej(err) : res())));
        done++;
        bar('Rendering', done / total, `${done} of ${total} frames, ${(done / ((Date.now() - t0) / 1000)).toFixed(1)} fps`);
      };
      async function renderFrames() {
        if (reelRequest) {
          await page.exposeFunction('__mockreelWriteFrame', writeFrame);
          await page.evaluate((opts) => window.mockreel.streamReel(opts), { ...reelRequest, format: frameFormat });
        } else {
          for (let i = 0; i < total; i++) {
            const b64 = await page.evaluate(([t, f]) => window.mockreel.frame(t, f), [i / fps, frameFormat]);
            await writeFrame(b64);
          }
        }
      }
      try {
        await Promise.race([renderFrames(), ffDone]);
        ff.stdin.end();
        await ffDone;
      } finally {
        if (ff.exitCode === null) ff.kill();
      }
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
