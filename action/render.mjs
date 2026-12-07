import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome, output, run } from './tools.mjs';

const cli = fileURLToPath(new URL('../cli/mockreel.mjs', import.meta.url));
const formats = ['mp4', 'webm', 'gif'];

export function render(args, browser) {
  run(process.execPath, [cli, '--sharp', '--browser', browser, ...args], {
    env: { ...process.env, MOCKREEL_SOFTWARE_RENDERING: '1' },
  });
}

function required(value, name, mode) {
  if (!value) throw new Error(`Set the "${name}" input for mode "${mode}".`);
  return value;
}

function main(env) {
  const { MODE: mode, URL: url, INPUT: input, REEL: reel, STYLE: style,
    DEVICE: device, PRESET: preset, TITLE: title, SUBTITLE: subtitle,
    SIZE: size, FPS: fps, FORMAT: format, OUTPUT: requested, README_HERO: hero } = env;
  let args;
  switch (mode) {
    case 'site':
      args = ['site', required(url, 'url', mode), `--style=${style}`];
      break;
    case 'reel':
      args = ['reel', resolve(required(reel, 'reel', mode))];
      break;
    case 'video':
      args = [resolve(required(input, 'input', mode))];
      break;
    case 'still':
      if (url && input) throw new Error('Choose either "url" or "input" for mode "still".');
      if (url && !/^https?:\/\//i.test(url)) throw new Error('The "url" input needs an HTTP(S) URL.');
      args = [url || (input === 'demo' ? input : resolve(required(input, 'input', mode)))];
      break;
    default:
      throw new Error('Choose a mode of site, reel, video, or still.');
  }

  const filename = hero || requested;
  if (/[\r\n]/.test(filename ?? '')) throw new Error('The output path must be on one line.');
  if (format && !formats.includes(format)) throw new Error('Choose a format of mp4, webm, or gif.');
  if (format && mode === 'still') throw new Error('Mode "still" writes PNG. Leave "format" empty.');
  const extension = mode === 'still' ? 'png' : format || (filename ? extname(filename).slice(1).toLowerCase() : 'mp4');
  const path = filename || `mockreel/${mode}.${extension}`;
  if (!(mode === 'still' || formats.includes(extension)) || extname(path).slice(1).toLowerCase() !== extension) {
    throw new Error(`The output extension must match the chosen format (${extension || 'mp4, webm, or gif'}).`);
  }

  const dest = resolve(path);
  mkdirSync(dirname(dest), { recursive: true });
  for (const [key, value] of Object.entries({ device, preset, title, subtitle, size, fps })) {
    if (value) args.push(`--${key}=${value}`);
  }
  render([...args, `--out=${dest}`], env.MOCKREEL_BROWSER || findChrome());

  let still = mode === 'still' ? path : '';
  const results = {};
  if (env.MOCKREEL_PR === 'true') {
    const folder = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), 'mockreel-'));
    const artifact = join(folder, `mockreel.${extension}`);
    copyFileSync(dest, artifact);
    results['artifact-name'] = basename(folder);
    results['artifact-path'] = artifact;
    if (mode !== 'still') {
      still = join(folder, 'preview.png');
      run('ffmpeg', ['-v', 'error', '-i', dest, '-vf', "thumbnail=30,scale='min(iw,640)':-2",
        '-frames:v', '1', '-update', '1', still]);
      results['still-artifact-path'] = still;
    }
    if (env.PREVIEW_BRANCH) {
      const gif = join(folder, 'preview.gif');
      run('ffmpeg', ['-v', 'error', '-i', dest, '-t', '5', '-vf',
        "fps=12:round=up,scale='min(iw,640)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse",
        '-loop', '0', gif]);
      results.gif = gif;
    }
  }
  output({ path, still, ...results });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.env);
  } catch (error) {
    console.error(`Mockreel: ${error.message}`);
    process.exitCode = 1;
  }
}
