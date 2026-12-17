import { stored } from './stored.svelte';
import { viewport } from './viewport.svelte';

/** The panels that open beside the page, one at a time. */
export type PanelName = 'queue' | 'lyrics' | 'devices';

type Range = { min: number; max: number; start: number };

/** The width of the sidebar when it shows only icons. */
export const RAIL = 56;
/** A sidebar dragged narrower than this becomes the rail. */
const RAIL_BELOW = 130;
export const SIDEBAR: Range = { min: 190, max: 420, start: 248 };
export const PANEL: Range = { min: 290, max: 600, start: 360 };
export const ART: Range = { min: 96, max: 340, start: 172 };
/** The player bar's height, and the side of the artwork when it is shrunk into the bar. */
export const PLAYER_HEIGHT = 64;
export const ART_THUMB = 48;
/** The artwork dragged smaller than this collapses into the bar. */
const ART_COLLAPSE_BELOW = 72;

const clamp = (px: number, { min, max }: Range) => Math.min(max, Math.max(min, Math.round(px)));

/** A size that collapses to `collapsed` when dragged under `below`, and otherwise stays within `range`. */
type Collapsible = { collapsed: number; below: number; range: Range };
const SIDEBAR_SNAP: Collapsible = { collapsed: RAIL, below: RAIL_BELOW, range: SIDEBAR };
const ART_SNAP: Collapsible = { collapsed: ART_THUMB, below: ART_COLLAPSE_BELOW, range: ART };

/** The size a drag to `px` takes: collapsed below the threshold, else within the range. */
const snap = ({ collapsed, below, range }: Collapsible, px: number) =>
	px < below ? collapsed : clamp(px, range);

/** The size a key step of `delta` px leads to, stepping across the gap between collapsed and the least size. */
function step({ collapsed, range }: Collapsible, px: number, delta: number): number {
	if (px === collapsed && delta > 0) return range.min;
	if (px === range.min && delta < 0) return collapsed;
	return px + delta;
}

/** Reads a stored size, clamped, so a value written by another version cannot break the layout. */
const sizeOf = (range: Range) => (raw: unknown) =>
	typeof raw === 'number' && Number.isFinite(raw) ? clamp(raw, range) : undefined;

const flag = (raw: unknown) => (typeof raw === 'boolean' ? raw : undefined);

const sidebarWidth = stored('jewelcase.shell.sidebar', SIDEBAR.start, (raw) =>
	raw === RAIL ? RAIL : sizeOf(SIDEBAR)(raw)
);
const panelWidth = stored('jewelcase.shell.panel', PANEL.start, sizeOf(PANEL));
const artSize = stored('jewelcase.shell.art', ART.start, sizeOf(ART));
const artExpanded = stored('jewelcase.shell.artExpanded', true, flag);
const playlistsOpen = stored('jewelcase.shell.playlists', true, flag);

let panel = $state<PanelName | null>(null);
/** The widest the player bar can hold the raised artwork, once it is on the page. */
let artLimit = $state<number | null>(null);

/**
 * How the user has arranged the shell: the open panel (one at a time), and the sizes and
 * toggles kept in this browser. The `resize*` setters clamp and are the only writers of the
 * stored sizes, so a drag that previews elsewhere writes storage once, when it is committed.
 * A window too narrow for the stored arrangement changes what is shown (`railShown`,
 * `panelOverlays`), never what is stored.
 */
export const shell = {
	get sidebarWidth(): number {
		return sidebarWidth.value;
	},
	/** Whether the sidebar is kept as the icon rail. */
	get rail(): boolean {
		return sidebarWidth.value === RAIL;
	},
	/** Whether the sidebar is drawn as the rail: the kept rail, or a window short of `wide`. */
	get railShown(): boolean {
		return this.rail || viewport.size !== 'wide';
	},
	/** The width a key step of `delta` px leads to: from the narrowest sidebar to the rail and back. */
	stepSidebar(px: number, delta: number): number {
		return step(SIDEBAR_SNAP, px, delta);
	},
	/** The width a sidebar dragged to `px` takes: below 130px the rail, else within its limits. */
	snapSidebar(px: number): number {
		return snap(SIDEBAR_SNAP, px);
	},
	/** Sets the sidebar's width, snapped as a drag's preview is. */
	resizeSidebar(px: number) {
		sidebarWidth.value = this.snapSidebar(px);
	},

	get panel(): PanelName | null {
		return panel;
	},
	/** Whether the open panel covers the page instead of pushing it. */
	get panelOverlays(): boolean {
		return viewport.size === 'narrow' || viewport.size === 'phone';
	},
	/** Opens `p`, closing whichever panel was open. */
	open(p: PanelName) {
		panel = p;
	},
	close() {
		panel = null;
	},
	/** Closes `p` if it is the open panel, else opens it. */
	toggle(p: PanelName) {
		panel = panel === p ? null : p;
	},
	get panelWidth(): number {
		return panelWidth.value;
	},
	resizePanel(px: number) {
		panelWidth.value = clamp(px, PANEL);
	},

	/** Whether the player's artwork is raised to its larger size. */
	get artExpanded(): boolean {
		return artExpanded.value;
	},
	/** The size the user has kept, which a narrow bar does not change (`artDrawn`). */
	get artSize(): number {
		return artSize.value;
	},
	/** The widest the bar can hold the raised artwork; `ART.max` while no bar has said. */
	get artMax(): number {
		return artLimit === null ? ART.max : Math.min(ART.max, artLimit);
	},
	/**
	 * Whether the artwork is raised: the user has kept it so, this is not a phone, and the bar has
	 * room for it at its least size. Without room it is the thumb, and the kept choice and size
	 * come back with the room.
	 */
	get artRaised(): boolean {
		return artExpanded.value && this.artResizable;
	},
	/** Whether the bar has room to raise the artwork (not a phone, and at least `ART.min` of room), so it has a handle. */
	get artResizable(): boolean {
		return !viewport.phone && (artLimit === null || artLimit >= ART.min);
	},
	/** The side the artwork is drawn at in the bar: the kept size limited by the bar when raised, else the thumb. */
	get artDrawn(): number {
		return this.artRaised ? Math.min(artSize.value, this.artMax) : ART_THUMB;
	},
	/** Sets the widest the player bar can hold the raised artwork; null when there is no bar. */
	limitArt(px: number | null) {
		artLimit = px;
	},
	/**
	 * How far the raised artwork stands above the player bar, which the sidebar and the page leave
	 * clear; 0 when it is the thumb. The artwork's foot is as far above the bar's bottom as the
	 * thumb is.
	 */
	get artOverhang(): number {
		return this.artRaised ? this.artDrawn - (PLAYER_HEIGHT + ART_THUMB) / 2 : 0;
	},
	/** The size the artwork dragged to `px` takes: below 72px the thumb in the bar, else within its limits. */
	snapArt(px: number): number {
		return snap(ART_SNAP, px);
	},
	/** The size a key step of `delta` px leads to: from the least raised size to the thumb and back. */
	stepArt(px: number, delta: number): number {
		return step(ART_SNAP, px, delta);
	},
	/** Sets the artwork as a drag to `px` leaves it: collapsed into the bar, keeping its size, or raised at the size. */
	resizeArt(px: number) {
		const snapped = this.snapArt(px);
		artExpanded.value = snapped !== ART_THUMB;
		if (artExpanded.value) artSize.value = snapped;
	},

	/** Whether the sidebar lists the playlists. */
	get playlistsOpen(): boolean {
		return playlistsOpen.value;
	},
	setPlaylistsOpen(open: boolean) {
		playlistsOpen.value = open;
	}
};
