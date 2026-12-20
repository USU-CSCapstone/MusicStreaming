import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controls } from './controls.svelte';
import { searchField } from './search/box';
import { shortcuts } from './shortcuts.svelte';

const at = vi.hoisted(() => ({
	route: null as string | null,
	params: {} as Record<string, string>
}));
vi.mock('$app/state', () => ({
	page: {
		get route() {
			return { id: at.route };
		},
		get params() {
			return at.params;
		}
	}
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
const { goto } = await import('$app/navigation');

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
	/** The search box, as the top bar draws it, holding `text`. */
	let box: HTMLInputElement;
	let letGo: () => void;
	beforeEach(() => {
		box = document.body.appendChild(document.createElement('input'));
		box.type = 'search';
		box.value = 'earlier';
		letGo = searchField(box);
	});
	afterEach(() => {
		letGo();
		box.remove();
	});

	/** Whether the search box has focus, with what it held selected so typing replaces it. */
	const inBox = () =>
		document.activeElement === box && box.selectionStart === 0 && box.selectionEnd === 7;

	it.each([
		['/', '/'],
		['Ctrl+K', '{Control>}k{/Control}'],
		['Cmd+K', '{Meta>}k{/Meta}']
	])('%s focuses the search box', async (_, keys) => {
		focused('div');
		await userEvent.keyboard(keys);
		await vi.waitFor(() => expect(inBox()).toBe(true));
		// The key that focused it is not typed into it.
		expect(box.value).toBe('earlier');
	});

	it('Ctrl+Shift+K is not search’s', async () => {
		focused('div');
		await userEvent.keyboard('{Control>}{Shift>}k{/Shift}{/Control}');
		expect(document.activeElement).not.toBe(box);
	});

	it('stops the browser typing, or quick-finding, the "/" that goes to search', async () => {
		const el = focused('div');
		const e = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
		el.dispatchEvent(e);
		expect(e.defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(inBox()).toBe(true));
	});

	it.each([['k'], ['{Alt>}/{/Alt}']])('%s alone does not go to search', async (keys) => {
		focused('div');
		await userEvent.keyboard(keys);
		expect(document.activeElement).not.toBe(box);
	});

	it('types "/" into a field rather than going to search', async () => {
		const field = focused<HTMLInputElement>('input');
		await userEvent.keyboard('/');
		expect(field.value).toBe('/');
		expect(document.activeElement).toBe(field);
	});

	it('Ctrl+K goes to search from a field', async () => {
		focused('input');
		await userEvent.keyboard('{Control>}k{/Control}');
		await vi.waitFor(() => expect(inBox()).toBe(true));
	});
});

describe('search with no box drawn, as on a phone', () => {
	afterEach(() => {
		at.route = null;
		at.params = {};
	});

	it.each([
		['an album page', '/albums/[id]', '/search?from=album%3A31'],
		['another page', '/library', '/search']
	])('goes to the search page from %s, offering its container', async (_, route, href) => {
		at.route = route;
		at.params = { id: '31' };
		focused('div');
		await userEvent.keyboard('/');
		await vi.waitFor(() => expect(goto).toHaveBeenCalledWith(href));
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
