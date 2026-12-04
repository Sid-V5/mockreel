// Regenerates the README and social media with the CLI itself.
// Usage: npm run build && npm run media
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const cli = join(root, 'cli/mockreel.mjs');
const require = createRequire(import.meta.url);
let ffmpeg = 'ffmpeg';
try {
  ffmpeg = require('ffmpeg-static') ?? ffmpeg;
} catch {
  // Not installed: use ffmpeg from PATH.
}

const tmp = mkdtempSync(join(tmpdir(), 'mockreel-media-'));
const render = (args) => execFileSync(process.execPath, [cli, ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
const size = (f) => `${(statSync(f).size / 1e6).toFixed(1)} MB`;
const title = ['-t', 'Introducing Weekday', '-s', 'Plan the week in one view'];

try {
  const og = join(root, 'public/og.png');
  render(['demo', '-p', 'hero', '-t', 'Mockreel', '-s', '3D launch videos from screen recordings', '--size', '1200x630', '--at', '4.2', '-o', og]);
  console.log(`public/og.png            ${size(og)}`);

  // A full-quality sample to upload (GitHub plays videos inline only as attachments).
  const sample = join(root, 'out/mockreel-sample.mp4');
  mkdirSync(dirname(sample), { recursive: true });
  render(['demo', '-p', 'keynote', ...title, '-o', sample]);
  console.log(`out/mockreel-sample.mp4  ${size(sample)}`);

  // The README montage: five shots with hard cuts. Rendered at 1080p with motion blur into
  // ProRes (no lossy step in between), then encoded once.
  const shots = [
    ['-p', 'reveal', '-b', 'black', '--duration', '4'],
    ['-p', 'keynote', ...title, '--duration', '4.5'],
    ['-p', 'duo', '-b', 'cobalt', '--duration', '3.5'],
    ['-p', 'hero', '-d', 'phone', '-a', '16:9', '-b', 'sand', '-f', 'midnight', '-t', 'Weekday on the go', '-s', 'Your week in your pocket', '--duration', '3.5'],
    ['-p', 'float', '-d', 'browser', '-b', 'fog', '--duration', '3'],
  ];
  const clips = shots.map((args, i) => {
    const f = join(tmp, `clip${i}.mov`);
    render(['demo', ...args, '--size', '1920x1080', '--fps', '30', '-o', f]);
    return f;
  });
  const list = join(tmp, 'list.txt');
  writeFileSync(list, clips.map((f) => `file '${f.replaceAll('\\', '/')}'`).join('\n'));
  const encode = (out, args) =>
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, ...args, out], { stdio: 'inherit' });

  // Animated AVIF: AV1 in 10 bits keeps the dark studio gradients smooth at a fraction of the size.
  // (Animated WebP skips pixels that barely change between frames, which tiles dark gradients.)
  const avif = join(root, 'docs/hero.avif');
  encode(avif, ['-vf', 'scale=1600:-2:flags=lanczos,format=yuv420p10le', '-c:v', 'libaom-av1', '-crf', '28', '-cpu-used', '5', '-row-mt', '1', '-loop', '0']);
  console.log(`docs/hero.avif           ${size(avif)}`);

  // Fallback for browsers without AVIF. High quality keeps WebP's skipped-pixel threshold low.
  const webp = join(root, 'docs/hero.webp');
  encode(webp, ['-vf', 'fps=20,scale=720:-2:flags=lanczos,format=yuv420p', '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', '90', '-compression_level', '6', '-preset', 'picture', '-loop', '0']);
  console.log(`docs/hero.webp           ${size(webp)}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
