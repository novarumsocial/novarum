import tailwindcss from '@tailwindcss/vite';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import packageJson from './package.json';
import { execFileSync } from 'node:child_process';

const gitCommitHash =
  process.env.GITHUB_SHA ??
  (() => {
    try {
      return execFileSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return 'unknown';
    }
  })();

export default defineConfig({
  plugins: [
    tailwindcss(),
    sveltekit({
      compilerOptions: {
        // Force runes mode for the project, except for libraries. Can be removed in svelte 6.
        runes: ({ filename }) =>
          filename.split(/[/\\]/).includes('node_modules') ? undefined : true,
        experimental: {
          async: true,
        },
      },
      // registered by hand, only where web push can work (not in Electron or the mobile app)
      serviceWorker: { register: false },
      adapter: adapter({
        fallback: 'index.html',
      }),
      alias: { $lib: 'src/lib' },
    }),
  ],
  define: {
    __FRONTEND_VERSION__: JSON.stringify(packageJson.version),
    __GIT_COMMIT_HASH__: JSON.stringify(gitCommitHash),
    // only CI builds take over-the-air updates; a local build keeps the code it was built with
    __LOCAL_BUILD__: !process.env.GITHUB_ACTIONS,
  },
});
