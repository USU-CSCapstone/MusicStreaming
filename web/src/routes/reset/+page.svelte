<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { API, ApiError, checkPasswordReset, redeemPasswordReset } from '$lib/api/client';
	import type { User } from '$lib/api/types';
	import { catalog } from '$lib/catalog/client.svelte';
	import AuthForm from '$lib/components/AuthForm.svelte';
	import { connectivity } from '$lib/connectivity.svelte';
	import { owner } from '$lib/last-known';
	import { sender } from '$lib/sync/sender';

	const INVALID = 'This link is no longer valid.';
	/** How long the log is waited for to send what it holds, as at log out. */
	const SEND_WAIT_MS = 3000;

	// The code is in the fragment, which no request carries; it leaves the address bar at once, so
	// it is not kept in the browser's history or seen on screen. SvelteKit's state stays as it was.
	const code = location.hash.slice(1);
	history.replaceState(history.state, '', location.pathname + location.search);

	let password = $state('');
	let again = $state('');
	/** The ID of the account signed in here, where the link is that account's own. */
	let mine: string | undefined;
	/** Whether the person was told what has not reached the server, and pressed again. */
	let anyway = false;

	/**
	 * What shows instead of the form, or the account's username where the form shows. Someone signed
	 * in as another account is asked to sign out first and nothing else is done, so their session
	 * and device are left as they are; the link's own account redeems it in place. `/me` is fetched
	 * as it is, as the client's `getMe` would wipe the device on a `401`.
	 */
	async function look(): Promise<{ message: string } | { username: string }> {
		const response = await fetch(`${API}/me`);
		const me: User | null = response.ok ? await response.json() : null;
		const signOutFirst = {
			message: `You're signed in${me ? ` as ${me.displayName}` : ''}. Sign out first to use this link.`
		};
		// The code left the address bar as the page opened, so a reload, or a tab the browser
		// reopened, has none; the link the person was sent still has it.
		if (!code)
			return response.status === 401
				? { message: 'Open the reset link you were sent again to continue.' }
				: signOutFirst;
		// Opening the link is the choice to reach the server, and this page has no switch for it.
		const offline = connectivity.workOffline;
		if (offline) connectivity.setWorkOffline(false);
		let found;
		try {
			found = await checkPasswordReset(fetch, code);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) return { message: INVALID };
			throw e;
		}
		if (response.status === 401) return found;
		if (me?.username !== found.username) {
			if (offline) connectivity.setWorkOffline(true);
			return signOutFirst;
		}
		mine = me.id;
		return found;
	}
	const found = look();

	/**
	 * Sets the new password and sends the person to log in with it; this signs no one in. Where the
	 * link is the signed-in account's own, what the log holds is sent first, and the person is told
	 * of what did not reach the server before it is lost, as at log out. The redemption ends this
	 * device's session for a changed password, so the page signs the device out as that does,
	 * keeping its downloads, before the login page's own check would, with a reload that loses the
	 * notice that the password was changed.
	 */
	async function change() {
		if (password !== again) throw new Error('The passwords do not match.');
		if (mine && !anyway) {
			// The log is only this account's to send on a device kept for it.
			if (owner() === mine) sender.start(mine);
			await Promise.race([sender.flush(), new Promise((done) => setTimeout(done, SEND_WAIT_MS))]);
			const aside = (await sender.setAside()).length;
			const unsent = (await sender.pending()) + aside;
			if (unsent > 0) {
				anyway = true;
				throw new Error(
					`${unsent} plays and changes haven't reached the server${aside ? `, ${aside} of them set aside` : ''}. Press Change password again to change it anyway.`
				);
			}
		}
		try {
			await redeemPasswordReset(fetch, { code, password });
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) throw new Error(INVALID, { cause: e });
			throw e;
		}
		if (mine) await catalog.signOut(false, 'credentials_changed');
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() plus a query string
		await goto(`${resolve('/login')}?reset=1`);
	}
</script>

<svelte:head>
	<title>Reset password · Jewelcase</title>
</svelte:head>

{#await found}
	<p class="message" role="status">Checking the link…</p>
{:then found}
	{#if 'message' in found}
		<p class="message">{found.message}</p>
	{:else}
		<AuthForm
			title="Choose a new password"
			submit="Change password"
			busyLabel="Changing password…"
			action={change}
		>
			<p class="muted">For the account <strong>{found.username}</strong>.</p>
			<label>
				New password
				<input type="password" bind:value={password} required autocomplete="new-password" />
			</label>
			<label>
				New password again
				<input type="password" bind:value={again} required autocomplete="new-password" />
			</label>
		</AuthForm>
	{/if}
{:catch error}
	<p class="message" role="alert">
		{error instanceof ApiError
			? error.message
			: 'The server can’t be reached. Try again in a moment.'}
	</p>
{/await}

<style>
	.message {
		max-width: 380px;
		margin: 20vh auto 0;
		padding: 0 var(--space-4);
		text-align: center;
	}
</style>
