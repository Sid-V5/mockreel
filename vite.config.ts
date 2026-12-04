import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// The repository URL lives only in package.json; the CLI and the studio both read it.
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const repo = String(pkg.repository?.url ?? 'https://github.com/sid-v5/mockreel')
  .replace(/^git\+/, '')
  .replace(/\.git$/, '');

export default defineConfig({
  base: './',
  define: {
    __REPO_URL__: JSON.stringify(repo),
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    chunkSizeWarningLimit: 1200,
  },
});
