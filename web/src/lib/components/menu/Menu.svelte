<script lang="ts">
	// A list of items that the arrow keys, Home, End and a typed letter move through; it holds
	// focus within itself, so each item is out of the Tab order. Items are `MenuItem`s. What a
	// selection does, including closing the menu, is the item's `onselect`. A dialog an item opens
	// may be rendered among the items, inside a popover holding the menu.
	import { tick, type Snippet } from 'svelte';

	let { label, children }: { label: string; children: Snippet } = $props();

	const TYPEAHEAD_MS = 700;

	let menu = $state<HTMLElement>();
	let typed = '';
	let typedAt = 0;

	const items = () => [...(menu?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];

	// Focus starts on the item that is on, or else the first, once the items are in place.
	$effect(() => {
		if (!menu) return;
		tick().then(() => {
			const all = items();
			(all.find((i) => i.getAttribute('aria-checked') === 'true') ?? all[0])?.focus({
				preventScroll: true
			});
		});
	});

	/**
	 * Focuses the first item, from the one with focus, whose text starts with what has been typed;
	 * the same letter typed again steps on through the items that start with it.
	 */
	function typeahead(key: string, all: HTMLElement[], at: number) {
		const now = Date.now();
		typed = now - typedAt > TYPEAHEAD_MS ? key : typed + key;
		typedAt = now;
		const word = typed.toLowerCase();
		const repeated = [...word].every((c) => c === word[0]);
		const prefix = repeated ? word[0] : word;
		const from = repeated ? at + 1 : Math.max(at, 0);
		const order = [...all.slice(from), ...all.slice(0, from)];
		order.find((i) => i.textContent?.trim().toLowerCase().startsWith(prefix))?.focus();
	}

	/**
	 * Keeps the browser's own menu off ours: Windows sends a `contextmenu` as the menu key lifts,
	 * to the focus, which the menu the key opened has by then. A dialog or text field inside the
	 * menu keeps the browser's menu (paste, spelling).
	 */
	function oncontextmenu(e: MouseEvent) {
		if ((e.target as Element).closest('dialog, input, textarea, [contenteditable]')) return;
		e.preventDefault();
	}

	function onkeydown(e: KeyboardEvent) {
		// A dialog an item opened handles its own keys, typing included.
		const dialog = (e.target as Element).closest('dialog');
		if (dialog && menu?.contains(dialog)) return;
		const all = items();
		const at = all.indexOf(document.activeElement as HTMLElement);
		const go = (i: number) => all[(i + all.length) % all.length]?.focus();
		if (e.key === ' ' || e.key === 'Enter') {
			// Selecting is the item's, and the window's shortcuts would otherwise take Space for play and pause.
			if (at < 0) return;
			e.stopPropagation();
			if (e.key === ' ' && all[at] instanceof HTMLAnchorElement) {
				e.preventDefault();
				all[at].click();
			}
			return;
		}
		if (e.key === 'ArrowDown') go(at + 1);
		else if (e.key === 'ArrowUp') go(at - 1);
		else if (e.key === 'Home') go(0);
		else if (e.key === 'End') go(all.length - 1);
		else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) typeahead(e.key, all, at);
		else return;
		e.preventDefault();
		e.stopPropagation();
	}
</script>

<div
	bind:this={menu}
	class="menu"
	role="menu"
	tabindex="-1"
	aria-label={label}
	{onkeydown}
	{oncontextmenu}
>
	{@render children()}
</div>

<style>
	.menu {
		display: flex;
		flex-direction: column;
	}

	.menu:focus-visible {
		outline: none;
	}
</style>
