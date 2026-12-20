<script lang="ts">
	// The one surface for a transient overlay: beside its anchor, or a sheet up from the bottom
	// of a phone. It is a native popover (`popover="auto"`), so it sits in the top layer, above
	// every panel and the player, and a press outside it dismisses it. Whoever opens it renders
	// it only while it is open and removes it in `onclose`. A sheet is the scrim itself, filling
	// the screen with its panel at the bottom, so a press on the scrim lands in the popover and
	// nothing beneath it is hit.
	import { tick, type Snippet } from 'svelte';
	import { viewport } from '$lib/viewport.svelte';
	import { placeBeside, type Box } from './placement';

	let {
		anchor,
		held = false,
		label,
		onclose,
		header,
		dialogs,
		children
	}: {
		/** What it sits beside: an element, or a point such as where a right-click landed. */
		anchor: Element | { x: number; y: number };
		/**
		 * Opened under a finger still down, as a long press opens a menu: the finger's lift, which
		 * the browser takes for a press outside, does not dismiss it.
		 */
		held?: boolean;
		/** Names the surface for assistive technology. */
		label: string;
		/** Escape, a press outside, the anchor scrolling away or focus leaving it asked for it to close. */
		onclose: () => void;
		/** Shown above the content. */
		header?: Snippet;
		/**
		 * Dialogs the content opens. They are rendered inside the popover's element, as a modal
		 * dialog opened anywhere else would close the popover; it stays until the host removes it.
		 */
		dialogs?: Snippet;
		children: Snippet;
	} = $props();

	const GAP = 4;

	let surface = $state<HTMLElement>();
	let shown = $state(false);
	// Unset until it is measured, so it is not seen before it is in place (but is focusable).
	let place = $state<{ left: number; top: number } | null>(null);

	const sheet = $derived(viewport.phone);

	/** Whether focus left of its own accord, and so is on its way somewhere the host must not undo. */
	let focusWent = false;
	/** Whether a pointer is down, whose press outside is for the native dismissal to deal with. */
	let pressing = false;

	/** Asks the host to close, once however many ways it is asked. */
	let asked = false;
	function close() {
		if (asked) return;
		asked = true;
		onclose();
	}

	// Once removed, the host has nothing left to be asked: the native `toggle` that follows would
	// reach into what it has torn down.
	$effect(() => () => {
		asked = true;
	});

	// Showing before the content is rendered lets it take focus, which needs a visible element.
	$effect(() => {
		if (!surface) return;
		const node = surface;
		// A click does not focus a button in every browser, which leaves `body` with focus.
		const active = document.activeElement as HTMLElement | null;
		const opener = active === document.body && anchor instanceof HTMLElement ? anchor : active;
		node.showPopover();
		shown = true;
		tick().then(() => {
			reposition();
			if (!surface?.contains(document.activeElement)) surface?.focus({ preventScroll: true });
		});
		return () => {
			// Focus goes back only if it has nowhere else: not when a click has put it elsewhere.
			const at = document.activeElement;
			const lost = !at || at === document.body || node.contains(at);
			if (!focusWent && lost && opener?.isConnected) opener.focus({ preventScroll: true });
		};
	});

	function box(): Box {
		if (!(anchor instanceof Element)) {
			return { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
		}
		return anchor.getBoundingClientRect();
	}

	function reposition() {
		if (!surface || sheet) return;
		// The layout size: the opening animation scales the box it is measured from.
		const { offsetWidth: width, offsetHeight: height } = surface;
		const gap = anchor instanceof Element ? GAP : 0;
		place = placeBeside(box(), { width, height }, { width: innerWidth, height: innerHeight }, gap);
	}

	// Content that changes size, as a menu moving from one step to the next does, is placed again.
	$effect(() => {
		if (!surface) return;
		void sheet;
		const resized = new ResizeObserver(reposition);
		resized.observe(surface);
		return () => resized.disconnect();
	});

	// What lies under a point anchor, read before this is drawn over it: a right-click's or a hold's
	// menu belongs to it as a ⋯'s belongs to its button. None found (the point off the page), any
	// scroll moves it.
	const under = anchor instanceof Element ? anchor : document.elementFromPoint(anchor.x, anchor.y);

	// A press outside dismisses it natively; this is the other way it goes: its place is lost when
	// what holds its anchor, or what lay under its point, scrolls. Another scroller (the lyrics
	// following the song) leaves it be. A sheet is not beside anything, so scrolling does not move it.
	$effect(() => {
		if (sheet) return;
		const away = (e: Event) => {
			const scrolled = e.target as Node;
			if (surface?.contains(scrolled) || surface?.querySelector('dialog[open]')) return;
			if (under && !scrolled.contains(under)) return;
			close();
		};
		addEventListener('scroll', away, true);
		addEventListener('resize', reposition);
		return () => {
			removeEventListener('scroll', away, true);
			removeEventListener('resize', reposition);
		};
	});

	// The lift of the finger that opened it light-dismisses it before any listener hears the
	// `pointerup`, since the press began outside a popover. Shown again in the same task, it is
	// never drawn closed, and the `toggle` that follows says it is open, so nothing closes. The
	// browser lets go of the focus it hid a frame or more later, on a busy device after the next
	// frame has drawn, so focus is put back at that frame and again when it is let go of.
	$effect(() => {
		if (!held) return;
		const lifted = (e: PointerEvent) => {
			// Only the finger that is holding; a second one lifting is a tap elsewhere.
			if (!e.isPrimary) return;
			forget();
			const node = surface;
			if (!node || asked || node.matches(':popover-open')) return;
			node.showPopover();
			const refocus = () => {
				if (!asked && node.matches(':popover-open') && !node.contains(document.activeElement))
					node.focus({ preventScroll: true });
			};
			requestAnimationFrame(refocus);
			// The browser letting go moves focus to nothing; focus the user moves has somewhere to go.
			node.addEventListener(
				'focusout',
				(e) => {
					if (e.relatedTarget === null) requestAnimationFrame(refocus);
				},
				{ once: true }
			);
		};
		const forget = () => {
			removeEventListener('pointerup', lifted, true);
			removeEventListener('pointercancel', forget, true);
		};
		addEventListener('pointerup', lifted, true);
		addEventListener('pointercancel', forget, true);
		return forget;
	});

	$effect(() => {
		const press = () => (pressing = true);
		const release = () => (pressing = false);
		addEventListener('pointerdown', press, true);
		addEventListener('pointerup', release, true);
		addEventListener('pointercancel', release, true);
		return () => {
			removeEventListener('pointerdown', press, true);
			removeEventListener('pointerup', release, true);
			removeEventListener('pointercancel', release, true);
		};
	});

	function onkeydown(e: KeyboardEvent) {
		// A dialog the content opened handles its own keys.
		const dialog = (e.target as Element).closest('dialog');
		if (dialog && surface?.contains(dialog)) return;
		if (e.key === 'Escape') {
			// The key has reached `window` by the time the popover closes of its own accord, where
			// it would also close a panel and clear a selection.
			e.preventDefault();
			e.stopPropagation();
			close();
		}
	}

	/**
	 * Focus moving to anything outside it, by Tab or a script, closes it. A press does that on its
	 * own, and then a press on its anchor would close it here and open it again with its click.
	 */
	function onfocusout(e: FocusEvent) {
		const to = e.relatedTarget as Node | null;
		if (!to || surface?.contains(to) || pressing) return;
		focusWent = true;
		close();
	}

	/** A press on the sheet's scrim, which is the popover itself, closes it. */
	function onclick(e: MouseEvent) {
		if (sheet && e.target === surface) close();
	}

	/** A press outside lets the native popover hide itself, which says so only afterwards. */
	function ontoggle(e: ToggleEvent) {
		if (e.newState === 'closed') close();
	}
</script>

{#snippet body()}
	{#if header}<div class="header">{@render header()}</div>{/if}
	{@render children()}
{/snippet}

<!-- The keys and focus are those of whatever is inside, which bubble here; the scrim is pressed. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	bind:this={surface}
	popover="auto"
	role="group"
	aria-label={label}
	tabindex="-1"
	class:sheet
	style:left={place && !sheet ? `${place.left}px` : undefined}
	style:top={place && !sheet ? `${place.top}px` : undefined}
	style:opacity={sheet || place ? undefined : 0}
	{onkeydown}
	{onfocusout}
	{onclick}
	{ontoggle}
>
	{#if shown}
		{#if sheet}
			<div class="panel">
				<span class="grabber" aria-hidden="true"></span>
				{@render body()}
			</div>
		{:else}
			{@render body()}
		{/if}
	{/if}
	{@render dialogs?.()}
</div>

<style>
	[popover] {
		position: fixed;
		inset: auto;
		margin: 0;
		display: flex;
		flex-direction: column;
		min-width: min(200px, calc(100vw - 16px));
		max-width: min(360px, calc(100vw - 16px));
		max-height: calc(100dvh - 16px);
		padding: var(--space-1);
		overflow: auto;
		border: 1px solid var(--material-edge);
		border-radius: var(--radius-m);
		background: var(--material-overlay);
		-webkit-backdrop-filter: var(--overlay-filter);
		backdrop-filter: var(--overlay-filter);
		box-shadow: var(--shadow);
		color: var(--text);
		text-align: left;
	}

	[popover]:focus-visible {
		outline: none;
	}

	/* The scrim: the whole screen, with the panel at its bottom. */
	[popover].sheet {
		inset: 0;
		justify-content: flex-end;
		width: 100%;
		height: 100%;
		min-width: 0;
		max-width: none;
		max-height: none;
		padding: 0;
		overflow: hidden;
		border: 0;
		border-radius: 0;
		background: var(--material-scrim);
		-webkit-backdrop-filter: none;
		backdrop-filter: none;
		box-shadow: none;
		touch-action: none;
		overscroll-behavior: contain;
	}

	.panel {
		display: flex;
		flex-direction: column;
		max-height: min(80dvh, calc(100dvh - 48px));
		padding: var(--space-2) var(--space-2) calc(var(--space-2) + env(safe-area-inset-bottom));
		overflow: auto;
		border-top: 1px solid var(--material-edge);
		border-radius: var(--radius-l) var(--radius-l) 0 0;
		background: var(--material-overlay);
		-webkit-backdrop-filter: var(--overlay-filter);
		backdrop-filter: var(--overlay-filter);
		box-shadow: var(--shadow);
		touch-action: pan-y;
		overscroll-behavior: contain;
	}

	.grabber {
		flex: none;
		align-self: center;
		width: 36px;
		height: 4px;
		margin: var(--space-1) 0 var(--space-2);
		border-radius: 2px;
		background: var(--muted);
		opacity: 0.5;
	}

	.header {
		padding: var(--space-2) var(--space-3) var(--space-1);
		color: var(--muted);
		font-size: 12px;
		font-weight: 600;
	}

	@media (prefers-reduced-motion: no-preference) {
		[popover]:popover-open {
			transition:
				opacity 0.12s ease-out,
				transform 0.12s ease-out;
		}

		.sheet:popover-open {
			transition: none;
		}

		.panel {
			transition: transform 0.18s ease-out;
		}

		@starting-style {
			[popover]:popover-open {
				opacity: 0;
				transform: scale(0.97);
			}

			.sheet:popover-open {
				opacity: 1;
				transform: none;
			}

			.panel {
				transform: translateY(100%);
			}
		}
	}
</style>
