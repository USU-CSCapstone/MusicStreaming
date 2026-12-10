import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('$lib/session', () => ({ logOut: vi.fn() }));

const { logOut } = await import('$lib/session');
const { LogOutFlow } = await import('./log-out.svelte');

beforeEach(() => vi.clearAllMocks());

it('starts one log out however often it is pressed while one is under way', async () => {
	let finish: (value: null) => void = () => {};
	vi.mocked(logOut).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
	const flow = new LogOutFlow(() => '1');
	const first = flow.start();
	expect(flow.busy).toBe(true);
	await flow.start();
	await flow.confirm();
	expect(logOut).toHaveBeenCalledTimes(1);
	finish(null);
	await first;
	expect(flow.busy).toBe(false);
});

it('keeps what logging out would delete until the user answers', async () => {
	vi.mocked(logOut).mockResolvedValueOnce({ unsent: 2, setAside: 0 });
	const flow = new LogOutFlow(() => '1');
	await flow.start();
	expect(flow.left).toEqual({ unsent: 2, setAside: 0 });
	flow.cancel();
	expect(flow.left).toBeNull();
	expect(logOut).toHaveBeenCalledWith('1', false);
});
