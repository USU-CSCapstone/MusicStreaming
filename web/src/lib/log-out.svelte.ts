import { logOut, type Unsent } from '$lib/session';

/**
 * Logging out as a person does it: asked for, then, if plays or changes have not reached the
 * server, asked about before they are deleted. Every place that offers Log out owns one and
 * draws its `left` with `LogOutDialog`.
 */
export class LogOutFlow {
	/** Whether logging out is under way, so that a second press does not start another. */
	busy = $state(false);
	/** What logging out would delete, once it found some: the user is being asked. */
	left = $state<Unsent | null>(null);

	/** The account to log out, read when asked, as it may not be known when this is made. */
	readonly #account: () => string | undefined;

	constructor(account: () => string | undefined) {
		this.#account = account;
	}

	/** Logs out, or sets `left` when that would delete what has not reached the server. */
	async start() {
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
		const account = this.#account();
		if (!account || this.busy) return;
		this.busy = true;
		try {
			this.left = await logOut(account, anyway);
		} finally {
			this.busy = false;
		}
	}
}
