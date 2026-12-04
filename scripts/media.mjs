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

  // The README montage: five shots with hard cuts, as animated WebP (a GIF is 5x larger).
  // libwebp_anim, not libwebp: the plain encoder leaves ghosts of earlier frames on flat backdrops.
  // Rendered at 1080p with motion blur, then scaled down: text and edges stay crisp.
  const shots = [
    ['-p', 'reveal', '-b', 'black', '--duration', '4'],
    ['-p', 'keynote', ...title, '--duration', '4.5'],
    ['-p', 'duo', '-b', 'cobalt', '--duration', '3.5'],
    ['-p', 'hero', '-d', 'phone', '-a', '16:9', '-b', 'sand', '-f', 'midnight', '-t', 'Weekday on the go', '-s', 'Your week in your pocket', '--duration', '3.5'],
    ['-p', 'float', '-d', 'browser', '-b', 'fog', '--duration', '3'],
  ];
  const clips = shots.map((args, i) => {
    const f = join(tmp, `clip${i}.mp4`);
    render(['demo', ...args, '--size', '1920x1080', '--fps', '30', '-o', f]);
    return f;
  });
  const list = join(tmp, 'list.txt');
  writeFileSync(list, clips.map((f) => `file '${f.replaceAll('\\', '/')}'`).join('\n'));
  const hero = join(root, 'docs/hero.webp');
  execFileSync(
    ffmpeg,
    ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'fps=25,scale=1000:-2:flags=lanczos',
      '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', '86', '-compression_level', '6', '-preset', 'picture', '-loop', '0', hero],
    { stdio: 'inherit' },
  );
  console.log(`docs/hero.webp           ${size(hero)}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
