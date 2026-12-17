import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';

// `vite dev` and `vite preview` forward the API, realtime connection included, to the Rust server:
// the one on this machine unless `API_PROXY` names another (`docker compose up` does). Unit tests
// never do: a request a spec leaves unmocked would otherwise reach whatever server is running here,
// whose refusal can send the test page to the login screen.
const apiProxy = process.env.API_PROXY ?? 'http://localhost:8080';
const proxy = process.env.VITEST ? undefined : { '/api': { target: apiProxy, ws: true } };

export default defineConfig({
	server: { proxy },
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			// SPA mode: static files served by the Rust server, unknown paths fall back to index.html
			adapter: adapter({ fallback: 'index.html' }),

			// The offline shell is one page served for every path, so its script URLs must not depend on
			// the path it is asked at (the preview server writes them relative to it by default).
			paths: { relative: false },

			// Registered by `hooks.client.ts`, in production builds only: in development the
			// worker would serve a stale app.
			serviceWorker: { register: false }
		})
	],
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'client',
					browser: {
						enabled: true,
						provider: playwright(),
						instances: [{ browser: 'chromium', headless: true }]
					},
					include: ['src/**/*.svelte.{test,spec}.{js,ts}'],
					exclude: ['src/lib/server/**'],
					setupFiles: ['./src/test-fresh-storage.ts']
				}
			},

			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					setupFiles: ['./core-node.ts'],
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
