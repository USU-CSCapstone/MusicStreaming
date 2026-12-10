import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('$lib/session', () => ({ logOut: vi.fn() }));

const { logOut } = await import('$lib/session');
const { loggingOut } = await import('./log-out.svelte');
const { toaster } = await import('$lib/toast.svelte');

beforeEach(() => {
	vi.clearAllMocks();
	loggingOut.cancel();
});

it('starts one log out however often it is pressed while one is under way', async () => {
	let finish: (value: null) => void = () => {};
	vi.mocked(logOut).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
	const first = loggingOut.start('1');
	expect(loggingOut.busy).toBe(true);
	// Another entry point's press, or an answer, finds one under way.
	await loggingOut.start('1');
	await loggingOut.confirm();
	expect(logOut).toHaveBeenCalledTimes(1);
	finish(null);
	await first;
	expect(loggingOut.busy).toBe(false);
});

it('keeps what logging out would delete until the user answers', async () => {
	vi.mocked(logOut).mockResolvedValueOnce({ unsent: 2, setAside: 0 });
	await loggingOut.start('1');
	expect(loggingOut.left).toEqual({ unsent: 2, setAside: 0 });
	loggingOut.cancel();
	expect(loggingOut.left).toBeNull();
	expect(logOut).toHaveBeenCalledWith('1', false);
});

it('logs the same account out anyway once the user says so', async () => {
	vi.mocked(logOut).mockResolvedValueOnce({ unsent: 2, setAside: 0 }).mockResolvedValueOnce(null);
	await loggingOut.start('7');
	await loggingOut.confirm();
	expect(logOut).toHaveBeenLastCalledWith('7', true);
	expect(loggingOut.left).toBeNull();
});

it('does nothing for no account', async () => {
	await loggingOut.start(undefined);
	expect(logOut).not.toHaveBeenCalled();
});

it('says so in a toast for as long as it is under way', async () => {
	let finish: (value: null) => void = () => {};
	vi.mocked(logOut).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
	const running = loggingOut.start('1');
	expect(toaster.current?.message).toBe('Logging out…');
	finish(null);
	await running;
	expect(toaster.current).toBeNull();
});
