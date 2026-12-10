<script lang="ts">
	// The list of the app's keyboard shortcuts, grouped, which "?" and the account menu open.
	// Mounted once, in the shell; it follows `shortcuts.help`.
	import { SHORTCUTS, shortcuts, type Shortcut } from '$lib/shortcuts.svelte';

	const GROUPS: Shortcut['group'][] = ['Playback', 'Search', 'Lists', 'General'];

	let dialog: HTMLDialogElement;

	$effect(() => {
		if (shortcuts.help) {
			if (!dialog.open) dialog.showModal();
		} else if (dialog.open) {
			// Closed by the dialog, so the browser hands focus back to what had it.
			dialog.close();
		}
	});
</script>

<dialog
	bind:this={dialog}
	aria-labelledby="shortcuts-title"
	onclose={() => (shortcuts.help = false)}
	onclick={(e) => {
		if (e.target === dialog) shortcuts.help = false;
	}}
>
	<div class="box">
		<h2 id="shortcuts-title">Keyboard shortcuts</h2>
		{#each GROUPS as group (group)}
			<section aria-label={group}>
				<h3>{group}</h3>
				<ul>
					{#each SHORTCUTS.filter((s) => s.group === group) as { keys, label } (label)}
						<li>
							<span>{label}</span>
							<span class="keys">
								{#each keys as key, i (i)}<kbd>{key}</kbd>{/each}
							</span>
						</li>
					{/each}
				</ul>
			</section>
		{/each}
		<button type="button" class="close" onclick={() => (shortcuts.help = false)}>Close</button>
	</div>
</dialog>

<style>
	dialog {
		width: min(560px, calc(100vw - 2 * var(--space-4)));
		max-height: calc(100dvh - 2 * var(--space-4));
		padding: 0;
		border: 1px solid var(--material-edge);
		border-radius: 24px;
		background: var(--material-overlay);
		-webkit-backdrop-filter: var(--overlay-filter);
		backdrop-filter: var(--overlay-filter);
		box-shadow: var(--shadow);
		color: var(--text);
	}

	dialog::backdrop {
		background: var(--material-scrim);
	}

	.box {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-5);
	}

	h2 {
		margin: 0;
		font-size: 18px;
	}

	h3 {
		margin: 0 0 var(--space-2);
		color: var(--muted);
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	ul {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-4);
		font-size: 14px;
	}

	.keys {
		display: flex;
		flex: none;
		gap: var(--space-1);
	}

	kbd {
		min-width: 24px;
		padding: 2px 6px;
		border: 1px solid var(--material-edge);
		border-radius: 6px;
		background: var(--material-content);
		font: inherit;
		font-size: 12px;
		text-align: center;
	}

	.close {
		align-self: flex-end;
		min-height: 40px;
		padding: 0 var(--space-4);
		border: 1px solid var(--material-edge);
		border-radius: 20px;
		background: transparent;
		color: inherit;
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}
</style>
