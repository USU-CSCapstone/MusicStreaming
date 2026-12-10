import { page as view, userEvent } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { createRawSnippet } from 'svelte';
import Panel from './Panel.svelte';

const children = createRawSnippet(() => ({ render: () => '<p>Up next</p>' }));

it.each([
	['its Close button', () => view.getByRole('button', { name: 'Close queue' }).click()],
	['Escape', () => userEvent.keyboard('{Escape}')]
])('gives focus in it back to what opened it when closed by %s', async (_, close) => {
	const opener = document.body.appendChild(document.createElement('button'));
	opener.focus();
	const panel = render(Panel, { title: 'Queue', children, onclose: () => panel.unmount() });
	(view.getByRole('button', { name: 'Close queue' }).element() as HTMLElement).focus();

	await close();
	await expect.element(view.getByRole('complementary')).not.toBeInTheDocument();
	expect(document.activeElement).toBe(opener);
	opener.remove();
});

it('leaves focus where it is when closed with focus elsewhere', async () => {
	const opener = document.body.appendChild(document.createElement('button'));
	const elsewhere = document.body.appendChild(document.createElement('input'));
	opener.focus();
	const panel = render(Panel, { title: 'Queue', children, onclose: () => panel.unmount() });
	elsewhere.focus();

	await userEvent.keyboard('{Escape}');
	await expect.element(view.getByRole('complementary')).not.toBeInTheDocument();
	expect(document.activeElement).toBe(elsewhere);
	opener.remove();
	elsewhere.remove();
});
