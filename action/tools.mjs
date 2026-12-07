import { spawnSync } from 'node:child_process';
import { accessSync, appendFileSync, constants, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export function run(command, args, options) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = result.stderr?.toString().trim();
    throw new Error(`${command} failed (${result.signal ?? result.status}).${detail ? '\n' + detail : ''}`);
  }
  return result;
}

export function findChrome() {
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  for (const name of names) {
    for (const folder of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
      const file = join(folder, name);
      try {
        accessSync(file, constants.X_OK);
        return file;
      } catch {
        // Try the next location.
      }
    }
  }
  throw new Error('Mockreel needs Google Chrome or Chromium. Use ubuntu-latest or install Chrome and add it to PATH.');
}

export function output(values) {
  const lines = Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join('');
  appendFileSync(process.env.GITHUB_OUTPUT, lines);
}

export function event() {
  return JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
}
