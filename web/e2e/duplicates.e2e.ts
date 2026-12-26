import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { observe } from './observe';
import type { Server } from './server';
import { type Device, expect, test } from './test';

// A library's duplicate report (`requirements/scanning.md` §9), read by an admin on its page.
// What the report holds for each kind of match is the server's tests; here a real scan, a real
// recompute and the page that shows them.

const ORIGINAL = 'Tone Maker/Echo/Tone.flac';
const COPY = 'Backup/Tone (copy).flac';

/**
 * Puts a tone no other generated track has in the library, and a byte for byte copy of it. The
 * generated tracks are identical silence and so already share their audio with each other: the
 * tone makes the pair this test looks for the only ones of their audio. Both are written out of
 * the scanner's sight and moved in whole.
 */
function addExactCopies(server: Server) {
	const made = join(server.home, 'staging', ORIGINAL);
	mkdirSync(dirname(made), { recursive: true });
	execFileSync('ffmpeg', [
		...['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5'],
		...['-metadata', 'title=Tone', '-metadata', 'album=Echo', '-metadata', 'artist=Tone Maker'],
		...['-c:a', 'flac', made]
	]);
	const copy = join(server.home, 'staging', COPY);
	mkdirSync(dirname(copy), { recursive: true });
	copyFileSync(made, copy);
	for (const file of [ORIGINAL, COPY]) {
		mkdirSync(dirname(join(server.home, 'music', file)), { recursive: true });
		renameSync(join(server.home, 'staging', file), join(server.home, 'music', file));
	}
}

/** The report's groups, as the page shows them. */
const report = (page: Page) => page.getByRole('region', { name: 'Duplicate groups' });

/** The card of the `Same audio` group. */
const sameAudio = (page: Page) =>
	report(page)
		.getByRole('listitem')
		.filter({ has: page.getByRole('heading', { name: 'Same audio', exact: true }) });

/**
 * Reloads the page until a `Same audio` group holds both copies. The scan finishes first, then the
 * copies are analysed, and the report that includes them is made by the duplicates job 5 s after
 * the server was last busy; an earlier report, such as the first scan's, lacks them. On a failure
 * the poll says what the page showed last.
 */
async function untilReported(page: Page) {
	await expect
		.poll(
			async () => {
				await page.reload();
				await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
				const both = sameAudio(page).filter({ hasText: ORIGINAL }).filter({ hasText: COPY });
				if ((await both.count()) > 0) return 'reported';
				return (await page.locator('main').innerText()).replace(/\s+/g, ' ');
			},
			{ message: 'the report to hold both copies', timeout: 150_000, intervals: [2000] }
		)
		.toBe('reported');
}

/** Adds the pair and waits for the scan that finds it. */
async function seed({ server }: Device) {
	addExactCopies(server);
	await expect
		.poll(
			async () =>
				(await server.api(`/libraries/${server.ids.library}/tracks?limit=100`)).items.length,
			{
				message: 'the scan to find the copies',
				timeout: 60_000
			}
		)
		.toBe(6);
}

test('two exact copies are reported as the same audio, each with its path', async ({ device }) => {
	test.setTimeout(240_000);
	const { page, server } = device;
	await seed(device);

	await page.goto('/admin/libraries');
	await page.getByRole('link', { name: 'Duplicates: Music' }).click();
	await expect(page).toHaveURL(new RegExp(`/admin/libraries/${server.ids.library}/duplicates$`));
	await expect(page.getByRole('heading', { name: 'Duplicates in Music' })).toBeVisible();
	await untilReported(page);

	const card = sameAudio(page).filter({ hasText: ORIGINAL });
	await expect(card.getByText(ORIGINAL, { exact: true })).toBeVisible();
	await expect(card.getByText(COPY, { exact: true })).toBeVisible();
	await expect(card.getByText('FLAC · Lossless')).toHaveCount(2);
	await expect(card.getByRole('link', { name: 'Tone' })).toHaveCount(2);
	// Exactly the pair, and the report only reports: both copies are still in the library.
	await expect(card.getByRole('button', { name: /^Play Tone/ })).toHaveCount(2);
});

test('on a phone, the report fits and a copy plays by keyboard', async ({ device }) => {
	test.setTimeout(240_000);
	const { page, server } = device;
	const sent = observe(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await seed(device);
	await page.goto(`/admin/libraries/${server.ids.library}/duplicates`);
	await untilReported(page);

	const card = sameAudio(page).filter({ hasText: ORIGINAL });
	await expect(card.getByText(COPY, { exact: true })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true
	);

	// From the first copy's title, Tab reaches its Play, which Enter presses.
	await card.getByRole('link', { name: 'Tone' }).first().focus();
	await page.keyboard.press('Tab');
	await expect(page.locator(':focus')).toHaveAccessibleName(/^Play Tone: /);
	await page.keyboard.press('Enter');
	await expect.poll(() => sent.starts.length).toBeGreaterThan(0);
	// Whichever copy came first, one song starts, and the other waits.
	expect(sent.starts[0].source).toMatchObject({ tracks: [expect.any(String)] });
});
