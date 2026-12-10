import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import type { ComponentProps } from 'svelte';
import { render } from 'vitest-browser-svelte';
import '../../../app.css';
import Fixture from './Menu.fixture.svelte';

const item = (role: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox', name: string) =>
	page.getByRole(role, { name });

const focused = () => document.activeElement?.textContent?.trim().replace(/\s+/g, ' ');

beforeEach(async () => {
	await page.viewport(1280, 800);
});

/** The fixture with its menu open, as a click on its button leaves it. */
async function open(props: ComponentProps<typeof Fixture> = {}) {
	const view = render(Fixture, props);
	await page.getByRole('button', { name: 'Anchor' }).click();
	await expect.element(page.getByRole('menu', { name: 'Fruit' })).toBeVisible();
	return view;
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('Menu.svelte keys', () => {
	it('starts on the item that is on, and the arrows, Home and End move between items', async () => {
		await open();
		await expect.element(item('menuitemradio', 'Banana')).toHaveFocus();
		await userEvent.keyboard('{ArrowDown}');
		expect(focused()).toBe('Cherry');
		await userEvent.keyboard('{ArrowUp}{ArrowUp}');
		expect(focused()).toBe('Apple');
		await userEvent.keyboard('{ArrowUp}');
		expect(focused()).toBe('Fig…');
		await userEvent.keyboard('{ArrowDown}');
		expect(focused()).toBe('Apple');
		await userEvent.keyboard('{End}');
		expect(focused()).toBe('Fig…');
		await userEvent.keyboard('{Home}');
		expect(focused()).toBe('Apple');
	});

	it('moves to the item a typed letter, or the letters typed together, starts', async () => {
		await open();
		vi.useFakeTimers({ toFake: ['Date'] });
		await userEvent.keyboard('c');
		expect(focused()).toBe('Cherry');
		// A pause starts a new word.
		vi.advanceTimersByTime(1000);
		await userEvent.keyboard('d');
		expect(focused()).toBe('Date');
		vi.advanceTimersByTime(1000);
		await userEvent.keyboard('ba');
		expect(focused()).toBe('Banana');
		await userEvent.keyboard('z');
		expect(focused()).toBe('Banana');
	});

	it('steps on through the items that start with a letter typed again', async () => {
		await open();
		vi.useFakeTimers({ toFake: ['Date'] });
		await userEvent.keyboard('d');
		expect(focused()).toBe('Date');
		await userEvent.keyboard('d');
		expect(focused()).toBe('Damson Out of season');
		await userEvent.keyboard('d');
		expect(focused()).toBe('Date');
	});

	it('keeps Space and Enter from the window’s shortcuts, which would toggle playback', async () => {
		const onselect = vi.fn();
		const seen = vi.fn((e: KeyboardEvent) => e.key);
		addEventListener('keydown', seen);
		await open({ onselect });
		await userEvent.keyboard('{Home}');
		seen.mockClear();
		await userEvent.keyboard(' ');
		expect(onselect).toHaveBeenCalledExactlyOnceWith('Apple');
		expect(seen).not.toHaveBeenCalled();
		removeEventListener('keydown', seen);
	});

	it('Space and Enter choose a link too, which Space alone would not follow', async () => {
		const onselect = vi.fn();
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		await open({ onselect });
		await item('menuitem', 'Date').element().focus();
		await userEvent.keyboard(' ');
		expect(click).toHaveBeenCalledTimes(1);
	});
});

describe('Menu.svelte items', () => {
	it('carry the role and state of their kind', async () => {
		const onselect = vi.fn();
		await open({ onselect });

		await expect.element(item('menuitem', 'Apple')).not.toHaveAttribute('aria-checked');
		await expect.element(item('menuitemradio', 'Banana')).toHaveAttribute('aria-checked', 'true');
		await expect
			.element(item('menuitemcheckbox', 'Cherry'))
			.toHaveAttribute('aria-checked', 'true');
		const link = item('menuitem', 'Date');
		await expect.element(link).toHaveAttribute('href', '/dates');
		expect(link.element().tagName).toBe('A');
		expect(item('menuitem', 'Apple').element().tagName).toBe('BUTTON');
	});

	it('draw a checkbox as the shared switch track, with no input of its own', async () => {
		await cdp().send('Emulation.setEmulatedMedia', {
			features: [{ name: 'forced-colors', value: 'active' }]
		});
		onTestFinished(
			async () => void (await cdp().send('Emulation.setEmulatedMedia', { features: [] }))
		);
		await open();
		const cherry = item('menuitemcheckbox', 'Cherry').element();
		expect(cherry.querySelector('input')).toBeNull();
		const track = cherry.querySelector('[aria-hidden="true"]')!;
		const system = (colour: string) => {
			const probe = document.body.appendChild(document.createElement('div'));
			probe.style.background = colour;
			const resolved = getComputedStyle(probe).backgroundColor;
			probe.remove();
			return resolved;
		};
		expect(getComputedStyle(track).width).toBe('40px');
		expect(getComputedStyle(track, '::after').backgroundColor).toBe(system('HighlightText'));
	});

	it('has no link to follow when a link is disabled', async () => {
		await open();
		const link = item('menuitem', 'Damson');
		expect(link.element().tagName).toBe('A');
		await expect.element(link).toHaveAttribute('aria-disabled', 'true');
		await expect.element(link).not.toHaveAttribute('href');
	});

	it('say why one cannot be chosen, and ignore a choice of it', async () => {
		const onselect = vi.fn();
		await open({ onselect });
		const disabled = item('menuitem', 'Elderberry');
		await expect.element(disabled).toHaveAttribute('aria-disabled', 'true');
		await expect.element(disabled).toHaveAccessibleDescription('Out of season');
		await disabled.click({ force: true });
		await userEvent.keyboard('{Enter}');
		expect(onselect).not.toHaveBeenCalled();
		await expect.element(disabled).toBeVisible();
	});

	it('are chosen by a click', async () => {
		const onselect = vi.fn();
		await open({ onselect });
		await item('menuitem', 'Apple').click();
		expect(onselect).toHaveBeenCalledExactlyOnceWith('Apple');
	});
});
