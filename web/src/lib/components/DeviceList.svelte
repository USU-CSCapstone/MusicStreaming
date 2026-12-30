<script lang="ts">
	import { ApiError, signOutMyDevice } from '$lib/api/client';
	import type { Device } from '$lib/api/types';
	import { connectivity } from '$lib/connectivity.svelte';
	import { controls } from '$lib/controls.svelte';
	import { playback } from '$lib/playback.svelte';
	import { realtime } from '$lib/realtime.svelte';
	import Icon from './Icon.svelte';

	// The account's devices, one list wherever it is shown: from the player, and in account
	// settings (`requirements/realtime.md` §1, `requirements/users.md` §4). For each, what
	// matters for choosing it: its name, its type, whether it is connected, and what it plays.
	// The whole of a row is the button that moves playback to it. How it stands is drawn as a mark
	// at the row's end and, from the player, said in words only in its title and to a screen reader;
	// settings, where there is room, shows the words. One not connected is shown, not hidden, so one
	// asleep is not hunted for. While this device is offline, nothing is shown as current (§6). This
	// device can take playback from elsewhere, and any other connected one can be chosen to move it
	// to (§3). Where `signOut` is set, as in account settings, each other device can be signed out
	// (`users.md` §4); the list then changes when the server sends the new one, never on the
	// request's answer.

	let { signOut = false }: { signOut?: boolean } = $props();
	const uid = $props.id();
	let signingOut = $state(false);
	let error = $state<string | null>(null);

	/** Signs `device` out; the list drops it when the server's new list arrives. */
	async function end(device: Device) {
		// One at a time; the button stays focusable while it goes.
		if (signingOut) return;
		signingOut = true;
		error = null;
		try {
			await signOutMyDevice(fetch, device.id);
		} catch (err) {
			error = err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
		} finally {
			signingOut = false;
		}
	}

	/** This device first, then those connected, each as the server orders them: last seen first. */
	const rank = (device: Device) =>
		device.id === playback.thisDevice ? 0 : device.connected ? 1 : 2;
	const devices = $derived([...playback.devices].sort((a, b) => rank(a) - rank(b)));
	const stale = $derived(connectivity.state !== 'online');
	/** The device holding playback, said aloud as playback moves, as the buttons here move it. */
	const holder = $derived(devices.find((device) => device.id === playback.state?.activeDeviceId));
	let list = $state<HTMLUListElement>();
	/**
	 * Whether there is playback elsewhere, playing or stopped, for this device to take: offline
	 * too, from where it was last heard of, and only of the library this device plays from.
	 */
	const takeable = $derived(controls.remote && controls.pickable);

	/** Whether playback can be moved to `device`: connected, not playing it, and with something to move. */
	function movable(device: Device): boolean {
		const state = playback.state;
		if (stale || !device.connected || device.id === playback.thisDevice) return false;
		return state?.itemId != null && device.id !== state.activeDeviceId;
	}

	type Standing = 'off' | 'moving' | 'playing' | 'paused' | 'idle';

	/**
	 * How `device` stands, which its row's mark and words both come from: not connected, about to
	 * play, playing or paused as the player bar shows it, what was just asked of it included, or
	 * connected and idle. While offline, as it was last heard of; this device is then not connected.
	 */
	function standing(device: Device): Standing {
		const state = playback.state;
		if (device.id === playback.thisDevice && stale) return 'off';
		if (!stale && device.id === playback.moving?.deviceId) return 'moving';
		if (device.id === state?.activeDeviceId)
			return (stale ? state.status === 'playing' : controls.playing) ? 'playing' : 'paused';
		return device.connected ? 'idle' : 'off';
	}

	/** What pressing `device`'s row does, as its button is named and its title says; null for nothing. */
	function action(device: Device): { label: string; tip: string; run: () => void } | null {
		if (device.id === playback.thisDevice && takeable)
			return {
				label: `Play here, on ${device.name}`,
				tip: 'Play on this device',
				run: () => void controls.playHere()
			};
		if (movable(device))
			return {
				label: `Play there, on ${device.name}`,
				tip: `Play on ${device.name}`,
				run: () => {
					if (!playback.moving) playback.transfer(device.id);
				}
			};
		return null;
	}

	/** How a device stands, in words: whether and what it is playing, or whether it is connected. */
	function words(how: Standing): string {
		if (how === 'off') return 'Not connected';
		if (how === 'moving') return 'Starting…';
		if (how === 'idle') return stale ? 'Was connected' : 'Connected';
		const said = stale ? `Was ${how}` : how === 'playing' ? 'Playing' : 'Paused';
		const track = controls.track;
		const title = track && controls.item === playback.state?.itemId ? track.title : null;
		return title ? `${said} · ${title}` : said;
	}

	/**
	 * A button gone once it has done its job leaves focus on the list, not lost to the page; one
	 * that never had focus leaves it where it is.
	 */
	function keepFocus(button: HTMLElement) {
		let focused = false;
		const check = () => (focused = document.activeElement === button);
		button.addEventListener('focus', check);
		// Not at once, since Chrome blurs a button as it goes, before the teardown below.
		button.addEventListener('blur', () => queueMicrotask(check));
		return () => {
			if (focused && document.activeElement === document.body) list?.focus();
		};
	}
