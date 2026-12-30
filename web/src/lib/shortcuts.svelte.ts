// The app's keyboard shortcuts as data: one list that the window's one listener runs and the help
// dialog draws (`ShortcutsDialog`). Keys the lists, the palette and the phone's player already
// handle where they happen are listed without a `run`, so the help is complete.

import { controls } from './controls.svelte';
import { palette } from './search/palette.svelte';

export type Shortcut = {
	/**
	 * One press, as the help prints it: its modifiers, then its key. `Ctrl/Cmd` stands for either
	 * command key, `Space` for the space bar.
	 */
	keys: string[];
	label: string;
	group: 'Playback' | 'Search' | 'Lists' | 'General';
	/** What the key does. Absent, it is handled where it happens and listed for the help. */
	run?: () => void;
};

let help = $state(false);

export const SHORTCUTS: readonly Shortcut[] = [
	{ keys: ['Space'], label: 'Play or pause', group: 'Playback', run: () => controls.toggle() },
	{ keys: ['/'], label: 'Search the library', group: 'Search', run: () => palette.show() },
	{
		keys: ['Ctrl/Cmd', 'K'],
		label: 'Search the library, also while typing',
		group: 'Search',
		run: () => palette.show()
	},
	{ keys: ['↑ / ↓'], label: 'Move between results in the search', group: 'Search' },
	{ keys: ['Enter'], label: 'Open the search result', group: 'Search' },
	{ keys: ['Shift', 'Enter'], label: 'Play the search result', group: 'Search' },
	{ keys: ['Alt', 'Enter'], label: 'Queue the search result next', group: 'Search' },
	{ keys: ['↑ / ↓'], label: 'Move between songs', group: 'Lists' },
	{ keys: ['Shift', '↑ / ↓'], label: 'Extend the selection in a song list', group: 'Lists' },
	{ keys: ['Enter'], label: 'Play the song', group: 'Lists' },
	{ keys: ['Ctrl/Cmd', 'A'], label: 'Select every song in a song list', group: 'Lists' },
	{
		keys: ['Delete'],
		label: 'Remove the selected songs from a playlist, or the song from the queue',
		group: 'Lists'
	},
	{
		keys: ['Backspace'],
		label: 'Remove the same songs, on a keyboard with no Delete key',
		group: 'Lists'
	},
	{
		keys: ['Alt', '↑ / ↓'],
		label: 'Move the selected songs in a playlist, or the song in Up Next',
		group: 'Lists'
	},
	{ keys: ['Shift', 'F10'], label: 'Open the song’s menu', group: 'Lists' },
	{ keys: ['Menu'], label: 'Open the song’s menu, on a keyboard with a menu key', group: 'Lists' },
	{ keys: ['?'], label: 'Show the keyboard shortcuts', group: 'General', run: () => (help = true) },
	{
		keys: ['Escape'],
		label:
			'Close the menu, dialog, search, panel or phone player, cancel a drag, or let go of a selection',
		group: 'General'
	}
];

/** Where typing is: these keep the keys that would be typed. */
const FIELD = 'input, textarea, select, [contenteditable]';
/** Where Space already means something. */
const SPACE_IS_THEIRS = 'button, a, [role="slider"], [role^="menuitem"]';

/** Whether `e` is the press `keys` names. */
function pressed(keys: string[], e: KeyboardEvent): boolean {
	const key = keys[keys.length - 1];
	const command = keys.includes('Ctrl/Cmd');
	const shift = keys.includes('Shift');
	// Shift is ignored for a symbol typed with it, but a command with a letter is not Ctrl+Shift+K.
	const shiftOk = shift ? e.shiftKey : command ? !e.shiftKey : true;
	return (
		e.key.toLowerCase() === (key === 'Space' ? ' ' : key.toLowerCase()) &&
		(e.ctrlKey || e.metaKey) === command &&
		e.altKey === keys.includes('Alt') &&
		shiftOk
	);
}

/** The window's keys: runs the shortcut a press is, unless focus is where the key is something else's. */
export const shortcuts = {
	/** Whether the list of shortcuts is open. */
	get help(): boolean {
		return help;
	},
	set help(open: boolean) {
		help = open;
	},
	handle(e: KeyboardEvent): void {
		if (e.repeat || e.defaultPrevented) return;
		const target = e.target instanceof Element ? e.target : null;
		const command = e.ctrlKey || e.metaKey;
		if (!command && target?.closest(FIELD)) return;
		if (e.key === ' ' && target?.closest(SPACE_IS_THEIRS)) return;
		const found = SHORTCUTS.find((s) => s.run && pressed(s.keys, e));
		if (!found) return;
		e.preventDefault();
		found.run!();
	}
};
