import type { SearchResponse } from '$lib/api/types';

/** How long typing must pause before a query is asked. */
const DEBOUNCE_MS = 150;

/**
 * The latest results of a query typed as the user goes, for a surface with no page of its own to
 * load them. Setting `query` asks `run` once typing pauses; an answer to an older query is dropped
 * so a slow one never replaces a newer one, and an empty query clears at once.
 */
export class QuickSearch {
	#run: (query: string) => Promise<SearchResponse>;
	#delayMs: number;
	#query = $state('');
	#results = $state<SearchResponse | null>(null);
	#busy = $state(false);
	#timer: ReturnType<typeof setTimeout> | undefined;
	/** Which ask the next answer must belong to. */
	#latest = 0;

	constructor(run: (query: string) => Promise<SearchResponse>, delayMs = DEBOUNCE_MS) {
		this.#run = run;
		this.#delayMs = delayMs;
	}

	get query() {
		return this.#query;
	}

	set query(query: string) {
		this.#query = query;
		clearTimeout(this.#timer);
		const latest = ++this.#latest;
		if (!query.trim()) {
			this.#results = null;
			this.#busy = false;
			return;
		}
		this.#busy = true;
		this.#timer = setTimeout(() => void this.#ask(query.trim(), latest), this.#delayMs);
	}

	/** The results of the latest query that has been answered, or none. */
	get results() {
		return this.#results;
	}

	/** Whether the latest query is waiting to be asked or has not been answered yet. */
	get busy() {
		return this.#busy;
	}

	async #ask(query: string, ask: number) {
		let results: SearchResponse | null = null;
		try {
			results = await this.#run(query);
		} catch {
			// A search that failed shows nothing rather than another query's results.
		}
		if (ask !== this.#latest) return;
		this.#results = results;
		this.#busy = false;
	}
}
