// A dedicated worker served from another directory than the page, as the catalog worker is, for
// the specs of the listed libraries: it runs `unlist` on `{ user, library }` and answers once done.

import { unlist } from './image-cache';

onmessage = async ({ data: { user, library } }) => {
	await unlist(user, library);
	postMessage(null);
};
