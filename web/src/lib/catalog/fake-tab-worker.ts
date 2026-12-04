// A tab's end of the catalog's channel in a worker of its own, for the specs of a tab that closes
// without a word: it says `{ value }` of its stream on the channel `name`, and terminating it lets
// go of the lock it holds while it waits, as closing a tab does.

import { CatalogRouter } from './router';

let router: CatalogRouter | undefined;

onmessage = ({ data: { name, value } }) => {
	router ??= new CatalogRouter(name);
	router.stream(value);
};
