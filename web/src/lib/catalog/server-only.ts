// What a device answers without finding what the server finds, which the page and the catalog
// worker both need to know: the page so as not to take the device's answer for the server's, and
// the worker so as not to build a search index for it.

/**
 * Whether the query `name` with `params` is one only the server finds anything for: a search's
 * lyrics section, which a device answers empty (`design/search.md` §2.6).
 */
export const onlyOnServer = (name: string, params: object) =>
	name === 'searchSection' && (params as { section?: string }).section === 'lyrics';
