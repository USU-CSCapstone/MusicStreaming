// What the page sends the server and what the server made of it, read off a page's requests and
// the server's API, for the tests that check what a page starts and edits.

import type { Page } from '@playwright/test';
import type { PlayReport, RealtimeClientMessage, SentEdit, StartQueue } from '../src/lib/api/types';
import type { Server } from './server';

type Progress = Extract<RealtimeClientMessage, { type: 'progress' }>['report'];

/**
 * Records what the page sends from now on: queue starts and edits as posted, plays, restores, and
 * the progress reports on the realtime connection.
 */
export function observe(page: Page) {
	const sent = {
		starts: [] as StartQueue[],
		edits: [] as SentEdit[],
		plays: [] as PlayReport[],
		restores: [] as string[],
		reports: [] as Progress[]
	};
	page.on('request', (request) => {
		if (request.method() !== 'POST') return;
		const path = new URL(request.url()).pathname.replace('/api/v1', '');
		if (path === '/me/queue') sent.starts.push(request.postDataJSON());
		else if (path === '/me/queue/edits') sent.edits.push(request.postDataJSON().edit);
		else if (path === '/me/plays') sent.plays.push(...request.postDataJSON().items);
		else if (path.startsWith('/me/queues/')) sent.restores.push(path.split('/')[3]);
	});
	page.on('websocket', (socket) =>
		socket.on('framesent', ({ payload }) => {
			const message = JSON.parse(String(payload));
			if (message.type === 'progress') sent.reports.push(message.report);
		})
	);
	return sent;
}

/**
 * Each queue start `sent` posted, once, in the order first sent. A page reloaded before its
 * sender heard that a start was taken sends it again, with the same `queueId`, which the server
 * applies once.
 */
export const distinctStarts = (sent: { starts: StartQueue[] }) => [
	...new Map(sent.starts.map((start) => [start.queueId, start])).values()
];

/** The ID of the account's active queue, or null before it has one. */
export const activeQueue = (server: Server) =>
	server.api('/me/queue').then(
		(q) => q.queueId as string,
		() => null
	);
