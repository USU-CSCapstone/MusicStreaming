<script lang="ts">
	// The top bar's avatar, which opens the account's menu: who it is, Settings, Work offline and
	// Log out. A log out that would delete what has not reached the server asks first, in the
	// shell's dialog, which outlives the menu.
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { connectivity } from '$lib/connectivity.svelte';
	import { loggingOut } from '$lib/log-out.svelte';
	import { shortcuts } from '$lib/shortcuts.svelte';
	import Menu from '../menu/Menu.svelte';
	import MenuItem from '../menu/MenuItem.svelte';
	import Popover from '../menu/Popover.svelte';

	const me = $derived(page.data.me);
	const roles = { owner: 'Owner of this server', admin: 'Admin', user: 'User' };
	// Avatars are not served yet (`hasAvatar`), so every account shows its initial.
	const initial = $derived(me?.displayName.trim().charAt(0).toUpperCase() ?? '');

	let button = $state<HTMLButtonElement>();
	let open = $state(false);

	function endSession() {
		open = false;
		void loggingOut.start(me?.id);
	}
</script>

{#if me}
	<button
		bind:this={button}
		type="button"
		class="avatar"
		aria-label="Account: {me.displayName}"
		aria-haspopup="menu"
		aria-expanded={open}
		onclick={() => (open = !open)}
	>
		<span aria-hidden="true">{initial}</span>
	</button>
	{#if open && button}
		{#snippet who()}
			<div class="who">
				<div class="name">{me.displayName}</div>
				<div class="muted">{roles[me.role]}</div>
			</div>
		{/snippet}
		<Popover anchor={button} label="Account" onclose={() => (open = false)} header={who}>
			<Menu label="Account">
				<MenuItem icon="settings" href={resolve('/settings')} onselect={() => (open = false)}>
					Settings
				</MenuItem>
				<MenuItem
					kind="checkbox"
					icon="offline"
					checked={connectivity.workOffline}
					onselect={() => {
						connectivity.setWorkOffline(!connectivity.workOffline);
						open = false;
					}}>Work offline</MenuItem
				>
				<MenuItem
					icon="keyboard"
					onselect={() => {
						open = false;
						shortcuts.help = true;
					}}>Keyboard shortcuts</MenuItem
				>
				<hr />
				<MenuItem
					icon="logout"
					disabled={loggingOut.busy ? 'Logging out…' : undefined}
					onselect={endSession}>Log out</MenuItem
				>
			</Menu>
		</Popover>
	{/if}
{/if}

<style>
	.avatar {
		display: grid;
		place-items: center;
		width: 38px;
		height: 38px;
		border: 0;
		border-radius: 50%;
		background: var(--accent);
		color: var(--on-accent);
		font: inherit;
		font-weight: 700;
		cursor: pointer;
	}

	.avatar:focus-visible {
		outline: 2px solid var(--text);
		outline-offset: 2px;
	}

	.who {
		color: var(--text);
		font-size: 14px;
		font-weight: 400;
	}

	.name {
		font-weight: 600;
	}

	.who .muted {
		font-size: 12px;
	}

	hr {
		width: 100%;
		margin: var(--space-1) 0;
		border: 0;
		border-top: 1px solid var(--material-edge);
	}
</style>
