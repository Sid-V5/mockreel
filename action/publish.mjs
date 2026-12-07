import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { event, run } from './tools.mjs';

const { GH_TOKEN, GITHUB_REPOSITORY: repo, GITHUB_SERVER_URL: server, RUNNER_TEMP } = process.env;
const bot = 'github-actions[bot]';
const marker = '<!-- mockreel-preview -->';
const branchMarker = '.mockreel-previews';

function pushPreview(branch, number, gif) {
  const ref = `refs/heads/${branch}`;
  run('git', ['check-ref-format', ref]);
  const folder = mkdtempSync(join(RUNNER_TEMP || tmpdir(), 'mockreel-push-'));
  const auth = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${GH_TOKEN}`).toString('base64')}`,
  };
  const git = (args, stdio = 'inherit') => run('git', ['-C', folder, ...args], { env: auth, stdio, encoding: 'utf8' });
  const name = `pr-${number}.gif`;
  try {
    git(['init', '--quiet']);
    git(['remote', 'add', 'origin', `${server}/${repo}.git`]);
    for (let attempt = 0; attempt < 3; attempt++) {
      const lookup = spawnSync('git', ['-C', folder, 'ls-remote', '--exit-code', 'origin', ref], { env: auth });
      if (lookup.status === 0) {
        git(['fetch', '--quiet', '--depth=1', 'origin', ref]);
        const files = git(['ls-tree', '--name-only', 'FETCH_HEAD', '--', branchMarker], 'pipe').stdout;
        const previous = files && git(['show', `FETCH_HEAD:${branchMarker}`], 'pipe').stdout;
        if (previous !== 'Mockreel PR previews\n') throw new Error(`Choose a new branch for "preview-branch". "${branch}" is already in use.`);
        git(['checkout', '--quiet', '--detach', 'FETCH_HEAD']);
      } else if (lookup.status === 2 && attempt === 0) {
        writeFileSync(join(folder, branchMarker), 'Mockreel PR previews\n');
      } else {
        throw new Error(`Could not check preview branch "${branch}". ${lookup.error?.message ?? lookup.stderr?.toString() ?? ''}`);
      }
      rmSync(join(folder, name), { force: true });
      copyFileSync(gif, join(folder, name));
      git(['add', '--', branchMarker, name]);
      const changed = git(['status', '--porcelain'], 'pipe').stdout;
      if (changed) {
        git(['-c', `user.name=${bot}`, '-c', `user.email=41898282+${bot}@users.noreply.github.com`,
          'commit', '--quiet', '-m', `Update Mockreel preview for PR #${number} [skip ci]`]);
        try {
          git(['push', 'origin', `HEAD:${ref}`]);
        } catch (error) {
          if (attempt === 2) throw new Error(`Could not push preview branch "${branch}". Check contents: write and branch rules.`, { cause: error });
          continue; // Another PR may have advanced the branch. Fetch it again before retrying.
        }
      }
      const commit = git(['rev-parse', 'HEAD'], 'pipe').stdout.trim();
      return `https://raw.githubusercontent.com/${repo}/${commit}/${name}`;
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function comment() {
  const number = event().pull_request?.number;
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('The pull_request event needs a PR number.');
  const { MOCKREEL_ARTIFACT_URL: artifact, MOCKREEL_STILL_URL: still, MOCKREEL_GIF: gif, PREVIEW_BRANCH: branch } = process.env;
  const endpoint = `repos/${repo}/issues/${number}/comments`;
  const comments = JSON.parse(run('gh', ['api', '--paginate', '--slurp', endpoint], { stdio: 'pipe', encoding: 'utf8' }).stdout);
  const existing = comments.flat().find(item => item.user?.login === bot && item.body?.startsWith(marker));
  const preview = branch ? pushPreview(branch, number, gif) : '';
  const body = [marker, '**Made with [Mockreel](https://github.com/sid-v5/mockreel)**', '',
    ...(preview ? [`![Mockreel preview](${preview})`, ''] : []),
    `[Download the ${still === artifact ? 'PNG still' : 'render'}](${artifact})${still && still !== artifact ? ` · [Download the PNG still](${still})` : ''}`,
  ].join('\n');
  run('gh', ['api', '--method', existing ? 'PATCH' : 'POST',
    existing ? `repos/${repo}/issues/comments/${existing.id}` : endpoint, '--raw-field', `body=${body}`, '--jq', '.html_url']);
}

function release() {
  const details = event().release;
  const tag = details?.tag_name;
  if (!tag) throw new Error('The release event needs a tag name.');
  if (details.immutable) throw new Error('This release is immutable. Attach assets to the draft before publishing it.');
  run('gh', ['release', 'upload', '--repo', repo, '--clobber', '--', tag, resolve(process.env.MOCKREEL_OUTPUT)]);
}

try {
  if (!GH_TOKEN) throw new Error('GitHub publishing needs the workflow GITHUB_TOKEN.');
  if (process.argv[2] === 'comment') comment();
  else if (process.argv[2] === 'release') release();
  else throw new Error('Choose comment or release.');
} catch (error) {
  console.error(`Mockreel: ${error.message}`);
  process.exitCode = 1;
}
