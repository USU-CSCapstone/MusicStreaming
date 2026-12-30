<script lang="ts">
	import { type Snippet, untrack } from 'svelte';
	import { controls } from '$lib/controls.svelte';
	import { nowPlaying } from '$lib/now-playing.svelte';
	import { PANEL, RAIL, SIDEBAR, shell } from '$lib/shell.svelte';
	import { shortcuts } from '$lib/shortcuts.svelte';
	import { viewport } from '$lib/viewport.svelte';
	import LogOutDialog from '../LogOutDialog.svelte';
	import LyricsPanel from '../LyricsPanel.svelte';
	import ActionMenu from '../menu/ActionMenu.svelte';
	import MiniPlayer from '../player/MiniPlayer.svelte';
	import NowPlaying from '../player/NowPlaying.svelte';
	import PlayerBar from '../player/PlayerBar.svelte';
	import QueuePanel from '../QueuePanel.svelte';
	import ShortcutsDialog from '../ShortcutsDialog.svelte';
	import Toast from '../Toast.svelte';
	import Ambient from './Ambient.svelte';
	import Resizer from './Resizer.svelte';
	import Sidebar from './Sidebar.svelte';
	import TabBar from './TabBar.svelte';
	import TopBar from './TopBar.svelte';

	// The app's regions: the sidebar, the page and the right panel over a full-width player bar,
	// as floating frosted chrome, the page under a top bar; on a phone the page over the
	// mini-player and the tab bar, and the phone's player over both when it is open. The page is
	// `<main>`, the one thing that scrolls, and on a desktop it spans the whole window, under the
	// chrome, keeping its content to the room between the sidebar and the panel. A panel takes a
	// column of the grid and so narrows that room, except where the window is too narrow
	// (`shell.panelOverlays`): there it lies over the page. On a phone the queue and the lyrics
	// are tabs of the phone's player, not panels.
	let { children }: { children: Snippet } = $props();

	const playerOpen = $derived(viewport.phone && nowPlaying.open);

	// On a phone, a panel asked for (the queue to add a song to, say) opens the phone's player at
	// its tab instead.
	$effect(() => {
		const asked = shell.panel;
		if (!viewport.phone || !asked) return;
		untrack(() => {
			shell.close();
			nowPlaying.show(asked === 'lyrics' ? 'lyrics' : 'upNext');
		});
	});

	// A window that grows past a phone's has no phone's player, so its history entry goes.
	$effect(() => {
		if (!viewport.phone && nowPlaying.open) void nowPlaying.close();
	});

	/** The panel's width under the pointer while its edge is dragged. */
	let previewWidth = $state<number | null>(null);
	/** The sidebar's width under the pointer while its edge is dragged, snapped to the rail. */
	let previewSidebar = $state<number | null>(null);
	/** The player bar's height, which the page scrolls under on a desktop. */
	let playerHeight = $state(0);

	const panelWidth = $derived(previewWidth ?? shell.panelWidth);
	const panelTrack = $derived(shell.panel && !shell.panelOverlays ? panelWidth : 0);
	const rail = $derived(previewSidebar === null ? shell.railShown : previewSidebar === RAIL);
	const sidebarTrack = $derived(
		viewport.phone ? 0 : rail ? RAIL : (previewSidebar ?? shell.sidebarWidth)
	);
	// Where the window is short of wide the sidebar is the rail whatever its kept width, so
	// dragging its edge would change nothing to see.
	const sidebarResizes = $derived(viewport.size === 'wide');
	// Always three tracks, so a change of one is a change of length, never of the grid's shape.
	const columns = $derived(`${sidebarTrack}px minmax(0, 1fr) ${panelTrack}px`);

	// What the raised artwork, which is there while something plays, leaves clear: the sidebar runs
	// down to the player bar, as the panel on the right does, the artwork lying on its foot, and
	// ends its content above it (`--art-clearance`); the rail, only as tall as its content, ends
	// above it; and the page, where the artwork is wider than the sidebar and reaches under it,
	// ends its content above it. These read the drawn size, not a drag's, so they change once,
	// when the drag is over.
	const artOverhang = $derived(controls.track ? shell.artOverhang : 0);
	// What the page keeps clear of the chrome it runs under: the sidebar's drawn width and the open
	// panel's, which are the kept ones, so that dragging an edge does not lay the page out.
	const sidebarRoom = $derived(shell.railShown ? RAIL : shell.sidebarWidth);
	const panelRoom = $derived(shell.panel && !shell.panelOverlays ? shell.panelWidth : 0);
	const pageClearance = $derived(shell.artDrawn > sidebarRoom ? artOverhang : 0);

	/** Moves the panel's edge only: the page's rooms read the kept widths, so it lays out once, at the drop. */
	function preview(px: number) {
		previewWidth = px;
	}

	/** Moves the sidebar's edge only, as far as the rail or its limits. */
	function previewSide(px: number) {
		previewSidebar = shell.snapSidebar(px);
	}

	/** The drag is over: the width is kept, and the page lays out once at its new width. */
	function resizeSide(px: number) {
		shell.resizeSidebar(px);
		previewSidebar = null;
	}

	function resize(px: number) {
		shell.resizePanel(px);
		previewWidth = null;
	}
