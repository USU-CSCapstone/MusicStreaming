import { beforeEach, expect, it, vi } from 'vitest';
import { claim, lastKnown } from '$lib/last-known';
import { load } from './+page';

const plugins = [{ id: 'p1', name: 'Scrobbler' }];

vi.mock('$lib/api/client', () => ({ listMyPlugins: async () => ({ items: plugins }) }));

beforeEach(() => {
	const items = Object.defineProperties({} as Record<string, string>, {
		getItem: { value: (key: string) => items[key] ?? null },
		setItem: { value: (key: string, value: string) => void (items[key] = value) },
		removeItem: { value: (key: string) => void delete items[key] }
	});
	vi.stubGlobal('localStorage', items);
});

it('keeps the plugins for the account the layout makes the device, when the app opens here', async () => {
	// The plugins answer before the layout has claimed the device, as on a first start.
	const parent = async () => {
		await new Promise((resolve) => setTimeout(resolve, 10));
		claim('u1');
		return {};
	};
	const data = await load({ fetch, parent } as unknown as Parameters<typeof load>[0]);
	expect(data).toEqual({ connectable: plugins });
	expect(lastKnown().plugins).toEqual(plugins);
});
