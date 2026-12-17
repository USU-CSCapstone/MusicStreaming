<script lang="ts">
	import type { Snippet } from 'svelte';
	import Icon from './Icon.svelte';

	// A panel beside the page, opened from the player: a title, a line under it, any controls at
	// the header's end, and what it shows. It fills the shell's panel column, which draws its
	// frame. Escape closes it, as does its Close button where it has one, and the player's button
	// that opened it.
	let {
		title,
		subtitle,
		onclose,
		closeButton = true,
		tools,
		children
	}: {
		title: string;
		subtitle?: string;
		onclose: () => void;
		/** Whether the header ends in a Close button. */
		closeButton?: boolean;
		/** Controls at the header's end, before Close: the queue's switcher. */
		tools?: Snippet;
		children: Snippet;
	} = $props();

	const id = $props.id();
	let panel: HTMLElement;
	/** What had focus as it opened, normally the player's button for it. */
	const opener = document.activeElement;

	/** Closes it, handing focus in it back to what opened it, as it is about to be removed. */
	function close() {
		if (panel.contains(document.activeElement) && opener instanceof HTMLElement) opener.focus();
		onclose();
	}

	/** Escape closes it, unless something in front of it, such as a dialog, has it. */
	function onkeydown(e: KeyboardEvent) {
		if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
		if (document.querySelector('dialog[open]')) return;
		close();
	}
</script>

<svelte:window {onkeydown} />

<aside bind:this={panel} class="panel" aria-labelledby={id}>
	<header>
		<div class="meta">
			<h2 {id}>{title}</h2>
			{#if subtitle}
				<p class="muted">{subtitle}</p>
			{/if}
		</div>
		{#if tools}
			<div class="tools">{@render tools()}</div>
		{/if}
		{#if closeButton}
			<button type="button" aria-label="Close {title.toLowerCase()}" onclick={close}>
				<Icon name="close" size={18} />
			</button>
		{/if}
	</header>
	<div class="body">
		{@render children()}
	</div>
</aside>

<style>
	.panel {
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
	}

	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		/* As much above as below, so the title sits in the middle of its band. */
		padding: var(--space-3) var(--space-4) var(--space-3) var(--space-5);
		border-bottom: 1px solid var(--line);
	}

	.meta {
		min-width: 0;
	}

	/* At the header's end, before Close, taking what the title leaves. */
	.tools {
		display: flex;
		flex: 1;
		align-items: center;
		justify-content: flex-end;
		min-width: 0;
		min-height: 32px;
	}

	h2 {
		font-size: 18px;
	}

	.meta p {
		margin: 2px 0 0;
		font-size: 13px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	header button {
		display: grid;
		place-items: center;
		width: 32px;
		height: 32px;
		border: 0;
		border-radius: 50%;
		background: transparent;
		color: var(--muted);
		cursor: pointer;
		flex-shrink: 0;
	}

	header button:hover {
		background: var(--fill-hover);
		color: var(--text);
	}

	/* `--panel-gutter` is the body's inline padding, for what reaches into it. */
	.body {
		--panel-gutter: var(--space-5);
		flex: 1;
		overflow-y: auto;
		padding: var(--space-4) var(--panel-gutter) var(--space-6);
	}
</style>
