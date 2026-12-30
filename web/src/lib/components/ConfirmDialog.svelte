<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		title,
		confirmLabel,
		danger = false,
		password = false,
		action,
		onclose,
		children
	}: {
		title: string;
		confirmLabel: string;
		/** Styles the confirm button as destructive. */
		danger?: boolean;
		/** Asks for the actor's own password, which `action` receives. */
		password?: boolean;
		/** What confirming does; a throw keeps the dialog open and shows its message. */
		action: (password: string) => Promise<void>;
		/** Called when the dialog is cancelled, and after `action` succeeds: the caller removes it. */
		onclose: () => void;
		children?: Snippet;
	} = $props();

	let dialog: HTMLDialogElement;
	let typed = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);
	const uid = $props.id();
	const titleId = `confirm-${uid}`;

	$effect(() => {
		dialog.showModal();
		return () => dialog.close();
	});

	// Closed here, before the caller removes it, so that the browser hands focus back to whatever
	// had it when the dialog opened: once the element is gone it no longer can.
	function close() {
		dialog.close();
		onclose();
	}

	async function confirm(e: SubmitEvent) {
		e.preventDefault();
		busy = true;
		error = null;
		try {
			await action(typed);
			close();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Something went wrong. Try again.';
		} finally {
			busy = false;
		}
	}
</script>

<dialog
	bind:this={dialog}
	aria-labelledby={titleId}
	oncancel={(e) => {
		e.preventDefault();
		if (!busy) close();
	}}
>
	<form onsubmit={confirm}>
		<h2 id={titleId}>{title}</h2>
		{@render children?.()}
		{#if password}
			<label class="password">
				Your password
				<input
					type="password"
					autocomplete="current-password"
					required
					bind:value={typed}
					disabled={busy}
				/>
			</label>
		{/if}
		{#if error}<p class="error" role="alert">{error}</p>{/if}
		<div class="actions">
			<button type="button" class="cancel" disabled={busy} onclick={close}>Cancel</button>
			<button type="submit" class:danger disabled={busy}>{confirmLabel}</button>
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(440px, calc(100vw - 32px));
		max-height: calc(100dvh - 32px);
		padding: 0;
		border: 1px solid var(--line);
		border-radius: var(--radius-l);
		background: var(--overlay-solid);
		color: var(--text);
		box-shadow: 0 20px 60px var(--shadow-colour);
	}

	dialog::backdrop {
		background: var(--material-scrim);
	}

	form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-5);
	}

	h2 {
		margin: 0;
		font-size: 18px;
	}

	form :global(p) {
		margin: 0;
	}

	.password {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	input {
		height: 40px;
		padding: 0 var(--space-3);
		border: 1px solid var(--line);
		border-radius: var(--radius-m);
		background: var(--overlay-solid);
		color: var(--text);
		font: inherit;
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: var(--space-3);
	}

	button {
		min-height: 40px;
		padding: 0 var(--space-4);
		/* Transparent, so forced colours draw the button's edge. */
		border: 1px solid transparent;
		border-radius: 20px;
		background: var(--accent);
		color: var(--on-accent);
		font-weight: 600;
		cursor: pointer;
	}

	.cancel {
		background: var(--fill);
		color: inherit;
	}

	.danger {
		background: var(--danger);
		color: var(--on-accent);
	}

	button:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.error {
		color: var(--danger);
	}
</style>
