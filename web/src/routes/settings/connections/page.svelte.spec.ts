import { page } from 'vitest/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { claim } from '$lib/last-known';

vi.mock('$app/state', () => ({
	page: {
		route: { id: '/settings/connections' },
		get data() {
			return {
				me: { id: '1', displayName: 'Owner', username: 'owner', role: 'owner' },
				tagTypes: []
			};
		}
	}
}));

const { default: Connections } = await import('./+page.svelte');
const { sender } = await import('$lib/sync/sender');
const { memoryEnv } = await import('$lib/sync/store');

beforeEach(() => localStorage.clear());
afterEach(() => {
	vi.restoreAllMocks();
	sender.stop();
});

it('puts the search sharing switch back when the server refuses it, and keeps it so', async () => {
	const refuse = (async () =>
		new Response(JSON.stringify({ status: 404, code: 'not_found', detail: 'Gone.' }), {
			status: 404
		})) as typeof fetch;
	claim('1');
	sender.start('1', { env: memoryEnv(), fetch: refuse });
	const plugin = {
		id: 'scrobbler',
		name: 'Scrobbler',
		connected: true,
		asksForSearches: true,
		sharesSearches: false
	};
	render(Connections, { data: { connectable: [plugin] } } as never);
	const share = page.getByRole('checkbox', { name: /Share my searches with Scrobbler/ });
	await share.click();
	await sender.idle();
	await expect.element(share).not.toBeChecked();
	const { lastKnown } = await import('$lib/last-known');
	expect(lastKnown().plugins?.[0].sharesSearches).toBe(false);
});

it('says so when no plugin on the server connects to the account', async () => {
	render(Connections, { data: { connectable: [] } } as never);
	await expect
		.element(page.getByText('No plugin on this server connects to your account.'))
		.toBeVisible();
});
