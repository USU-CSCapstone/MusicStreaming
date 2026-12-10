<script lang="ts">
	/**
	 * An account's disc. Avatars are not served yet (`hasAvatar`), so every account shows the
	 * initial of `name`. Only drawn: whatever holds it names the account.
	 */
	let {
		name,
		size,
		tone = 'accent'
	}: {
		name: string;
		/** Its width and height, in pixels. */
		size: number;
		/** The accent's fill, or a quiet one for a list of accounts. */
		tone?: 'accent' | 'quiet';
	} = $props();

	const initial = $derived(name.trim().charAt(0).toUpperCase());
</script>

<span class="avatar {tone}" style:--size="{size}px" aria-hidden="true">{initial}</span>

<style>
	.avatar {
		display: grid;
		flex: none;
		place-items: center;
		width: var(--size);
		height: var(--size);
		border-radius: 50%;
		font-size: calc(var(--size) * 0.45);
		font-weight: 700;
	}

	.accent {
		background: var(--accent);
		color: var(--on-accent);
	}

	.quiet {
		background: var(--fill-hover);
		color: var(--text);
	}
</style>
