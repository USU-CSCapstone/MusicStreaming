<script lang="ts">
	// The open target's actions (`actionMenu`, `actionsFor`), beside what opened them, or on a
	// phone as a sheet headed by the target's artwork and name. Mounted once, in the shell, outside
	// what the phone's player makes inert.
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { actionMenu, type OpenMenu } from '$lib/actions/menu.svelte';
	import { type Action, actionsFor } from '$lib/actions/registry';
	import { addingOf, labelOf, type Target } from '$lib/actions/target';
	import type { ImageRef } from '$lib/api/types';
	import type { Shape } from '$lib/cards';
	import { artistName } from '$lib/format';
	import { viewport } from '$lib/viewport.svelte';
	import Artwork from '../Artwork.svelte';
	import DownloadButton from '../DownloadButton.svelte';
	import type { IconName } from '../Icon.svelte';
	import Menu from './Menu.svelte';
	import MenuItem from './MenuItem.svelte';
	import PlaylistPicker from './PlaylistPicker.svelte';
	import Popover from './Popover.svelte';

	/** The phone sheet's heading for a target. */
	type Head = {
		title: string;
		subtitle?: string;
		art?: { image: ImageRef | null; seed: string; icon?: IconName; shape?: Shape; hue?: number };
	};

	const libraryId = $derived(page.data.library?.id ?? '');

	// A menu belongs to the page it was opened on: going elsewhere, or Back (which may only close
	// the phone's player and leave the URL as it was), closes it.
	$effect(() => {
		void page.url.href;
		untrack(() => actionMenu.close());
	});
	$effect(() => {
		const back = () => actionMenu.close();
		addEventListener('popstate', back);
		return () => removeEventListener('popstate', back);
	});

	// The menu is the shared one's host: it closes with it, so none is left open for the next host.
	$effect(() => () => actionMenu.close());

	/** Closes `menu` if it is still the one open, not one opened since in its place. */
	function close(menu: OpenMenu) {
		if (actionMenu.current === menu) actionMenu.close();
	}

	/** Closes the menu, then does what was chosen. */
	function run(menu: OpenMenu, action: Action) {
		close(menu);
		void action.run?.();
	}

	/** What heads the phone's sheet: the target's name, and its artwork where it has one. */
	function headOf(target: Target): Head {
		switch (target.kind) {
			case 'track':
			case 'queued': {
				const { track } = target;
				return {
					title: track.title,
					subtitle: track.artists.map((a) => artistName(a.name)).join(', '),
					art: { image: track.album.image, seed: track.album.id }
				};
			}
			case 'card': {
				const { card } = target;
				return {
					title: card.title,
					subtitle: card.subtitle,
					art: {
						image: card.image,
						seed: card.id,
						icon: card.icon,
						shape: card.shape,
						hue: card.hue
					}
				};
			}
			case 'tracks': {
				const first = target.tracks[0];
				return {
					title: labelOf(target),
					art: first && { image: first.album.image, seed: first.album.id }
				};
			}
			case 'view':
				return { title: labelOf(target) };
		}
	}
</script>

{#if actionMenu.current}
	{#key actionMenu.current}
		{@const menu = actionMenu.current}
		{@const actions = actionsFor(menu.target, { fetch, libraryId, path: page.url.pathname })}
		{@const adding = addingOf(menu.target, fetch, libraryId)}
		{@const name = `Actions for ${adding.label}`}
		{@const head = headOf(menu.target)}
		{#snippet sheetHead()}
			<div class="head">
				{#if head.art}<span class="thumb"><Artwork {...head.art} size={48} /></span>{/if}
				<div class="names">
					<span class="title">{head.title}</span>
					{#if head.subtitle}<span class="subtitle muted">{head.subtitle}</span>{/if}
				</div>
			</div>
		{/snippet}
		<Popover
			anchor={menu.at}
			held={menu.held}
			label={name}
			onclose={() => close(menu)}
			header={viewport.phone ? sheetHead : undefined}
		>
			<Menu label={name}>
				{#each actions as action, i (i)}
					{#if i > 0 && action.group !== actions[i - 1].group}<hr />{/if}
					{#if action.pin}
						<DownloadButton
							as="item"
							kind={action.pin.kind}
							id={action.pin.id}
							library={libraryId}
							label={adding.label}
							onact={() => close(menu)}
						/>
					{:else if action.playlists}
						<PlaylistPicker what={action.playlists} {libraryId} ondone={() => close(menu)} />
					{:else}
						<MenuItem
							icon={action.icon}
							href={action.href}
							disabled={action.disabled}
							onselect={() => run(menu, action)}>{action.label}</MenuItem
						>
					{/if}
				{/each}
			</Menu>
		</Popover>
	{/key}
{/if}

<style>
	hr {
		width: 100%;
		margin: var(--space-1) 0;
		border: 0;
		border-top: 1px solid var(--material-edge);
	}

	.head {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding-bottom: var(--space-2);
		color: var(--text);
		font-size: 15px;
		font-weight: 600;
	}

	/* Artwork fills its box: this one is a thumbnail's. */
	.thumb {
		flex: none;
		width: 48px;
	}

	.names {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.title,
	.subtitle {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.subtitle {
		font-size: 13px;
		font-weight: 400;
	}
</style>
