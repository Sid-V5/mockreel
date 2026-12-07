// Run with Node 22, Bash, Chrome, and ffmpeg. Pass --proof for the 720p renders.
// Pass --skip-install to render with the current checkout's existing build.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome, run } from '../action/tools.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = join(root, 'out', 'action-check');
mkdirSync(base, { recursive: true });
const work = mkdtempSync(join(base, 'run-'));
const runnerOutput = join(work, 'github-output');
const reel = join(root, 'docs', 'reels', 'launch.json');
const windows = process.platform === 'win32';
const bash = process.env.MOCKREEL_TEST_BASH || (windows ? 'C:/Program Files/Git/bin/bash.exe' : 'bash');
const browser = process.env.MOCKREEL_BROWSER || (windows ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : findChrome());
assert.ok(existsSync(browser), 'Install Chrome or set MOCKREEL_BROWSER to its executable path.');
let action = root;

if (!process.argv.includes('--skip-install')) {
  action = join(work, 'action-checkout');
  mkdirSync(action);
  for (const file of ['action', 'cli', 'public', 'src', 'index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts']) {
    cpSync(join(root, file), join(action, file), { recursive: true });
  }
  try {
    run(bash, [join(action, 'action', 'install.sh')], {
      env: { ...process.env, MOCKREEL_ACTION_PATH: action, MOCKREEL_NPM_CACHE: process.env.MOCKREEL_NPM_CACHE || join(base, 'npm-cache') },
    });
  } finally {
    if (!existsSync(join(action, 'dist', 'index.html'))) {
      console.error(`Install or build failed in ${action}. Use --skip-install to test an existing build.`);
    }
  }
}

const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<title>Field Notes</title><meta name="description" content="A notebook for every trail">
<style>
  * { box-sizing: border-box } body { margin: 0; background: #e9eece; color: #24382d; font: 24px system-ui }
  main, section { padding: 13vh 12vw; min-height: 85vh } h1 { font-size: 4em; margin: 0 }
  a { display: inline-block; border-radius: 24px; background: #24382d; color: white; padding: 14px 24px }
  section { background: #d3dfb8 }
</style>
<main><h1>Field Notes</h1><p>A notebook for every trail</p><a href="#routes">Explore routes</a></main>
<section id="routes"><h2>Plan your route</h2><p>Save waypoints and keep track of places to revisit.</p></section>
<section><h2>Record your trip</h2><p>Take notes as you go.</p></section></html>`;

const server = createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(html));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}`;

async function timed(label, command, args, env) {
  const start = performance.now();
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: work, env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${label} failed (${signal ?? code}).`)));
  });
  console.log(`${label}: ${((performance.now() - start) / 1000).toFixed(1)} s wall time`);
}

async function actionRender(label, settings) {
  writeFileSync(runnerOutput, '');
  await timed(label, process.execPath, [join(action, 'action', 'render.mjs')], {
    ...process.env, GITHUB_OUTPUT: runnerOutput, RUNNER_TEMP: work, MOCKREEL_BROWSER: browser,
    MOCKREEL_PR: 'false', PREVIEW_BRANCH: '', SIZE: '640x360', FPS: '30', STYLE: 'product', ...settings,
  });
  const results = Object.fromEntries(readFileSync(runnerOutput, 'utf8').trimEnd().split('\n').map(line => {
    const divider = line.indexOf('=');
    return [line.slice(0, divider), line.slice(divider + 1)];
  }));
  assert.ok(readFileSync(resolve(work, results.path)).length > 1000);
  if (results.still) assert.equal(readFileSync(resolve(work, results.still)).subarray(1, 4).toString(), 'PNG');
  return results;
}

try {
  const site = await actionRender('Site 640x360', {
    MODE: 'site', URL: url, STYLE: 'feature', DEVICE: 'browser', PRESET: 'float',
    TITLE: 'Field Notes "preview"', MOCKREEL_PR: 'true', PREVIEW_BRANCH: 'mockreel-previews',
  });
  assert.equal(site.path, 'mockreel/site.mp4');
  assert.ok(readFileSync(site['artifact-path']).length > 1000);
  assert.equal(readFileSync(site.gif).subarray(0, 3).toString(), 'GIF');
  await actionRender('Launch reel 640x360', { MODE: 'reel', REEL: reel, OUTPUT: 'launch.mp4' });
  const still = await actionRender('Still 640x360', { MODE: 'still', INPUT: 'demo', DEVICE: 'window', PRESET: 'glide' });
  assert.equal(still.still, 'mockreel/still.png');
  await actionRender('Recording to README GIF 640x360', {
    MODE: 'video', INPUT: 'launch.mp4', PRESET: 'glide', DEVICE: 'window', README_HERO: 'docs/hero.gif',
  });

  if (process.argv.includes('--proof')) {
    await timed('6 s site benchmark 1280x720 at 30 fps', process.execPath, [
      join(action, 'cli', 'mockreel.mjs'), 'site', url, '--length=6', '--size=1280x720', '--fps=30',
      '--sharp', '--browser', browser, '--out=site-720.mp4',
    ], { ...process.env, MOCKREEL_SOFTWARE_RENDERING: '1' });
    await actionRender('Launch reel proof 1280x720 at 30 fps', {
      MODE: 'reel', REEL: reel, SIZE: '1280x720', OUTPUT: 'launch-720.mp4',
    });
  }
  console.log(`Verified local renders in ${work}`);
} finally {
  server.close();
  if (action !== root) rmSync(action, { recursive: true, force: true });
}
