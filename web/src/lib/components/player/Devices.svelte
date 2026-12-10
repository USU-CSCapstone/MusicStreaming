<script lang="ts">
	// The Devices button and the popover it opens: the account's devices, with where playback is
	// and where it can be moved to. A popover beside the button, a sheet on a phone, so the page,
	// the queue panel and the lyrics stay as they are. The bar draws it small, the phone's player
	// large.
	import { connectivity } from '$lib/connectivity.svelte';
	import { playback } from '$lib/playback.svelte';
	import { viewport } from '$lib/viewport.svelte';
	import DeviceList from '../DeviceList.svelte';
	import Icon from '../Icon.svelte';
	import Popover from '../menu/Popover.svelte';

	let { variant }: { variant: 'bar' | 'player' } = $props();

	let button = $state<HTMLButtonElement>();
	let open = $state(false);

	const label = $derived(
		playback.elsewhere ? `Devices, playing on ${playback.deviceName}` : 'Devices'
	);
</script>

<!-- Marked while another device plays, where the music can be taken back from. -->
<button
	bind:this={button}
	type="button"
	class={variant}
	class:on={open}
	class:elsewhere={playback.elsewhere}
	aria-label={label}
	title={label}
	aria-expanded={open}
	onclick={() => (open = !open)}
>
	<Icon name="devices" size={variant === 'bar' ? 18 : 22} />
</button>

{#if open && button}
	{#snippet stale()}
		{connectivity.label}, so this may be out of date
	{/snippet}
	<Popover
		anchor={button}
		label="Devices"
		onclose={() => (open = false)}
		header={connectivity.state !== 'online' ? stale : undefined}
	>
		<div class="list" class:phone={viewport.phone}>
			<DeviceList />
		</div>
	</Popover>
{/if}

<style>
	button {
		display: grid;
		flex: none;
		place-items: center;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		cursor: pointer;
	}

	.bar {
		width: 34px;
		height: 34px;
	}

	.player {
		width: 44px;
		height: 44px;
	}

	.bar:hover {
		color: var(--text);
		background: var(--surface-hover);
	}

	.on {
		color: var(--accent);
		background: var(--accent-soft);
	}

	.elsewhere {
		position: relative;
		color: var(--accent);
	}

	.elsewhere::after {
		content: '';
		position: absolute;
		bottom: 1px;
		left: 50%;
		width: 4px;
		height: 4px;
		border-radius: 50%;
		background: var(--accent);
		transform: translateX(-50%);
	}

	.player.elsewhere::after {
		bottom: 4px;
	}

	/* The rows sit in from the popover's edge as the menus' items do, with room above and below. */
	.list {
		width: 344px;
		max-width: 100%;
		padding: var(--space-1) var(--space-2);
	}

	/* The phone's sheet pads its content itself. */
	.list.phone {
		width: 100%;
		padding: 0;
	}
</style>
