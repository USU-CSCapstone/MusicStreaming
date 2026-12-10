import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { cdp } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { rgbaToThumbHash } from 'thumbhash';
import { MAX_CHROMA } from '$lib/ambient';
import { player } from '$lib/player.svelte';
import { prefs } from '$lib/prefs.svelte';
import type { TrackSummary } from '$lib/api/types';
import '../../../app.css';
import Ambient from './Ambient.svelte';

function solid(r: number, g: number, b: number): string {
	const rgba = new Uint8Array(4 * 4 * 4);
	for (let i = 0; i < rgba.length; i += 4) rgba.set([r, g, b, 255], i);
	return btoa(String.fromCharCode(...rgbaToThumbHash(4, 4, rgba)));
}

const RED = solid(220, 30, 30);
const GREEN = solid(0, 160, 40);
const PINK = solid(230, 50, 150);
const BLUE = solid(0, 90, 200);

function track(placeholder: string | null): TrackSummary {
	return { album: { image: placeholder ? { id: 'i', placeholder } : null } } as TrackSummary;
}

const layer = () => document.querySelector<HTMLElement>('[data-ambient]');
const hue = () => layer()?.style.getPropertyValue('--ambient-hue');

/** Plays a track on this device and lets it stand. */
function play(placeholder: string | null, ms = 250) {
	player.current = track(placeholder);
	flushSync();
	vi.advanceTimersByTime(ms);
	flushSync();
}

beforeEach(() => {
	vi.useFakeTimers();
	prefs.ambient = true;
});

afterEach(() => {
	vi.useRealTimers();
	player.current = null;
	prefs.ambient = true;
});

it('follows the track, hidden from assistive technology and the pointer', () => {
	render(Ambient);
	expect(layer()).toBeNull();
	play(GREEN);
	expect(Number(hue())).toBeCloseTo(145, -1);
	expect(layer()!.getAttribute('aria-hidden')).toBe('true');
	expect(getComputedStyle(layer()!).pointerEvents).toBe('none');
	play(BLUE);
	expect(Number(hue())).toBeCloseTo(255, -1);
});

it('drawn while something plays, starts in its colour', () => {
	play(GREEN);
	render(Ambient);
	expect(layer()!.classList.contains('visible')).toBe(true);
	expect(Number(hue())).toBeCloseTo(145, -1);
});

it('fades out when the track has no colour', () => {
	render(Ambient);
	play(GREEN);
	expect(layer()!.classList.contains('visible')).toBe(true);
	play(null);
	expect(layer()!.classList.contains('visible')).toBe(false);
});

it('is absent when the preference is off', () => {
	prefs.ambient = false;
	render(Ambient);
	play(GREEN);
	expect(layer()).toBeNull();
});

it('fast skips settle on the last track', () => {
	render(Ambient);
	play(GREEN);
	for (const p of [RED, BLUE, RED, BLUE, RED]) play(p, 150);
	expect(Number(hue())).toBeCloseTo(145, -1);
	vi.advanceTimersByTime(250);
	flushSync();
	expect(Number(hue())).toBeLessThan(40);
});

it('turns the short way round the wheel', () => {
	render(Ambient);
	play(PINK);
	expect(Number(hue())).toBeGreaterThan(340);
	const pink = Number(hue());
	play(RED);
	expect(Math.abs(Number(hue()) - pink)).toBeLessThanOrEqual(180);
	expect(Number(hue())).toBeGreaterThan(pink);
});

it('shows nothing where transparency is reduced in the app', () => {
	document.documentElement.dataset.transparency = 'reduced';
	try {
		render(Ambient);
		play(GREEN);
		expect(getComputedStyle(layer()!).display).toBe('none');
	} finally {
		delete document.documentElement.dataset.transparency;
	}
});

async function emulate(feature: string, value: string) {
	await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: feature, value }] });
}

describe('as the system asks', () => {
	afterEach(() => emulate('prefers-reduced-motion', 'no-preference'));

	it.each([
		['prefers-reduced-transparency', 'reduce'],
		['prefers-contrast', 'more'],
		['forced-colors', 'active']
	])('shows nothing under %s: %s', async (feature, value) => {
		render(Ambient);
		play(GREEN);
		expect(getComputedStyle(layer()!).display).not.toBe('none');
		try {
			await emulate(feature, value);
			expect(getComputedStyle(layer()!).display).toBe('none');
		} finally {
			await emulate(feature, feature === 'forced-colors' ? 'none' : 'no-preference');
		}
	});

	it('does not animate under reduced motion', async () => {
		render(Ambient);
		play(GREEN);
		expect(getComputedStyle(layer()!).transitionDuration).not.toBe('0s');
		await emulate('prefers-reduced-motion', 'reduce');
		expect(getComputedStyle(layer()!).transitionProperty).toBe('none');
	});
});

it('caps chroma at the stylesheet token', () => {
	const token = getComputedStyle(document.documentElement).getPropertyValue('--ambient-chroma');
	expect(Number(token)).toBe(MAX_CHROMA);
});
