class Stored<T> {
	#key: string;
	#value = $state() as T;

	constructor(key: string, fallback: T, parse: (raw: unknown) => T | undefined) {
		this.#key = key;
		this.#value = Stored.#read(key, parse) ?? fallback;
	}

	get value(): T {
		return this.#value;
	}

	set value(v: T) {
		this.#value = v;
		try {
			localStorage.setItem(this.#key, JSON.stringify(v));
		} catch {
			// Storage can be unavailable (private windows, blocked site data); the choice lasts the session.
		}
	}

	static #read<T>(key: string, parse: (raw: unknown) => T | undefined): T | undefined {
		try {
			const text = localStorage.getItem(key);
			return text === null ? undefined : parse(JSON.parse(text));
		} catch {
			return undefined;
		}
	}
}

/**
 * One reactive value kept in `localStorage` under `key` as JSON. It starts as what `parse` makes
 * of what is stored, or `fallback` when nothing is stored, the text is not JSON, `parse` returns
 * `undefined`, or storage is unavailable. Setting it writes it back; a failed write leaves it set
 * for the session.
 */
export function stored<T>(
	key: string,
	fallback: T,
	parse: (raw: unknown) => T | undefined
): { value: T } {
	return new Stored(key, fallback, parse);
}

/** A parser for `stored` that accepts a boolean. */
export function asBoolean(raw: unknown): boolean | undefined {
	return typeof raw === 'boolean' ? raw : undefined;
}

/** A parser for `stored` that accepts only the listed strings. */
export function oneOf<T extends string>(options: readonly T[]) {
	return (raw: unknown): T | undefined => options.find((option) => option === raw);
}