</script>

<svelte:window onkeydown={shortcuts.handle} />

<div class="shell" style:grid-template-columns={columns}>
	<Ambient />
	<div class="side">
		<!-- A phone has no sidebar, so it is not mounted there: its playlists would be read for no one. -->
		{#if !viewport.phone}
			<div
				class="sidebar chrome"
				class:rail
				style:margin-bottom={rail ? `${artOverhang}px` : null}
				style:--art-clearance={rail ? null : `${artOverhang}px`}
			>
				<Sidebar {rail} />
			</div>
		{/if}
		{#if sidebarResizes}
			<div class="side-edge">
				<Resizer
					label="Resize sidebar"
					value={previewSidebar ?? shell.sidebarWidth}
					min={RAIL}
					max={SIDEBAR.max}
					side="end"
					step={shell.stepSidebar}
					onpreview={previewSide}
					onresize={resizeSide}
				/>
			</div>
		{/if}
	</div>
	<div
		class="page"
		style:--player-height="{playerHeight}px"
		style:--sidebar-room="{viewport.phone ? 0 : sidebarRoom}px"
		style:--panel-room="{panelRoom}px"
		class:panel-open={shell.panel}
	>
		{#if !viewport.phone}<TopBar />{/if}
		<main inert={playerOpen} style:--art-room={pageClearance > 0 ? `${pageClearance}px` : null}>
			{@render children()}
		</main>
		<Toast />
	</div>
	<!-- Always mounted, so each panel sees itself close (the queue's placing ends with it). -->
	<div
		class="panel"
		class:open={shell.panel}
		class:chrome={shell.panel}
		class:overlay={shell.panel && shell.panelOverlays}
		style:--panel-width="{panelWidth}px"
	>
		{#if shell.panel && !viewport.phone}
			<div class="edge">
				<Resizer
					label="Resize panel"
					value={panelWidth}
					min={PANEL.min}
					max={PANEL.max}
					side="start"
					onpreview={preview}
					onresize={resize}
				/>
			</div>
		{/if}
		{#if !viewport.phone}
			<LyricsPanel />
			<QueuePanel />
		{/if}
	</div>
	<div class="player chrome" inert={playerOpen} bind:offsetHeight={playerHeight}>
		{#if viewport.phone}<MiniPlayer />{:else}<PlayerBar />{/if}
	</div>
	{#if playerOpen}
		<div class="now-playing"><NowPlaying /></div>
	{/if}
	<div class="tabs"><TabBar /></div>
	<!-- Outside what the phone's player makes inert, which would reach it in the top layer. -->
	<ActionMenu />
	<LogOutDialog />
	<ShortcutsDialog />
</div>

<style>
	.shell {
		--inset-top: max(var(--gap), env(safe-area-inset-top));
		--inset-right: max(var(--gap), env(safe-area-inset-right));
		--inset-bottom: max(var(--gap), env(safe-area-inset-bottom));
		--inset-left: max(var(--gap), env(safe-area-inset-left));
		position: relative;
		/* The ambient layer lies behind the chrome but in front of the page's background. */
		isolation: isolate;
		display: grid;
		grid-template-rows: minmax(0, 1fr) auto;
		grid-template-areas:
			'sidebar page panel'
			'player player player';
		row-gap: var(--gap);
		height: 100dvh;
		padding: var(--inset-top) var(--inset-right) var(--inset-bottom) var(--inset-left);
		/* A panel sliding in starts beyond the window's edge. */
		overflow: hidden;
	}

	.chrome {
		background: var(--material-chrome);
		border: 1px solid var(--material-edge);
		border-radius: var(--radius-l);
		box-shadow: var(--shadow);
	}

	/* Frosted over the page that runs under them. The panel's frost is a layer behind its content,
	   as a filter on the panel itself would make it the containing block of the fixed drag ghosts
	   inside it. */
	.sidebar.chrome {
		backdrop-filter: var(--chrome-filter);
		-webkit-backdrop-filter: var(--chrome-filter);
	}

	.panel.chrome::before {
		content: '';
		position: absolute;
		inset: 0;
		z-index: -1;
		border-radius: inherit;
		backdrop-filter: var(--chrome-filter);
		-webkit-backdrop-filter: var(--chrome-filter);
	}

	/* The edge a column is resized by is its own border coloured and drawn 3px strong, while its
	   resizer is pointed at, dragged (which keeps the pointer) or focused. An inset shadow, which
	   thins out round the corners, where a bar over the edge would run past them; it is a layer
	   over the column, as the panel's frost would blur one of the panel's own. Forced colours draw
	   no shadow, only the border. */
	.sidebar.chrome,
	.panel.chrome {
		--edge: transparent;
		--edge-strong: var(--accent);
	}

	.sidebar.chrome::after,
	.panel.chrome::after {
		content: '';
		position: absolute;
		inset: -1px;
		z-index: 1;
		border-radius: inherit;
		box-shadow: inset var(--edge-side) 0 0 var(--edge);
		pointer-events: none;
	}

	.sidebar.chrome {
		position: relative;
		--edge-side: -3px;
	}

	.panel.chrome {
		--edge-side: 3px;
	}

	.side:has(.side-edge :global(.resizer:is(:hover, :active, :focus-visible))) .sidebar {
		--edge: var(--edge-strong);
		border-inline-end-color: var(--edge-strong);
	}

	.panel:has(.edge :global(.resizer:is(:hover, :active, :focus-visible))) {
		--edge: var(--edge-strong);
		border-inline-start-color: var(--edge-strong);
	}

	@media (forced-colors: active) {
		.sidebar.chrome,
		.panel.chrome {
			--edge-strong: Highlight;
		}
	}

	.side {
		grid-area: sidebar;
		position: relative;
		/* Over the page, which runs under it; its empty foot (under the rail) is the page's. */
		z-index: var(--z-chrome);
		pointer-events: none;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}

	.sidebar,
	.side-edge {
		pointer-events: auto;
	}

	.sidebar {
		display: flex;
		flex-direction: column;
		flex: 1 1 0;
		min-height: 0;
		overflow: hidden;
	}

	/* The rail is only as tall as its content. */
	.sidebar.rail {
		flex: 0 1 auto;
	}

	/* The resizer sits in the gap between the sidebar and the page. */
	.side-edge {
		position: absolute;
		inset-block: 0;
		inset-inline-end: calc(var(--gap) / -2);
		z-index: 1;
	}

	/* The page spans the whole window, under the floating sidebar, panel and player bar, and what
	   it holds scrolls out from under them. Its content keeps to the room between the sidebar and
	   the panel (`--room-start`, `--room-end`, from the window's edges), and runs to the bar's
	   foot up the page (`--under-player`). */
	.page {
		--under-player: calc(var(--player-height) + var(--gap) + var(--inset-bottom));
		--room-start: calc(var(--inset-left) + var(--sidebar-room) + var(--gap));
		--room-end: calc(var(--inset-right) + var(--panel-room));
		grid-column: 1 / -1;
		grid-row: 1 / -1;
		margin: 0 calc(-1 * var(--inset-right)) calc(-1 * var(--inset-bottom))
			calc(-1 * var(--inset-left));
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: auto minmax(0, 1fr);
		min-width: 0;
		min-height: 0;
		overflow: hidden;
	}

	main {
		/* What is positioned inside the page stays inside what scrolls. Without this, a
		   visually hidden live region at the end of a long list sits that far down the
		   window, and the whole app scrolls past the end of the list. */
		position: relative;
		min-height: 0;
		overflow-y: auto;
		/* The bar covers the scrollport's foot: what scrolls into view (a focused row, a drag's
		   edge) stops above it. */
		scroll-padding-block-end: var(--under-player);
		/* What bleeds to the window's edges (a `Shelf`) takes these as its own padding. */
		--bleed-start: calc(var(--room-start) + var(--space-6));
		--bleed-end: calc(var(--room-end) + var(--space-6));
		/* Its end clears the player bar and, where it reaches under the sidebar, the raised artwork. */
		padding: var(--space-5) var(--bleed-end)
			calc(var(--under-player) + max(var(--space-6), var(--art-room, 0px))) var(--bleed-start);
	}

	/* Its scrollbar, at the window's edge, would lie under an open panel; the wheel and keys still scroll. */
	.page.panel-open main {
		scrollbar-width: none;
	}

	.panel {
		grid-area: panel;
		position: relative;
		z-index: var(--z-chrome);
		display: grid;
		min-width: 0;
		min-height: 0;
	}

	/* Opening slides the panel in once; switching to another panel keeps it where it is. */
	.panel.open {
		margin-inline-start: var(--gap);
		animation: slide-in 0.24s cubic-bezier(0.2, 0.8, 0.2, 1);
	}

	@media (prefers-reduced-motion: reduce) {
		.panel.open {
			animation: none;
		}
	}

	/* Too narrow to push the page: the panel lies over it, solid, as the page still scrolls under it. */
	.panel.overlay {
		position: absolute;
		grid-column: page / panel;
		inset-block: 0;
		inset-inline-end: 0;
		z-index: var(--z-panel);
		width: min(var(--panel-width), 100%);
		background: var(--chrome-solid);
	}

	.panel.overlay::before {
		display: none;
	}

	/* The resizer sits in the gap between the page and the panel. */
	.edge {
		position: absolute;
		inset-block: 0;
		inset-inline-start: calc(var(--gap) / -2);
		z-index: 1;
	}

	@keyframes slide-in {
		from {
			transform: translateX(calc(100% + 2 * var(--gap)));
		}
	}

	/* Frosted over the page that scrolls under it. The frost makes it a layer of its own, so it is
	   raised over the panels too: what stands out of it (the volume slider, the raised artwork)
	   lies over a panel that overlays the page. */
	.player {
		grid-area: player;
		position: relative;
		z-index: var(--z-player);
		backdrop-filter: var(--chrome-filter);
		-webkit-backdrop-filter: var(--chrome-filter);
	}

	.tabs {
		display: none;
	}

	/* Phone width: the page over the player and the tab bar, edge to edge; a panel covers the page. */
	@media (max-width: 767px) {
		.shell {
			grid-template-rows: minmax(0, 1fr) auto auto;
			grid-template-areas:
				'sidebar page panel'
				'player player player'
				'tabs tabs tabs';
			row-gap: 0;
			/* The tab bar pads for the bottom inset itself. */
			padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);
		}

		.chrome {
			border: 0;
			border-radius: 0;
			box-shadow: none;
		}

		.side {
			display: none;
		}

		/* Above the mini-player, which is not floating here. */
		.page {
			--under-player: 0px;
			--room-start: 0px;
			--room-end: 0px;
			grid-column: page;
			grid-row: page;
			grid-template-rows: minmax(0, 1fr);
			margin: 0;
		}

		main {
			--bleed-start: 0px;
			--bleed-end: 0px;
			padding: var(--space-4);
		}

		.panel.overlay {
			grid-column: 1 / -1;
			margin-inline-start: 0;
			width: 100%;
		}

		/* Nothing scrolls under the mini-player, and the phone's player lies over it. */
		.player {
			z-index: auto;
			border-top: 1px solid var(--material-edge);
			backdrop-filter: none;
			-webkit-backdrop-filter: none;
		}

		/* Over the page and the mini-player, under the toasts. A pull slides the player down inside
		   this, so the tab bar below stays over it. */
		.now-playing {
			grid-row: 1 / 3;
			grid-column: 1 / -1;
			z-index: var(--z-now-playing);
			min-height: 0;
			overflow: hidden;
		}

		.tabs {
			display: block;
			grid-area: tabs;
		}
	}
</style>
