import { page as view, cdp } from 'vitest/browser';
import { afterEach, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../app.css';
import Switch from './Switch.svelte';

const emulate = (features: { name: string; value: string }[]) =>
	cdp().send('Emulation.setEmulatedMedia', { features });

afterEach(() => emulate([]));

/** The drawn track, which sits beside the checkbox that works it. */
const drawn = (input: Element) => input.parentElement!.querySelector('[aria-hidden="true"]')!;
const knob = (el: Element) => getComputedStyle(drawn(el), '::after').backgroundColor;
const track = (el: Element) => getComputedStyle(drawn(el)).backgroundColor;

it('is a switch that reports its state', async () => {
	const changes: boolean[] = [];
	render(Switch, { onchange: (on: boolean) => changes.push(on) });
	const toggle = view.getByRole('switch');

	await expect.element(toggle).not.toBeChecked();
	await toggle.click();
	await expect.element(toggle).toBeChecked();
	await toggle.click();
	expect(changes).toEqual([true, false]);
});

it('is dimmed and cannot be changed when disabled', async () => {
	const changes: boolean[] = [];
	render(Switch, { disabled: true, onchange: (on: boolean) => changes.push(on) });
	const toggle = view.getByRole('switch');

	await expect.element(toggle).toBeDisabled();
	await toggle.click({ force: true });
	await expect.element(toggle).not.toBeChecked();
	expect(changes).toEqual([]);
	expect(getComputedStyle(toggle.element().parentElement!).opacity).toBe('0.5');
});

it('draws its on state in the accent, apart from its off state', async () => {
	render(Switch, { checked: false });
	const off = view.getByRole('switch').element();
	const offTrack = track(off);
	await view.getByRole('switch').click();

	expect(track(off)).not.toBe(offTrack);
	expect(getComputedStyle(drawn(off), '::after').left).not.toBe('2px');
});

it('shows an off switch in forced colours as an outlined track with a knob apart from the page', async () => {
	await emulate([{ name: 'forced-colors', value: 'active' }]);
	render(Switch, { checked: false });
	const off = view.getByRole('switch').element();
	// The system colours as this page resolves them: the knob must not be the page's own colour.
	const system = (colour: string) => {
		const probe = document.body.appendChild(document.createElement('div'));
		probe.style.background = colour;
		const resolved = getComputedStyle(probe).backgroundColor;
		probe.remove();
		return resolved;
	};

	expect(getComputedStyle(drawn(off)).borderTopColor).not.toBe('rgba(0, 0, 0, 0)');
	expect(knob(off)).toBe(system('CanvasText'));
	expect(knob(off)).not.toBe(system('Canvas'));
});