</script>

{#snippet face(device: Device, how: Standing, said: string, playable: boolean)}
	<span class="icon" class:playing={how === 'playing' || how === 'paused'}>
		<Icon name={device.type} size={20} />
	</span>
	<span class="meta">
		<span class="name">{device.name}</span>
		<span id="{uid}-{device.id}" class="status muted" class:visually-hidden={!signOut}>{said}</span>
		{#if signOut && device.id === playback.thisDevice}
			<span id="{uid}-note" class="status muted">To sign out here, use Log out.</span>
		{/if}
	</span>
	<span class="marks" aria-hidden="true">
		{#if device.id === playback.thisDevice}<Icon name="here" size={16} />{/if}
		{#if how === 'moving'}
			<span class="spinner"></span>
		{:else if how === 'playing'}
			<span class="bars" class:still={stale}><i></i><i></i><i></i></span>
		{:else if how === 'paused'}
			<span class="current"><Icon name="pause" size={16} /></span>
		{:else}
			{#if how === 'off'}<Icon name="offline" size={16} />{/if}
			{#if playable}<span class="go"><Icon name="play" size={16} /></span>{/if}
		{/if}
	</span>
{/snippet}

{#if devices.length === 0}
	<p class="empty muted">
		{realtime.connected ? 'Loading…' : 'Your devices show once connected.'}
	</p>
{:else}
	<ul bind:this={list} aria-label="Devices" tabindex="-1">
		{#each devices as device (device.id)}
			{@const does = action(device)}
			{@const here = device.id === playback.thisDevice}
			{@const how = standing(device)}
			{@const said = `${here ? 'This device · ' : ''}${words(how)}`}
			<li class:off={how === 'off'}>
				{#if does}
					<!-- One move at a time; kept while it goes, so focus stays where it was. -->
					<button
						type="button"
						class="device"
						{@attach keepFocus}
						aria-label={does.label}
						aria-describedby="{uid}-{device.id}{signOut && here ? ` ${uid}-note` : ''}"
						aria-disabled={!here && playback.moving !== null}
						title={does.tip}
						onclick={does.run}
					>
						{@render face(device, how, said, true)}
					</button>
				{:else}
					<div class="device" title={signOut ? undefined : said}>
						{@render face(device, how, said, false)}
					</div>
				{/if}
				{#if signOut && !here}
					<button
						type="button"
						class="action"
						{@attach keepFocus}
						aria-label="Sign out {device.name}"
						aria-disabled={signingOut}
						onclick={() => end(device)}
					>
						Sign out
					</button>
				{/if}
			</li>
		{/each}
	</ul>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	<p class="visually-hidden" role="status">
		{holder
			? `Playback is on ${holder.id === playback.thisDevice ? 'this device' : holder.name}`
			: ''}
	</p>
{/if}

<style>
	.empty {
		margin: var(--space-4) 0 0;
	}

	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
		width: 100%;
	}

	li {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.device {
		display: flex;
		flex: 1;
		align-items: center;
		gap: var(--space-3);
		min-width: 0;
		min-height: 44px;
		padding: var(--space-1) var(--space-3) var(--space-1) var(--space-2);
		border: 0;
		border-radius: var(--radius-m);
		background: transparent;
		color: var(--text);
		font: inherit;
		text-align: left;
	}

	button.device {
		cursor: pointer;
	}

	button.device[aria-disabled='true'] {
		cursor: default;
	}

	.icon {
		display: grid;
		flex: none;
		place-items: center;
		width: 28px;
		color: var(--muted);
	}

	.icon.playing,
	.icon.playing + .meta .name,
	.current {
		color: var(--accent);
	}

	/* Not available, which its mark and its words say; only the icon fades, so the name stays readable. */
	.off .icon,
	.off .marks {
		opacity: 0.5;
	}

	.off .name {
		color: var(--muted);
		font-weight: 400;
	}

	.marks {
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--space-2);
		color: var(--muted);
	}

	.current {
		display: grid;
	}

	.go {
		display: grid;
		color: var(--text);
	}

	/* Where there is no pointing, what a press does shows all the time. */
	@media (hover: hover) {
		.go {
			opacity: 0;
		}

		button.device:hover .go,
		button.device:focus-visible .go {
			opacity: 1;
		}

		button.device:hover:not([aria-disabled='true']) {
			background: var(--surface-hover);
		}
	}

	/* Three bars that rise and fall while it plays there. */
	.bars {
		display: flex;
		align-items: flex-end;
		gap: 2px;
		width: 14px;
		height: 14px;
		color: var(--accent);
	}

	.bars i {
		flex: 1;
		height: 100%;
		border-radius: 1px;
		background: currentColor;
		transform: scaleY(0.4);
		transform-origin: 50% 100%;
		animation: rise 0.9s ease-in-out infinite alternate;
	}

	.bars i:nth-child(2) {
		animation-duration: 0.7s;
		animation-delay: -0.4s;
	}

	.bars i:nth-child(3) {
		animation-duration: 1.1s;
		animation-delay: -0.7s;
	}

	.bars.still {
		color: var(--muted);
	}

	.bars.still i {
		animation: none;
	}

	.spinner {
		width: 14px;
		height: 14px;
		border: 2px solid var(--wave-rest);
		border-top-color: var(--accent);
		border-radius: 50%;
		animation: turn 0.8s linear infinite;
	}

	/* Forced colours paint every background the page's colour, which would leave no bars. */
	@media (forced-colors: active) {
		.bars i {
			forced-color-adjust: none;
			background: CanvasText;
		}
	}

	@keyframes rise {
		to {
			transform: scaleY(1);
		}
	}

	@keyframes turn {
		to {
			rotate: 1turn;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.bars i {
			animation: none;
		}

		.bars i:nth-child(2) {
			transform: scaleY(0.9);
		}

		.spinner {
			animation-duration: 2.4s;
		}
	}

	.meta {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
	}

	.action {
		flex-shrink: 0;
		min-height: 32px;
		padding: 0 var(--space-3);
		border: 1px solid var(--accent);
		border-radius: 999px;
		background: transparent;
		color: var(--accent);
		font: inherit;
		font-size: 13px;
		font-weight: 600;
		cursor: pointer;
	}

	.error {
		margin: var(--space-2) 0 0;
		color: var(--danger);
	}

	.action:hover {
		background: var(--accent-soft);
	}

	.action[aria-disabled='true'] {
		background: transparent;
		opacity: 0.5;
		cursor: default;
	}

	.name {
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.status {
		font-size: 13px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
