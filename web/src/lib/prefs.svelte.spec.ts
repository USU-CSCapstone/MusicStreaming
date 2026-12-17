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
		prefs.setView('album', 'list');

		const reloaded = await load();

		expect([
			reloaded.theme,
			reloaded.accent,
			reloaded.ambient,
			reloaded.reduceTransparency
		]).toEqual(['light', 'amber', false, true]);
		expect(reloaded.viewOf('album')).toBe('list');
	});

	it("lists each kind as cards until chosen otherwise, and keeps a kind's choice to itself", async () => {
		const prefs = await load();
		prefs.setView('album', 'list');

		expect([prefs.viewOf('album'), prefs.viewOf('artist'), prefs.viewOf('search')]).toEqual([
			'list',
			'grid',
			'grid'
		]);
		expect((await load()).viewOf('artist')).toBe('grid');
	});

	it('reads views that are not a grid or a list as cards', async () => {
		localStorage.setItem('jewelcase.views', '{"album":"carousel","artist":"list"}');
		const prefs = await load();

		expect([prefs.viewOf('album'), prefs.viewOf('artist')]).toEqual(['grid', 'list']);
	});

	it("keeps each song list's columns to itself, none chosen until it is", async () => {
		const prefs = await load();
		prefs.setColumns('songs:all', ['album', 'tag:genre']);

		expect([prefs.columnsOf('songs:all'), prefs.columnsOf('songs:playlist')]).toEqual([
			['album', 'tag:genre'],
			undefined
		]);
		expect((await load()).columnsOf('songs:all')).toEqual(['album', 'tag:genre']);
	});

	it('reads the columns of a list that are not all text as none chosen', async () => {
		localStorage.setItem('jewelcase.columns', '{"songs:all":["album",7],"songs:album":["year"]}');
		const prefs = await load();

		expect([prefs.columnsOf('songs:all'), prefs.columnsOf('songs:album')]).toEqual([
			undefined,
			['year']
		]);
	});

	it('an unknown accent reads as violet', async () => {
		localStorage.setItem('jewelcase.accent', '"chartreuse"');

		expect((await load()).accent).toBe('violet');
	});

	it('an unknown theme reads as system', async () => {
		localStorage.setItem('jewelcase.theme', '"sepia"');

		expect((await load()).theme).toBe('system');
	});
});
