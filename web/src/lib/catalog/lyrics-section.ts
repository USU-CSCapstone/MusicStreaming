// Which query is a search's lyrics section, which the page and the catalog worker both need to
// know: the page so as not to hand it to a device in place of a server that is only slow, and the
// worker so as not to build the names' search index for it, which it does not read.

/** Whether the query `name` with `params` is a search's lyrics section (`design/search.md` §2.6). */
export const lyricsSection = (name: string, params: object) =>
	name === 'searchSection' && (params as { section?: string }).section === 'lyrics';
