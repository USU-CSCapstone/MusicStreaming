import { logOut, type Unsent } from '$lib/session';
import { toast } from '$lib/toast.svelte';

/** Longer than logging out waits on the server and the wipe, so the toast ends with it. */
const FEEDBACK_MS = 30_000;

/**
 * Logging out as a person does it: asked for, then, if plays or changes have not reached the
 * server, asked about before they are deleted. The app has one, `loggingOut`, which whatever
 * offers Log out starts and `LogOutDialog` (in the shell) draws the question of.
 */
export class LogOutFlow {
	/** Whether logging out is under way, so that a second press, from anywhere, does not start another. */
	busy = $state(false);
	/** What logging out would delete, once it found some: the user is being asked. */
	left = $state<Unsent | null>(null);

	/** The account being logged out, kept for the answer to the question. */
	#account: string | undefined;

	/** Logs `account` out, or sets `left` when that would delete what has not reached the server. */
	async start(account: string | undefined) {
		if (!account || this.busy) return;
		this.#account = account;
		await this.#run(false);
	}

	/** Logs out whatever has not reached the server, once the user has said so. */
	async confirm() {
		await this.#run(true);
	}

	/** Drops the question; nothing was logged out. */
	cancel() {
		this.left = null;
	}

	async #run(anyway: boolean) {
		if (!this.#account || this.busy) return;
		this.busy = true;
		const dismiss = toast('Logging out…', { duration: FEEDBACK_MS });
		try {
			this.left = await logOut(this.#account, anyway);
		} finally {
			dismiss();
			this.busy = false;
		}
	}
}

export const loggingOut = new LogOutFlow();
