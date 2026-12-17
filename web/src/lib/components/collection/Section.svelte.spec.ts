import { page } from 'vitest/browser';
import { beforeEach, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { prefs } from '$lib/prefs.svelte';
import Section from './Section.fixture.svelte';

beforeEach(() => prefs.setView('album', 'grid'));

it('names the section, with how many there are', async () => {
	render(Section, {});
	await expect.element(page.getByRole('region', { name: 'Albums' })).toBeVisible();
	await expect.element(page.getByText('1,234')).toBeVisible();
});

it('gives its content the view its toggle shows, and follows the toggle', async () => {
	render(Section, { kind: 'album' });
	await expect.element(page.getByText('view: grid')).toBeVisible();
	await page.getByRole('button', { name: 'List view' }).click();
	await expect.element(page.getByText('view: list')).toBeVisible();
	await expect
		.element(page.getByRole('button', { name: 'List view' }))
		.toHaveAttribute('aria-pressed', 'true');
});

it('has no toggle without a kind', async () => {
	render(Section, {});
	await expect.element(page.getByRole('group', { name: 'View' })).not.toBeInTheDocument();
});

it('takes the view of its own kind, not another’s', async () => {
	prefs.setView('album', 'list');
	render(Section, { kind: 'artist' });
	await expect.element(page.getByText('view: grid')).toBeVisible();
});

it('links its title to where the whole section is', async () => {
	render(Section, { href: '/search?q=night&tab=albums' });
	await expect
		.element(page.getByRole('link', { name: 'Albums' }))
		.toHaveAttribute('href', '/search?q=night&tab=albums');
});

it('has a plain title without an href', async () => {
	render(Section, {});
	await expect.element(page.getByRole('link', { name: 'Albums' })).not.toBeInTheDocument();
});

it('shows its own actions, and none when it is given none', async () => {
	const shown = render(Section, { withActions: true, kind: 'album' });
	await expect.element(page.getByRole('button', { name: 'Show all 40' })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'List view' })).toBeVisible();
	shown.unmount();
	render(Section, {});
	await expect.element(page.getByRole('button', { name: 'Show all 40' })).not.toBeInTheDocument();
});
