<script lang="ts">
	// What the menu specs open from its button: one of each kind of item in a popover, with a
	// dialog the popover hosts. It removes the popover when it is asked to close, as a host does.
	import Menu from './Menu.svelte';
	import MenuItem from './MenuItem.svelte';
	import Popover from './Popover.svelte';

	let {
		onclose = () => {},
		onselect = () => {}
	}: { onclose?: () => void; onselect?: (name: string) => void } = $props();

	let open = $state(false);
	let dialog = $state(false);
	let button = $state<HTMLButtonElement>();

	function close() {
		onclose();
		open = false;
	}
</script>

<button bind:this={button} type="button" onclick={() => (open = !open)}>Anchor</button>
{#if open && button}
	<Popover anchor={button} label="Fruit" onclose={close}>
		<Menu label="Fruit">
			<MenuItem onselect={() => onselect('Apple')}>Apple</MenuItem>
			<MenuItem kind="radio" checked onselect={() => onselect('Banana')}>Banana</MenuItem>
			<MenuItem kind="checkbox" checked onselect={() => onselect('Cherry')}>Cherry</MenuItem>
			<MenuItem href="/dates" onselect={() => onselect('Date')}>Date</MenuItem>
			<MenuItem href="/damsons" disabled="Out of season" onselect={() => onselect('Damson')}>
				Damson
			</MenuItem>
			<MenuItem disabled="Out of season" onselect={() => onselect('Elderberry')}>
				Elderberry
			</MenuItem>
			<MenuItem onselect={() => (dialog = true)}>Fig…</MenuItem>
		</Menu>
		{#snippet dialogs()}
			{#if dialog}
				<dialog aria-label="Fig" {@attach (d) => d.showModal()}>
					<button type="button" onclick={() => ((dialog = false), close())}>Done</button>
				</dialog>
			{/if}
		{/snippet}
	</Popover>
{/if}

<button type="button">After</button>
