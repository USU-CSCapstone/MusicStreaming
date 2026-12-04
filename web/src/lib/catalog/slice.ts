// How the catalog worker sizes the work it does between answering: the catch-up's apply, the index
// build, the reconcile and sweep of downloads, and the download engine's art recompute.

/**
 * How long one slice of an apply or of an index build should hold the worker, in milliseconds. A
 * read of another library waits for at most the slice under way, and a slice that overshoots is
 * followed by a smaller one.
 */
const SLICE_MS = 50;

/**
 * The size of the slice after one of `limit` that took `took` ms: the size that would take
 * `SLICE_MS`, at most twice `limit` and at most `max`, and at least 1.
 */
export const slice = (limit: number, took: number, max: number) =>
	Math.max(1, Math.min(max, limit * 2, took > 0 ? Math.floor((limit * SLICE_MS) / took) : max));
