import { afterEach, describe, expect, it } from 'vitest';
import type { prefs as Prefs } from './prefs.svelte';

afterEach(() => localStorage.clear());

let loads = 0;

/** A fresh `prefs`, as a page load reads it from what is stored (the query makes a new module). */
async function load(): Promise<typeof Prefs> {
	const module = await import(/* @vite-ignore */ `./prefs.svelte.ts?load=${loads++}`);
	return module.prefs;
}

describe('prefs', () => {
	it('starts with the system theme, the violet accent, the ambient layer and translucency', async () => {
		const prefs = await load();

		expect([prefs.theme, prefs.accent, prefs.ambient, prefs.reduceTransparency]).toEqual([
			'system',
			'violet',
			true,
			false
		]);
	});

	it('keeps the choices across a reload', async () => {
		const prefs = await load();
		prefs.theme = 'light';
		prefs.accent = 'amber';
		prefs.ambient = false;
		prefs.reduceTransparency = true;
		prefs.view = 'list';
		prefs.showTagColumn('genre', false);

		const reloaded = await load();

		expect([
			reloaded.theme,
			reloaded.accent,
			reloaded.ambient,
			reloaded.reduceTransparency
		]).toEqual(['light', 'amber', false, true]);
		expect(reloaded.view).toBe('list');
		expect(reloaded.showsTagColumn('genre')).toBe(false);
		expect(reloaded.showsTagColumn('mood')).toBe(true);
	});

	it('an unknown accent reads as violet', async () => {
		localStorage.setItem('jewelcase.accent', '"chartreuse"');

		expect((await load()).accent).toBe('violet');
	});

	it('an unknown theme reads as system', async () => {
		localStorage.setItem('jewelcase.theme', '"sepia"');

		expect((await load()).theme).toBe('system');
	});

	it('hidden tag columns that are not a list of keys read as none hidden', async () => {
		localStorage.setItem('jewelcase.hiddenTagColumns', '{"genre":true}');

		expect((await load()).showsTagColumn('genre')).toBe(true);
	});
});
