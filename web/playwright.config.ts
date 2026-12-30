import { spawnSync } from 'node:child_process';
import { type Project, defineConfig } from '@playwright/test';

// The scale gate is a benchmark: it runs only when its name is on the command line, and it
// serves its own page, so it neither builds nor starts a server.
// The runner's workers load this file with an argument list of their own, so they inherit the answer.
process.env.PW_SCALE ??= String(process.argv.some((arg) => arg.includes('catalog-scale')));
const scale = process.env.PW_SCALE === 'true';

// The downloads also run in Firefox and WebKit. Playwright's WebKit does not start on every Linux
// host (it needs libraries some distributions lack), so its project joins only where a launch
// works: asked once by the runner, whose workers inherit the answer, and said in its log. In CI
// it always joins, so a WebKit that cannot start there fails the run instead of dropping out.
const asked = process.env.PW_WEBKIT_STARTS === undefined;
process.env.PW_WEBKIT_STARTS ??= String(
	!scale &&
		(!!process.env.CI ||
			spawnSync(
				process.execPath,
				['-e', "require('@playwright/test').webkit.launch().then((browser) => browser.close())"],
				{ cwd: import.meta.dirname, stdio: 'ignore' }
			).status === 0)
);
const downloads = '**/downloads.e2e.ts';
const projects: Project[] = [
	{ name: 'chromium', use: { browserName: 'chromium' } },
	{ name: 'firefox', use: { browserName: 'firefox' }, testMatch: downloads },
	...(process.env.PW_WEBKIT_STARTS === 'true'
		? [{ name: 'webkit', use: { browserName: 'webkit' as const }, testMatch: downloads }]
		: [])
];
if (asked && !scale) {
	const names = projects.map((project) => project.name).join(', ');
	console.log(
		`WebKit starts: ${process.env.PW_WEBKIT_STARTS === 'true' ? 'yes' : 'no'}; projects: ${names}`
	);
}

export default defineConfig(
	scale
		? { testMatch: '**/*.bench.ts' }
		: {
				// Builds the web app and the server, and makes the music, before any server starts.
				globalSetup: './e2e/global-setup.ts',
				testMatch: '**/*.e2e.{ts,js}',
				projects,
				// A desktop window wide enough that a page with a panel open beside it still lays
				// out as on a desktop. Phone-sized tests set their own. A failed test keeps its trace
				// (`test-results`, which CI uploads), so a failure seen only on CI can be read later.
				use: { viewport: { width: 1440, height: 900 }, trace: 'retain-on-failure' },
				// One server per worker, each a Rust process of its own.
				workers: 3
			}
);
