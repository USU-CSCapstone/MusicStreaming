import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controls } from './controls.svelte';
import { palette } from './search/palette.svelte';
import { shortcuts } from './shortcuts.svelte';

let toggle: ReturnType<typeof vi.spyOn>;
const added: HTMLElement[] = [];

/** Puts an element on the page and focuses it. */
function focused<T extends HTMLElement>(tag: string, attrs: Record<string, string> = {}): T {
	const el = document.body.appendChild(document.createElement(tag)) as T;
	for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
	if (!el.hasAttribute('tabindex') && !['input', 'button', 'a'].includes(tag)) el.tabIndex = 0;
	el.focus();
	added.push(el);
	return el;
}

beforeEach(() => {
	toggle = vi.spyOn(controls, 'toggle').mockImplementation(() => {});
	addEventListener('keydown', shortcuts.handle);
});

afterEach(() => {
	removeEventListener('keydown', shortcuts.handle);
	vi.restoreAllMocks();
	added.splice(0).forEach((el) => el.remove());
	palette.hide();
	shortcuts.help = false;
});

describe('Space', () => {
	it('plays and pauses from the page', async () => {
		focused('div');
		await userEvent.keyboard(' ');
		expect(toggle).toHaveBeenCalledOnce();
	});

	it.each([
		['a button', () => focused('button')],
		['a link', () => focused('a', { href: '/x' })],
		['a slider', () => focused('div', { role: 'slider' })],
		['a menu item', () => focused('div', { role: 'menuitemcheckbox' })],
		['a text field', () => focused('input')],
		['a text area', () => focused('textarea')],
		['an editable element', () => focused('div', { contenteditable: 'true' })]
	])('does not play and pause from %s, where it means something else', async (_, put) => {
		put();
		await userEvent.keyboard(' ');
		expect(toggle).not.toHaveBeenCalled();
	});

	it('is one press, not a held key', () => {
		const e = new KeyboardEvent('keydown', { key: ' ', repeat: true, bubbles: true });
		document.body.dispatchEvent(e);
		expect(toggle).not.toHaveBeenCalled();
	});
});

describe('search', () => {
	it.each([
		['/', '/'],
		['Ctrl+K', '{Control>}k{/Control}'],
		['Cmd+K', '{Meta>}k{/Meta}']
	])('%s opens the palette', async (_, keys) => {
		focused('div');
		await userEvent.keyboard(keys);
		expect(palette.open).toBe(true);
	});

	it('Ctrl+Shift+K is not the palette’s', async () => {
		focused('div');
		await userEvent.keyboard('{Control>}{Shift>}k{/Shift}{/Control}');
		expect(palette.open).toBe(false);
	});

	it('stops the browser typing, or quick-finding, the "/" that opens the palette', async () => {
		const box = focused('div');
		const e = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
		box.dispatchEvent(e);
		expect(palette.open).toBe(true);
		expect(e.defaultPrevented).toBe(true);
	});

	it.each([['k'], ['{Alt>}/{/Alt}']])('%s alone does not open the palette', async (keys) => {
		focused('div');
		await userEvent.keyboard(keys);
		expect(palette.open).toBe(false);
	});

	it('types "/" into a field rather than opening the palette', async () => {
		const field = focused<HTMLInputElement>('input');
		await userEvent.keyboard('/');
		expect(field.value).toBe('/');
		expect(palette.open).toBe(false);
	});

	it('Ctrl+K opens the palette from a field', async () => {
		focused('input');
		await userEvent.keyboard('{Control>}k{/Control}');
		expect(palette.open).toBe(true);
	});
});

describe('?', () => {
	it('opens the list of shortcuts, but types a "?" into a field', async () => {
		const field = focused<HTMLInputElement>('input');
		await userEvent.keyboard('?');
		expect(field.value).toBe('?');
		expect(shortcuts.help).toBe(false);

		field.blur();
		focused('div');
		await userEvent.keyboard('?');
		expect(shortcuts.help).toBe(true);
	});
});
