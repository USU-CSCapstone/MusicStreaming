# Jewelcase web client

The responsive web app: Svelte 5 + TypeScript on SvelteKit in SPA mode (`design/general.md` §1, §7.1).

## Running it

The client talks only to the public API (`api/openapi.yaml`), and `vite dev` and `vite preview`
forward `/api` (the realtime connection included) to a running server: `http://localhost:8080`, or
`API_PROXY` if set. So start the server on a music folder, then the client.

```sh
# 1. From the repository root. Waveforms and loudness come from analysis, which runs in the
#    background and starts about 30 seconds after launch.
JEWELCASE_MUSIC=/path/to/music JEWELCASE_DATA_DIR=./data cargo run -p jewelcase-server

# 2. In another terminal, start the client.
cd web
pnpm install
pnpm dev            # http://localhost:5173
```

The server must be running: without it the page loads, but every API request fails with `502`.

`docker compose up` runs both, with the client reloading as the source changes.

## Scripts

| Command                       | What it does                                                   |
| ----------------------------- | -------------------------------------------------------------- |
| `pnpm dev`                    | Dev server, forwarding the API to the server                  |
| `pnpm build` / `pnpm preview` | Static production build in `build/`, and a local preview of it |
| `pnpm check`                  | Type-check                                                     |
| `pnpm lint` / `pnpm format`   | ESLint and oxfmt                                               |
| `pnpm test:unit`              | Vitest, in Node and in a headless browser                      |
| `pnpm test:e2e`               | Playwright, against real servers on generated music            |
| `pnpm gen:api`                | Regenerate `src/lib/api/schema.d.ts` from `api/openapi.yaml`   |

API types are generated, never hand-written. After editing the OpenAPI spec, run `pnpm gen:api`
and commit the result.

## Layout

| Path                       |                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/api/`             | Generated schema types, the aliases in use, and the typed client. Catalog reads go through `catalog/read.ts`, which picks the server or the device, so pages never know which. |
| `src/lib/catalog/`         | The device's copy of the catalog: the page's client, the owner tab's election and request router, the worker and its sync (*Catalog worker* below) |
| `src/lib/catalog-wasm/`    | The catalog built to WebAssembly by `pnpm wasm` (gitignored): SQLite on the browser's private file system, the shared queries and the search index |
| `src/lib/downloads/`       | The device's downloads: the engine the catalog worker runs, the encrypted files and the account's key, the answers the service worker gives from them, the page's client and the states its buttons and rows show, and `choose` and `availability`, which the player and the rows read (*Downloads* below) |
| `src/service-worker.ts`    | The offline shell, the image cache, and the downloaded tracks and art answered from the device (*The installable app* and *Downloads* below) |
| `src/lib/connectivity.svelte.ts` | Online, offline or working offline, what the indicator says, and `canStream`, whether a stream may be asked for (*Connectivity* and *Player* below) |
| `src/lib/live.svelte.ts`   | Pages that reload in place when the device's copy changes |
| `src/lib/player.svelte.ts` | Playback: one audio element playing the queue's current item, starts from views, and Media Session (*Player* below)                                    |
| `src/lib/queue/`           | The queue on this device: a worker holding it through the shared core, and the page's client of it (`design/queue.md`)                                  |
| `src/lib/queueing.svelte.ts` | Adding to the queue from every menu and drag, and the toast that says what was done (*The queue panel* below) |
| `src/lib/core-wasm/`       | The shared core built to WebAssembly by `pnpm wasm` (gitignored), beside the catalog's; needs the `wasm-bindgen` CLI at the version in `scripts/wasm.sh` |
| `src/lib/queue.ts`         | What a start from a view sends (`PlayFrom`), and when Previous restarts rather than steps back                                                          |
| `src/lib/sorting.ts`       | What each track list sorts by, and each sort's name in the API (`listTracks`' names, and `addedToPlaylist`) |
| `src/lib/columns.ts`       | The columns a table can show (its sort fields but Title or Name, a column per tag type), what it shows by default, which stay shown whatever was chosen (`lockedColumns`), and the grid of a row showing them |
| `src/lib/columns.svelte.ts` | `TableColumns`: the columns a table shows, from the choice the device keeps per kind of list (`prefs.columnsOf`) or the defaults, and those that stay shown (a filtered tag type's, the sorted one); its `toggle` keeps the choice without them, and keeps a chosen column no option names on this load (a tag type not read); `hold` keeps a column shown while its heading's filter is open, so unchoosing the tag that locked it leaves the filter open. `TrackList` and `CollectionPage` each give it their options and locks |
| `src/lib/track-sort.ts`    | Sorting a list the page holds by the core's comparator through `core-wasm`, the order the server reproduces for a recipe (`design/general.md` §3). Only the pages that sort locally import it, so no other page waits for the core; they and the queue worker download the one WebAssembly file between them (`design/general.md` §7.1) |
| `src/lib/sort-params.ts`   | The one reader and writer of the `?sort=&order=` URL form (`readSortParams`, `writeSortParams`, `showSortParams`, which replaces the history entry); `sort-url.ts` (track lists, `TrackSort`) and `collections/sort.ts` (collections, `CollectionSort`) each speak it in their own terms, and Home's link to the newest albums is written with it |
| `src/lib/collections/`     | What a collection page is made of: `kinds.ts` (`COLLECTIONS`, one description per kind), `sort.ts` (its sort in the URL, the start sort leaving none) and `load.ts` (`loadCollection`, the first rows in the URL's sort and filter, and `pagedCollection`, the list that grows from them) |
| `src/lib/components/collection/` | `CollectionPage`: a collection's header and its cards or list, from the data `loadCollection` returns; a page may add buttons to its header (Playlists' New playlist); the toolbar under it holds, in Cards, the quick Sort and a Filter button, and in List the one Sort and filter button where the table is too narrow (and, for artists, a Filter button), then the view toggle. A song list has no toolbar: its sorts and filters are in its table (*Song lists* below). The pieces: `SortMenu` (over `SortItems`, the sorts as menu radios), `FilterPicker` (one tag type's filter as a popover, over `TagPicker`), `CollectionTable` (a collection's list as a table), `SortHeading`, `ColumnChooser` and `TagColumnHeading` (a table's sorting heading, column choice and tag column's heading, which `TrackList` uses too), `SortFilterMenu` (one button for the sorts and filters, named for what it holds: Sort, Filter, or Sort and filter), `CardTile`, `CardRow` and `CardPlay` (a card as a tile or a row, with its Play), `Section` (a titled part of a page with a view toggle) and `Shelf` (a row of cards that scrolls sideways) |
| `src/lib/components/`      | Shared pieces, by what they draw: pages (`PageHeader`, `DetailHeader`, `CollectionView`, `HiddenSongs`, `KeptQueues`, `QueueLabel`), songs (`TrackList`, `SwipeRow`, `ArtistLinks`, `TagLinks`, `LikeButton`, `PlayButton`, `UnavailableBadge`, `DownloadButton`, `DownloadState`), cards and art (`Artwork`, `QueueArt`, `Icon`, `ViewToggle`), search (`SearchBox`, `SearchScope`, `SearchTabs`, `TopResult`, `LyricMatches`), the queue and lyrics (`Panel`, `QueuePanel`, `QueueBody`, `QueueList`, `QueueTabs`, `LyricsPanel`, `LyricsBody`, `DeviceList`, `Waveform`), tags and playlists (`TagPicker`, `AddingToPlaylist`, `PlaylistDetailsDialog`), dialogs and notices (`ConfirmDialog`, `PermissionDialog`, `SettingsDialog`, `ShortcutsDialog`, `LogOutDialog`, `Toast`, `CopyLink`, `AuthForm`), `Avatar`, an account's disc, and `SwitchTrack`, the one drawing of a switch (*Interface* below) |
| `src/lib/components/shell/` | The frame: `Shell`, `Sidebar`, `LibraryNav`, `NavLink`, `SidebarPlaylists`, `PlaylistList`, `TopBar`, `TabBar`, `AccountMenu`, `Resizer` and `Ambient` |
| `src/lib/components/player/` | `PlayerBar`, `MiniPlayer`, `NowPlaying` (the phone's player), `PlayerArt`, `PlayerStatus`, `OfflineBadge`, `Transport`, `Modes`, `Devices` and `PlayingMore` |
| `src/lib/components/menu/` | `Popover`, `Menu`, `MenuItem`, `MoreButton`, `ActionMenu`, `PlaylistPicker` and `placement.ts` |
| `src/lib/components/search/`, `home/`, `settings/` | `RecentSearches`; `KeptShelf`; the settings pages' parts: `SettingsPage`, `SettingsNav`, `SettingsSection`, `SettingsTile`, `SettingsRow`, `SettingsButton`, `SwitchRow` and `Switch` |
| `src/routes/`              | One route per view: `/` (Home), `/albums`, `/albums/[id]`, `/artists`, `/artists/[id]`, `/playlists`, `/playlists/[id]`, `/tags`, `/tags/[id]`, `/songs`, `/search`, `/library` and `/me` (the phone's tabs), `/settings` and `/settings/<section>` (`profile`, `appearance`, `devices`, `offline`, `hidden`, `connections`, `libraries`, `accounts`, `invites`, `plugins`, `audit`); the public pages `/setup`, `/login`, `/invite` and `/reset` without the shell (*Interface* below)   |
| `src/routes/settings/accounts/` | The Accounts page: lists accounts by `AdminList` with Load more; a search submits to `?q=` so the load runs again and the page starts from the new first page. Each row shows role, suspended and reset pending, and offers Suspend (through `ConfirmDialog`; it drops a reset link shown for the account) or Restore (at once), and Reset password (through `ConfirmDialog` with the admin's password; the link, built as `{origin}{base}/reset#{code}`, shows once inline above the list until Done, another link, or leaving the page), and, for the owner only, Make admin (on an active user), Remove admin and Make owner (on an active admin), each through `ConfirmDialog` with the owner's password and a plain account of what changes (Make admin and Remove admin replace the row with the server's answer; Make owner says the viewer becomes an admin and cannot undo it alone, and then runs `invalidateAll()` so the page shows what an admin sees, and drops a shown reset link and the selection), and Delete (through `ConfirmDialog`, `danger`, with the admin's password and a plain account of what goes and what stays; the row then leaves the list with `AdminList.remove`, the selection, and any reset link shown for it), only on an account the viewer outranks (owner over admin over user), as the server decides. A row also opens a Libraries panel (the account's grants, saved together; on an admin's row it says admins reach every library and the grants are what the account keeps if made a user again) and a Devices panel (its signed-in devices, each signed out singly), and a row can be selected for a bulk Grant or Revoke of one library from a bar above the list. The panels are route-local components (`AccountLibraries.svelte`, `AccountDevices.svelte`), the first under `src/routes/`; a bulk change refreshes an open Libraries panel to what the server answered |
| `src/lib/components/ConfirmDialog.svelte` | The shared confirmation: a modal `<dialog>` with a title, body, Cancel and a confirm button (`danger` styles it), and with `password` a labelled `current-password` field whose value `action` receives. A throw from `action` keeps it open and shows the message; success calls `onclose`, as Cancel and Escape do |
| `src/routes/settings/invites/` | The Invites page: make an invite with its libraries and expiry, copy its link once (built in the browser as `{origin}{base}/invite#{code}`, held only in component state, with a note that it works only where that address does), and list, page and revoke invites |
| `src/routes/settings/audit/` | The Audit log page, the owner's alone (a link in the settings for the owner only): the entries newest first by `AdminList` with Load more, each a sentence from `entry-text.ts` naming who did what to whom (libraries by name from `listLibraries`, "a library" for an unknown ID, deleted accounts marked) with its time. An admin who opens it by its address gets the error page, which shows the server's reason under "Admins only" |
| `src/lib/public-routes.ts` | The public pages, for someone who may not be signed in: the one list the root load and the layout read. On one, the load asks for no libraries, adopts no device and sends no one to `/login`, and asks who is signed in only on `/login`, which sends someone signed in to `/`; setup still comes first, and a pending logout still shows only `/login`. The layout shows it without sidebar or player |
| `src/routes/invite/`       | The invite link's page: takes the code from the fragment and at once removes it from the address bar (`history.replaceState`, keeping SvelteKit's state); the code goes into POST bodies only. It learns whether someone is signed in with a plain `fetch` of `/me` (not `getMe`, whose `401` wipes the device), and asks someone signed in to sign out first, doing nothing else. Otherwise it turns Work offline off, as the login page does, checks the code, says "This link is no longer valid." for a `404`, and shows a form for username, optional display name and password; creating the account goes into the app as setup does, where the root load claims the device for it. The server's refusals (`username_taken`, `weak_password`) show on the form, which keeps what was typed |
| `src/routes/reset/`        | The reset link's page, built as `/invite` is: the code leaves the address bar at once and goes into POST bodies only; reopened without its code it asks for the link again; a `404` reads "This link is no longer valid."; someone not signed in is shown the account's username, takes the new password twice, sets it, and is sent to `/login?reset=1`, which says the password was changed, without being signed in; someone signed in as the link's own account is shown the same form, whose first press sends what the log holds and, as logging out does, says how many plays and changes have not reached the server, a second press going on anyway, and once the password is set the page signs the device out as for `credentials_changed`, keeping its downloads, before it goes to the login page; someone signed in as another account is asked to sign out first |
| `src/lib/admin-list.svelte.ts` | `AdminList`: a cursor-paged list for admin pages, with no library: the rows, `hasMore`, `loadMore()`, `reload()`, `replace()` for a row the server answered for, and `remove()` for a row that is gone, each matched by `id`, keeping the loaded pages and the cursor. The Invites, Accounts and Audit log pages use it |
| `src/lib/components/CopyLink.svelte` | A link shown whole and selectable with a Copy button; where the clipboard is out of reach it selects the text instead |
| `static/`                  | The web manifest and the app's icons                                                                                                                    |

## Interface

The look and the arrangement of the app. Everything here is presentation over the reads and writes
the client already has: no API, worker or server change, and no new dependency but the bundled typeface. The stores the
interface binds to (`player`, `controls`, `queue`, `playback`, `connectivity`) are described in
their own sections and do not change.

- **Tokens, not a library.** `app.css` holds the materials (`--material-base`, `-chrome`,
  `-overlay` with `--overlay-filter`, `-scrim`, `-content`, `-edge`), the scrollbars' thumb
  (`--scrollbar`, `-hover`; thin, rounded, on a clear track with no arrows, and none on a row that
  scrolls sideways), the text, muted and line
  colours, the accents, radii, a z-index scale and the focus ring, in OKLCH. Each token is
  written once with `light-dark()`, so dark and light follow the system (`color-scheme`) until
  `data-theme` chooses one; `data-accent` picks one of four accents. The ambient layer's most
  saturated tint is `--ambient-tint` (hue `--ambient-hue`, chroma `--ambient-chroma`), declared on `:root` and on
  `[data-ambient]`, so the element carrying `data-ambient` sets the hue and resolves the tint from
  it; the contrast tests sweep it. The preferences (theme, accent, the ambient colour, reduced
  transparency) are per browser, in
  `prefs.svelte.ts` through `stored()`, and `applyAppearance` writes them onto the document root.
  `prefers-reduced-transparency`, `prefers-contrast: more`, `forced-colors` and
  `[data-transparency='reduced']` (the in-app setting, since Safari lacks the media query) swap
  every material for a solid one. A state is an ARIA state (`aria-current`, `aria-pressed`,
  `aria-selected`), and forced colours, which drop the fills that mark one, outline it (`app.css`);
  a selected song or queue row, which has none, outlines itself, and a filled button keeps a
  transparent border so forced colours draw its edge. Text is 4.5:1 on every material in both themes. Components
  use tokens only: `--text`, `--muted`, `--faint`, `--line`, `--on-accent`, `--accent`,
  `--accent-wash`, `--danger`, `--warn`, the fills `--fill` and `--fill-hover` (a tint of the text,
  so they show on any material), `--wave-rest`, `--shadow`, `--shadow-colour`, and the materials
  above. Under the materials is a solid tier, `--chrome-solid`, `--content-solid` and
  `--overlay-solid`, which the materials become when transparency is reduced and which a component
  may use directly where it must be opaque whatever is under it: the chrome of the phone's player
  and of a panel over the page, the pills, tabs and buttons drawn on the page (`--content-solid`),
  and, on `--overlay-solid`, toasts, field dropdowns and the dialogs that hold a form or a
  decision (`ConfirmDialog`, `PlaylistDetailsDialog`, `SettingsDialog`, `PermissionDialog`,
  `AddingToPlaylist`), which are read closely and stay still while they are open. The contrast
  tests cover each solid as they cover each material. The literal colours that remain, and why: the switch knob's `#fff` in `SwitchTrack` (white
  in either theme, over the accent or the track); the artwork stand-ins, `hsl()` from a hue
  (`Artwork`), whose colour is the item's own and no theme's; the stack outlines behind an album's
  artwork (`rgb()` in `Artwork`), which have to read over artwork of any colour, as do a queue's
  picture's edges and its Play (`QueueArt`); a tag's tile, `oklch()` from its hue (`Artwork`), and
  the white words on it (`CardTile`), which it is dark enough for at every hue;
  and the copies of the page background that cannot read a token: the `theme-color` metas in
  `app.html`, `THEME_COLORS` in `appearance.ts` and the web manifest's `theme_color` and
  `background_color`, which is the dark one since a manifest cannot follow the system's theme.
- **Type and icons.** The typeface is Manrope, bundled (`@fontsource-variable/manrope`) so the app
  needs no other server; scripts it lacks take the system's face. The icons are Phosphor's Bold
  weight (Fill for the transport and ⋯) as path data in `icon-paths.ts`, drawn by `Icon`, with a solid form (`on`) for what is
  current or open; the two for queueing next and last are the app's own, in the same weight.
- **Chrome floats; the page runs under the desktop's chrome and overlays blur.** The sidebar, top
  bar, right panel, player bar, tab bar and mini-player are rounded, 10px apart and translucent.
  On a desktop the page runs under the sidebar, the open panel and the player bar, so those three
  are frosted (`--chrome-filter`; a recorded exception to the rule against blurring
  scrolling content, dropped by reduced transparency, more contrast and forced colours), in layers
  of their own above the page (`--z-chrome`, `--z-player`; the player bar is raised over the panels,
  so what stands out of it, the volume slider and the raised artwork, lies over a panel that overlays
  the page). The panel's frost is a layer behind its
  content, not a filter on the panel, so the drag ghosts inside it stay positioned by the window. Both
  drag ghosts, the queue's and a song list's, are in the top layer (`raised` in `dragging.ts`), over the bars.
  The top bar, tab bar and phone's mini-player, with no page under them, and a panel that overlays
  the page on a narrow window (solid) are not. Real blur is also for the transient overlays one
  passes through (menus, popovers, sheets, the shortcuts help), where `--overlay-filter` is the
  one switch; the dialogs that hold a form or a decision are solid
  (`--overlay-solid`, above). An
  ambient layer under the whole app is tinted by the playing artwork: `ambientColour` reads the
  hue from the track's ThumbHash placeholder (no image is decoded), and "Colour from artwork" turns
  it off. The phone's player, solid over the app, has a layer of its own behind it (outside its
  scroller, so it stays put as the player scrolls), which starts in the playing track's colour.
- **The shell is a grid around `<main>`, which stays the one page scroller.** Artwork's lazy
  decode, `Paged`'s sentinel and the e2e locators all
  depend on it. `Shell` lays out the sidebar, the main column (top bar over the page), the right
  panel and a full-width player bar. On a desktop the page spans the whole window, under the
  chrome, and keeps its content to the room between the sidebar and the open panel: `Shell` sets
  `--sidebar-room` and `--panel-room` (the kept widths, never a drag's) on the page, which makes
  `--room-start` and `--room-end` from them and the insets, and `<main>`'s padding and the top bar's
  and toasts' margins are those rooms. The page also runs to the window's foot under the player bar: `<main>`'s end clears the
  bar (`--under-player`, from the bar's measured height), that same distance is its
  `scroll-padding`, so a row focused by the keys and a reorder drag's auto-scroll stop above the bar,
  and toasts stand above it. A phone's page ends above its mini-player and does none of this. A panel is still a grid column (the track count is constant
  and `grid-template-columns` is set on the grid element itself), but only the room reads it, so it
  narrows the content rather than the page. The sidebar's and panel's boxes take the pointer, not
  the empty foot under the rail. A sideways row (`Shelf`, the one row that bleeds) bleeds to
  the window's edges with negative margins of `--bleed-start` and `--bleed-end` (the rooms and the
  page's 32px padding, set on `<main>`; 0 on a phone) and pads its track and its `scroll-padding`
  by the same, so its first tile lines up with the page, its last scrolls fully clear of the
  panel, and focus brings a tile out from under the chrome. A row's heading and Show all stay in
  the room. The page's own scrollbar is hidden while a panel is open, as it would lie under it.
  **A resize or a panel toggle relayouts the page at most once per gesture:** measured, a
  per-frame relayout costs 19 to 100 ms on a desktop and 130 to 950 ms on Pi-class hardware with a
  few thousand rows mounted. While an edge is dragged only the edge and its chrome move, since the
  rooms are the kept widths, and the page lays out once on release; a panel opens with one
  relayout and its contents slide in by `transform`. Song rows are skipped off screen in chunks of
  50 (`content-visibility: auto` with an intrinsic size on each chunk, never on each row), and cards
  each with only the size it last drew (`auto none`): in Chromium, restyling thousands of skipped
  elements that have a fixed intrinsic size, as a modal, `inert` or a theme does, costs the square
  of their count. On a window narrower than 900px the panel lies over the page instead, solid; on a
  phone it covers the page, which sits edge to edge over the player and the tab bar. The floating
  chrome keeps its gaps clear of the screen's safe-area insets. There are no route
  groups, since route IDs are matched as literals.
- **The shell's state has one owner.** `shell` holds the sidebar's width and rail, the open panel
  (`'queue' | 'lyrics' | null`, one at a time by construction), the panel's width, the player
  artwork's size and whether it is raised, and whether the sidebar's playlists are shown. Each is
  clamped in its setter and persisted on release through `stored()`. `viewport.size` names the
  window (`phone` up to 767px, `narrow` under 900, `medium` under 1100, `wide`); on a window too
  narrow for the stored widths the shell lays out a narrower arrangement without overwriting the
  preference (`railShown`, `panelOverlays`). Dragging a sidebar below 130px makes it a 56px icon
  rail that hugs its content; there is no collapse button. `Resizer` is a focusable separator that
  also takes arrow keys; `pointerDrag` reports a drag from one element. A column's edge shows it by
  its own border drawn stronger, rounded corners included (`Shell`).
- **The sidebar** (`Sidebar`, in `components/shell/`) holds the library's destinations
  (`LibraryNav`: the sections, then one link per tag type), a divider, and the user's playlists
  (`SidebarPlaylists`: "Your playlists" with New playlist, which asks nothing: `createUntitled`
  (`new-playlist.svelte.ts`) makes one titled "New playlist" and opens its page with the title being
  edited in place (`EditableTitle` in `DetailHeader`), as `/playlists` and `/me` do and as pressing
  the title does later; the menus' New playlist does the same with the songs it was opened on in
  it, and one playlist is made at a time; and a
  show/hide toggle that is kept, the
  playlists with Liked Songs first and small covers, paged in as the list scrolls and live with the
  device's catalog). Where the playlists cannot be read (offline, the library not on the device) the
  list reads "Unavailable offline" and nothing around it moves. Its edge is a `Resizer`; while it is dragged the sidebar
  snaps to the rail live (`shell.snapSidebar`) and `<main>` holds its width. As the rail it is
  56px of icons and covers, as tall as its content, and every link keeps its name as hidden text and
  a tooltip. Its outer element is a plain wrapper that holds the brand and either the "Library"
  navigation or, under the settings, `SettingsNav` ("Settings").
- **Right panel.** One slot, the queue or the lyrics. While a song, a selection or a card is
  dragged with the lyrics open, the queue takes their place, so Up Next is there to drop in, and
  the lyrics come back when the drag ends, unless the queue was closed meanwhile (`lift` and
  `drop` in `dragging.ts`). Devices is a popover from its button, and a
  bottom sheet on a phone. The queue panel's header has no Close button (the player's Queue button
  and Escape close it): the queue's switcher takes its corner (*Kept queues*, below), the title
  centred on the same line, and its tabs are Queue (Up Next) and History, drawn as the
  search's scopes are, a pill on `--fill` with the chosen tab raised on `--overlay-solid`, each
  tab an equal share of the width; it has no
  now-playing section and no text headings: one short line, with the Queue last icon in the
  padding to its left, sits between the Manual Queue and the context's items, where Queue last inserts. On desktop a
  selected row is removed with Delete or Backspace. On a phone the queue and the lyrics are not
  panels but tabs of the phone's player (below): anything that opens one there, such as "Add to Up
  Next…", opens the phone's player scrolled to that tab. Each panel's content is a body component
  (`QueueBody`, `LyricsBody`) that the panel and the phone's player both draw, under the same tab
  list (`QueueTabs`).
- **The player is three presentations of one state.** `PlayerBar` is 64px in one row: the playing
  track (artwork, title, artists, then Like, and a ⋯ while the song plays from the page's library, just after the
  title rather than at the cell's far edge) on the left; Previous, Play, Next, the time, the waveform
  (up to 440px, an outline from `wavePath` with a point every 3px, so a break or a section's edge shows where it is) and the duration in the centre; Shuffle and
  Repeat, then Lyrics, Queue and Devices, then Mute, whose volume slider stands upright in a small
  card above it, a filled bar with no handle over an undrawn range input, only while it is hovered or focused from the keyboard (with no hover, a tap on
  the speaker opens it instead of muting, and the next tap mutes; a tap elsewhere, Escape or focus
  leaving closes it), so it takes no width in the bar, with the connectivity status (`OfflineBadge`)
  before them, on the right. In Devices each row is one button that moves playback there. A mark at
  its end says how the device stands (playing, paused, on its way, not connected, this device), and
  its title and a screen reader say it in words, which Settings shows. Under the title, `PlayerStatus` says why a command failed, which device plays, or that
  nothing does. The side cells share what the centre leaves, so the centre stays centred unless a
  side needs more than its half; the centre takes its width first and its waveform gives way when
  there is less. Every control stays at every desktop width. As the bar narrows the artwork and
  then the title give way (below), the times leave below 900px of bar (container queries on the
  bar, not the window), below 800px the right cell drops its dividers, and below 1000px of bar
  the left cell's gap narrows. The artist's name goes to the artist and the artwork to
  the album.
  The artwork (`PlayerArt`) is always the link to the album. Raised, it stands on the bar's bottom
  left corner and rises above it, resized from its top right corner handle (a `Resizer` of side
  `corner`: the larger of rightward and upward drag, Up and Right grow, 96 to 340px, independent
  of the sidebar). Like the sidebar's rail, dragging it below 72px (or stepping down from 96px, or
  Home) collapses it into a 48px thumb in the bar, which keeps the same handle: dragged or stepped up
  it is raised again, at 96px or more. A small resize icon marks the handle on hover and keyboard
  focus, and always where there is no hover. The size and the choice are kept in the browser. Raised, it takes the
  width of its drawn size from the bar's left cell, so the centre group shifts. The artwork is what
  gives way: `PlayerBar` measures the transport, the times, the right cell, the left cell's Like and ⋯ and the bar, adds the
  Seek's minimum (120px) and the title's room (120px), and tells the shell how wide the artwork
  may be (`shell.limitArt`). It is drawn at the kept size within that limit (`shell.artDrawn`),
  so that the transport, a Seek at least 120px wide and a title 120px wide stay in the bar and
  nothing in it overflows or overlaps from 768px up. Where the limit is under 96px there is no
  room for it: the artwork is the 48px thumb (`shell.artRaised` is false) with no button or
  handle, and the kept choice and size come back with the room. Beside the thumb the title keeps
  its 120px unless the bar cannot hold it with the Seek at 120px, and then gives up only the
  shortfall, never going under 40px. In
  a bar narrower than 900px the connectivity badge is a dot, its words kept as its title and for
  screen readers, so that offline the bar still holds. A wider window
  brings the kept size back. It lies over the sidebar and the page, so while something plays the
  sidebar's box still runs down to the player bar, as the panel on the right does, with the
  artwork on its foot, and its content ends above it (`shell.artOverhang` as `--art-clearance`,
  scrolling as a whole where it is then short); the rail, only as tall as its content, ends above
  it; and
  the page, where the artwork is wider than the sidebar, ends its content above it; both follow
  the drawn size, so a drag moves only the artwork and the page lays out once, when it is over.
  A phone has no bar. `MiniPlayer` docks above the tab bar: the artwork and the title with
  `PlayerStatus` under it, the connectivity status in words, Play or Pause and Next, and a 2px line
  of how far the song has played. It hides while nothing plays and there is nothing to say (offline,
  or why a command failed). A tap anywhere on it but its buttons opens `NowPlaying` ("Expand" to a
  screen reader), the phone's player: a region "Now playing" (not a modal dialog, so a popover can
  still open over it) that covers the page and the mini-player and leaves the tab bar in place.
  Its first screen has nothing above the artwork (the link to the album), then the title, the
  artists (links) and Like with `PlayerStatus` and the connectivity status, the waveform with the
  times, Shuffle, Previous, Play, Next and Repeat with Play in the middle, and a row with Devices
  and the column under Play holding the playing song's ⋯. The artwork takes what the controls
  leave, so the first screen holds them at every phone size; on a screen wider than tall it
  stands to the left of them. Below, reached by scrolling, the queue's switcher and the tab list "Queue" (Queue, History,
  Lyrics) and the open tab's content fill a second screen with a scroller of their own, so
  the queue's virtualised list keeps a bounded parent; the open tab's content is the landmark
  "Queue" or "Lyrics". Scrolling snaps between the two screens and goes no further at either end;
  the page under it keeps its place, and it and the mini-player are inert while covered. It is
  shallow routing: opening pushes a history entry (`page.state.nowPlaying`, held by
  `now-playing.svelte.ts` with the chosen tab), so Back closes it without leaving the page; any
  other navigation from it (a tab of the tab bar, the album or an artist) goes back first and then
  on, so the entry never lingers, and a window that grows past a phone's closes it the same way.
  Focus moves into it on opening and back to what had it on closing. There is no close button: from
  its first screen a finger pulls it down (`pull-down.ts`, touch events, since only a cancelable
  first `touchmove` can stop the scroll), and let go past 120px or flicked it slides away and
  closes as Back does; short, it slides back. A finger whose first move is up or across scrolls or
  seeks as before. It slides inside its own grid area, so the tab bar stays over it. Synced lyrics keep their line in the middle of their own scroller only,
  so the player does not move while its first screen is shown. `Transport` and `Modes` also export
  each button as a snippet taking its size, which is how the mini-player has only Play and Next and
  the phone's player sets Shuffle and Repeat either side of the transport. All three share
  `PlayerStatus`, `OfflineBadge` and `Waveform`.
- **One action list, several presenters.** `actionsFor(target, ctx)` returns the items for a
  `Target`: a track, a selection, a card (album, artist, playlist or tag) or a whole view. `ActionMenu`,
  one host in the shell, presents them in a `Popover` on desktop and a bottom sheet with the
  entity's header on a phone. A ⋯ (`MoreButton`), a right-click, a long press and the keyboard's
  menu key (`contextMenu`) all go through it, so every way in offers the same items. The items: Play, Queue next, Queue last, Add to Up Next…, Add to or Remove from Liked
  Songs, Hide song, Download or Remove download, Go to album, Go to artist, Copy link and Add to
  playlist, Remove from playlist on a row of a playlist that can be edited, then any of the page's own a card target carries (`own`): a playlist's page adds Edit
  details and Delete playlist, and an empty playlist's menu holds only those. Download lives only
  in these menus; no page header has a button of its own for it. `actionMenu` holds the one menu
  open, its target and what it sits beside; `ActionMenu` is mounted outside `<main>` and the player,
  which the phone's player makes `inert`. It draws each action as a `MenuItem` (Go to album and Go
  to artist as links), a line between groups, the Download items through `DownloadButton`, and Add
  to playlist through `PlaylistPicker`: New playlist (made at once with the default title and opened
  to be named, no dialog) and the user's playlists, paged in, as items of the same menu, with the
  duplicate warning's dialog inside it, so the popover stays open under it (`Menu` leaves a
  dialog's keys alone). A song's Play starts the list
  it is in at that song. A ⋯ is named `Actions for` and the target's label and the menu `Actions
  for` and its quoted name; a ⋯ pressed again closes its menu. Overlays use the Popover API
  (`popover="auto"`: the top layer, light dismiss) placed by measuring the anchor, not CSS anchor
  positioning, so there is one code path in every browser. A right-click opens the menu at the
  pointer once its button is let go, since on Linux and macOS the event comes on the press and the
  release would light-dismiss it; a long press (`longPress`, 450ms, given up on 10px of movement, a
  scroll or a second finger) opens it as the hold completes, with the finger still down, as a
  phone's own menus do. The menu is marked `held`: the browser takes the lift for a press outside
  and light-dismisses it before any listener hears the `pointerup`, so `Popover` shows it again from
  a capturing `pointerup` listener in the same task (never drawn closed; the `toggle` that follows
  says open) and puts focus back after the next frame, which is when the browser lets go of the
  focus it hid. The hold cancels that finger's `touchend`, so no mouse events or click follow to
  land on the menu. Where a hold selects (an editable list) only the right-click and the key open
  it. `Menu` keeps the browser's own menu off itself, except in a dialog's fields. A modal opened
  from a popover closes it unless it is inside it; `Popover` consumes Escape, so the page's Space
  and Escape handlers do not also act. Every accessible name the tests rely on is kept.
- **Collections are data.** `COLLECTIONS[kind]` describes albums, artists, playlists and tags: the
  noun, the sorts the API has (each but Name with the text its table column shows), the default
  sort, whether tag filters apply, its items' tags where they carry them, the list call and the
  card. `/albums`, `/artists`, `/playlists` and `/tags` are a load and `CollectionPage`: a title
  and count, then a toolbar and the cards or the table (*Collection lists* below). A song list (Songs and an album's, an artist's, a tag's, a playlist's and a search's songs) has
  no toolbar or pills: its column headings sort (ascending, descending, the list's own order), the
  tag columns' headings filter, and a button at the header's end chooses the columns (*Song lists*
  below). All scroll away with the page; none sticks. Sort and filter live in the URL
  (`?sort=&order=`, `?tagAll=&tagAny=`) and are answered by the server or the device through the
  same `list*` calls; Cards or List is a per-kind, per-browser preference. A shape says what a
  card is: an album a square, an artist a circle, a playlist a rounded square with a stack
  peeking above, a tag a low tile of its own colour with its name on it, a track a row with a small rounded thumbnail. A tile grows on
  hover and shows Play on its artwork, and anywhere else on it opens its page; tiles have no ⋯,
  list rows do, and right-click and long press open the menu on either.
- **Collection lists.** Cards have a quick Sort (`SortMenu`), a Filter icon button (`SortFilterMenu`
  without sorts: a menu of each tag type, opening its picker, a sheet on a phone) for kinds with
  filters, and the Cards/List toggle. List is a table (`CollectionTable`): a header whose headings
  sort (`chooseSort`, so a second click reverses; a collection is always in some sort), Name always
  shown, the kind's other sorts as columns and, for albums, which carry `tags`, one per tag type, and
  the chooser at the end, kept per kind (`collection:album` etc. in `jewelcase.columns`; a song list's
  is `songs:all`, `songs:album` etc.). A row is `CardRow` with its cells laid out after the name in
  `--cols` (`collectionGrid`, whose artwork, download state and end widths are `app.css`'s
  `--card-row-*` tokens); each item's row (`collectionRows`: its card, a cell's text from its sort's
  `cell` or its tags, and its second line less what the columns show) is made once and kept while
  the item is, so a page added to the list draws only its own rows. A release date shows as a year,
  as in song lists.
  The default columns are every sort but Name. A tag type with tags chosen, and the sorted column,
  stay shown as in song lists. The list that owns a filter (`CollectionPage`, `TrackList`) reads its
  chosen tags once (`knownTags.load`), and names any whose read failed from the items it left
  (`knownTags.noteCarried`); the headings, menus and pickers only read them. The page wraps toolbar and list in one container (`collection`), so
  the list's own width decides: from about 600px the headings show; narrower, the plain rows stay and
  one Sort and filter button holds the sorts and filters (Sort where the kind has no filters);
  artists, whose items carry no tags and so have no tag column, keep a Filter button in the toolbar
  beside the table.
- **Song lists.** A row shows the title over its artists, which link to them, and, from about 600px
  of list width, the chosen columns after it, in a grid `rowGrid` (`columns.ts`) lays out into custom
  properties on the list (a narrower list keeps its fixed row: no columns and no headings). The columns
  are the list's sort fields but Title, plus one per tag type (`columnOptions`); the header's button at
  the end (`ColumnChooser`, a menu of switches, a sheet on a phone) shows and hides them, and the choice
  is kept per kind of list on this device (`prefs.columnsOf(list)`, `jewelcase.columns`) until the user
  chooses, the columns are the ones lists always had (`defaultColumns`: Artist under the title, Album,
  Date added in a playlist, Duration). Artist is the title's second line, its heading beside Title's. A
  heading sorts by its field; a tag column's cells are the song's tags of the type, linked, and its
  heading (`TagColumnHeading`) is no sort but has a filter button that opens the type's tag picker, in
  the accent with a count while tags of the type are chosen; such a column stays shown, its switch
  disabled with the reason, while it filters, and so does the column the list is sorted by, so its
  heading always steps the sort (`lockedColumns`, `TableColumns`). Where the list is too narrow for headings, one icon button
  at the end of the line above it (`SortFilterMenu`, a sheet on a phone) holds the sorts and a choice
  for each tag type that opens its filter, and Clear filters while a filter is on; a list with no
  filters names it Sort. A filter that leaves no songs keeps the headings and offers Clear filters. A click on an empty part of a row
  selects it, Shift and Ctrl or Cmd extend and toggle the selection (`Selection`, in every list),
  and the row's Play button and links act instead. Space on a title selects it too, in every list,
  Ctrl or Cmd+A selects the rows loaded so far, ↑/↓ on a title move focus to the row above or below
  (and scroll it into view), and Shift+↑/↓ also extend the selection from its anchor, as a Shift-click
  does (the queue's rows move focus only). In an editable playlist Delete or Backspace removes the
  selection, and a row's menu has Remove from playlist for its song or the selection it is in; there
  is no bar for a selection, whose row's menus act on all of it. A click outside the list, but not
  in a menu, dialog or popover, lets the selection go. Loading more rows keeps the selection; a new
  sort, a filter or another page of songs clears it. Double-click, Enter or Play plays; on touch a
  tap plays and a hold opens the menu (in an editable playlist the hold selects). A row, or the
  selection it is in, drags onto a playlist in the sidebar, which warns of songs already there as
  the menu's playlist picker does (`AddingToPlaylist`), or into the queue, which opens as the drag
  passes over the player's Queue button. In an unsorted playlist the same drag also reorders: a
  mouse drags with the browser's own drag, so a drop back on the page moves the rows to the line
  it showed (scrolling near the page's edges) and a drop on the queue or a playlist adds them and
  leaves the playlist as it was; touch drags by long press and pointer events. A
  sidebar playlist drags as a card does, into the queue or onto another playlist, never onto itself. On a
  phone a swipe right on a song queues it last and a swipe left queues it next; in the queue, right moves it to the top and left removes it, and a handle reorders. A swipe starting
  at the screen's left edge is left to the browser's back gesture, swipes are horizontal only
  (`touch-action: pan-y pinch-zoom`, so a pinch still zooms), and every swipe's action is also in the row's menu. What a swipe uncovers is the accent, or the danger colour for one that takes something away (a removal), solid once letting go would do it.
- **Settings are routes.** `/settings` is a hub listing the sections at every size, and
  `/settings/<section>` shows one; on desktop the sidebar swaps the library's navigation for the
  settings' ("Back to library"). `SETTINGS` lists them: for everyone, Profile, Appearance,
  Devices, Offline and downloads, Hidden songs and Connections; for admins, Libraries, Accounts,
  Invites and Plugins, and the Audit log for the owner. The server's `403` still decides who may do
  what: the nav hides only what a role cannot use, and the sections that need the server stay
  listed offline. `SettingsNav` is built from `SETTINGS` (`lib/settings/sections.ts`) and
  `SettingsPage` gives a section its title and body width. Your sections are
  routes under `/settings` (`/settings/profile`, `devices`, `offline`, `hidden`, `connections`);
  `/account` is gone, with no redirect. The administration pages are routes under
  `/settings` too (`libraries`, `accounts`, `invites`, `plugins`, `audit`); `/admin/*` is gone,
  and they are drawn as rows in tiles like the others. Profile holds
  the name, change password and Log out. Every Log out (Profile, the settings sidebar's foot, the avatar menu) starts the app's one
  `loggingOut` (`lib/log-out.svelte.ts`), whose question the shell's one `LogOutDialog` draws, so
  it outlives the menu and the page that asked: it calls
  `logOut(account, anyway?)` (`lib/session.ts`), which counts what the server has not heard and
  answers those counts instead of logging out, and the dialog asks "Log out anyway?" before it
  is called again with `anyway`; a second press anywhere while one is under way does nothing, and
  a "Logging out…" toast shows until it ends; Offline and downloads holds Work offline, the
  changes not sent, stored images, storage and downloads. Appearance (`/settings/appearance`) chooses the theme,
  the accent, the colour from artwork and reduced transparency; a forced theme also sets the
  `theme-color` meta (`applyAppearance`), and a script in `app.html` sets `data-theme` before the
  page paints so the system's theme does not flash. The avatar menu (`AccountMenu`) reaches
  the account's name and role, Settings, Work offline, the shortcuts and Log out. The sidebar no longer shows the library's name, song count or scanning: Home
  greets with the first two and Libraries shows the third.
- **Home** (`/`, the sidebar's first link and where signing in, setup and an invite land) greets with
  the library's name and song count, shows the six most recently changed playlists as quick tiles,
  and has shelves: Recently added (the newest twelve albums), Your queues (kept queues, on low cards of their
  own so they are not taken for albums, each restored on a press through `player.restore`, by
  `KeptShelf` in a `Shelf`'s `children`, sharing `KeptView` and `QueueArt` with the queue's switcher) and Browse by genre (the first tag type's twelve
  biggest tags). A library with no albums says "No albums yet" once instead of empty shelves. It
  reads only what the API has, from the device when offline, and reads again in place when a scan
  changes the library (`DEPENDS.home`).
- **Search is a page, with one box.** `/search` shows a search's results; its box is the top
  bar's `SearchBox`, on every page, and on a phone, which has no top bar, the page draws its own.
  Typing in it shows `/search?q=…` as the user types: from the search page each keystroke takes
  the place of the search shown, on the same tab and keeping the container offered or kept to, so
  Back leaves search in one step; from another page the first keystroke is a new entry, offered to
  keep to the container that page shows (`containerOf`), so Back returns to the page. Away from
  `/search` the box is empty, and emptying or Escape there goes nowhere; emptied on `/search` it
  stays there. Focused and empty it offers the recent searches. `/` (not while typing in a field)
  and Ctrl or Cmd+K focus it, with what it holds selected (`search/box.ts`, which each drawn box
  puts its field in); on a phone away from search they go to `/search` and focus its box. The box
  names its keys in `aria-keyshortcuts`. The recent-search `settler` follows the one search on
  screen, the search page's, and emptying the box leaves the search it held, kept if it stood; Enter
  or acting on a result keeps it, and so does leaving it after it stood.
- **Menus.** One surface, `Popover`, serves every transient overlay. It is a native popover
  (`popover="auto"`), so it sits in the top layer, above the panels and the player and still
  usable when the rest of the page is `inert`, and a press outside dismisses it. Its position is
  measured in JS from the anchor (an element, or the point of a right-click), not by CSS anchor
  positioning, so there is one code path in every browser: under the anchor and lined up with
  its left edge, lined up with its right edge when the left would run off, above when it does not
  fit below, and always inside the window (its height is capped and it scrolls). Up to 767px it
  is a bottom sheet instead: full width over everything, tab bar included, clear of
  `env(safe-area-inset-bottom)`, and it does not follow the page's scrolling. The popover element
  is itself the full-screen scrim and the sheet a panel inside it, since a `::backdrop` does not
  catch presses; a tap on the scrim closes it and hits nothing beneath, and the page under it
  does not scroll by touch. It is the overlay
  material, blurred (`--overlay-filter`, with the `-webkit-` prefix), and opens with a short
  fade and scale unless motion is reduced; the animation is on the popover element itself, as an
  ancestor's `opacity` would flatten the blur. It is shown only while its host renders it, and
  the host removes it in `onclose`: Escape, a press outside, what holds its anchor scrolling (for a point, what lay under it when it opened; not for a sheet, nor while a dialog it
  hosts is open) and focus moving out of it to anything else, by Tab or a click, ask for that. Tab
  does not close it by itself, so a popover of plain buttons is walked by Tab and one past the last
  leaves; a `Menu` keeps its items out of the Tab order, so Tab leaves it. Focus goes back to what
  had it unless a click has put it elsewhere.
  Escape is handled on the popover's own `keydown` with `preventDefault` and `stopPropagation`, as
  the key reaches `window` before the popover closes and would otherwise also close an open panel
  and clear a selection. A modal `<dialog>` opened anywhere else would close the popover, so one
  the content opens is rendered inside the content, as `PlaylistPicker`'s are. `Menu` is
  `role="menu"` and moves focus with the arrows, Home, End and a typed letter (letters typed
  together make a prefix; one letter repeated steps through those that start with it); it starts
  on the item that is on, or the first. `MenuItem` is an action, a radio or a checkbox
  (`menuitem`, `menuitemradio`, `menuitemcheckbox`, with `aria-checked`), or, with `href`, an
  `<a role="menuitem">` that middle-click and open-in-new-tab work on. A disabled item stays in
  the menu and in reach of the keyboard, shows its reason and names it with `aria-describedby`.
  Space and Enter select and stop at the menu, so the window's shortcuts (Space plays and pauses)
  never see them.
- **Keyboard.** No key is printed on a control. `SHORTCUTS` lists each with its label and group, one
  `window` listener (`shortcuts.handle`, in `Shell`) runs them, and a dialog draws the same list:
  Space, `/` and Ctrl or Cmd+K for search, `?` for the list (also "Keyboard shortcuts" in the avatar
  menu), Escape, and the list keys. A key typed into a field is the field's, except Ctrl or Cmd+K,
  and Space on a button, link, slider or menu item is theirs. Entries without a `run` (the list
  keys, Escape) are handled where they happen and listed for the
  help. Escape also closes the phone's player, as Back does; Delete removes the selected rows
  of an editable playlist.
- **Phones** (up to 767px). The tab bar is Home, Search, Library and the avatar, which opens `/me`
  (the user's playlists, New playlist, and a gear to `/settings`; each settings page leads back there
  with a Settings link at its top, as an installed app on an iPhone has no system Back); `/library` lists destinations
  only, `librarySections` (every section but Home) and the tag types, and its tab is current on
  them. The current tab is drawn in the accent and bolder, the avatar with a ring when `/me` or a
  settings page is open, and in forced colours the current tab is outlined. There is no top bar. The mini-player sits above the tab bar and opens the phone's player
  over the page; the queue and the lyrics are its tabs, and the other panels and menus are
  full-width sheets. Nothing is only for touch or only for a mouse.
- **Left out.** Windowing of long lists (they page in as before), preferences that follow the
  account (the API has none), play-history shelves and recommendations, View Transitions, a song
  page, dragging the phone's player closed, and any new dependency but the bundled typeface.

Expected variants, and what each costs: a **collection kind** is one entry in `COLLECTIONS` and a
two-file route; an **action target or action** is a `Target` case and entries in `actionsFor`'s
registry; a **settings section** is one `SETTINGS` entry and a route folder; a **theme or accent**
is one token block in `app.css` and its name; a **card shape** is one `Shape` and its CSS in
`Artwork`; a **right panel** is one panel name and its component in `Shell`.

## Not built yet

These are client work still to do: virtualized lists beyond the queue panel's (the other long
lists page in as you scroll), loudness normalization, and account preferences.
Grid/list view, theme and the other appearance preferences (*Interface* above) are per-browser for now.

## Catalog worker

The device keeps a copy of every library it can reach, in SQLite on the browser's private file system, so pages, search and queue building work offline ([ADR 0008](../adr/0008-sqlite-device-catalog.md), `design/general.md` §3.1). `src/lib/api/client.ts` stays the one module pages call: it sends catalog reads to `catalog/read.ts`, which asks the worker and gets the JSON the server would send.

- **One owner tab.** The browser's file handle for the database belongs to one dedicated worker and is exclusive, so each tab asks for one Web Lock, and the tab that holds it runs the catalog worker (`client.svelte.ts`). The other tabs send their requests to it over a `BroadcastChannel` and get answers back (`router.ts`), and the queue worker reaches the catalog the same way. A request with no answer when a new owner announces itself is sent again. The owner opens the database only after it holds the lock and releases the pool before it gives the lock up. A new owner opens the files with retries, since the old one may still be closing; Chromium releases a terminated worker's files at once (a new worker opened them in about 75 ms after one was killed mid-apply, within the first try). When the owner closes, the browser hands the lock to another tab. An owner whose tab is hidden hands over only to a waiting tab that is in view, and only while no snapshot is downloading: tabs tell each other over the channel when an owner is hidden and when a tab in view waits, so on a desktop with several tabs a switch to another site, or to a tab that is not waiting for the catalog, leaves the worker where it is. A waiting tab that goes out of view leaves the queue for the lock and joins it again when shown, so the lock only ever passes to a tab in view; a tab out of view takes it only when no one holds it. This is needed because no browser sends `pagehide` for a tab switch and iOS sends nothing when a tab goes to the background. An owner also lets go when Chromium freezes its page, stopping its worker without waiting for it so the lock is released before the freeze, and takes part again when the page resumes. A tab that was signed in at its last visit joins the election before its first page loads (`preconnect`), so a launch at a deep link offline finds the device's copy coming. The owner gives the lock up if its worker has not opened the files within 20 seconds, then joins the election again behind any tab waiting, so a tab alone tries again, and it waits 3 seconds for the worker to release the pool before it stops it anyway.
- **Tabs hold the owner's state instead of asking for it** (`router.ts`, `protocol.ts`). The owner publishes `{ protocol, user, serving, heavy, libraries }` on the `jewelcase-catalog` channel. `libraries` holds, for each library, whether it is on the device, whether a catch-up is being applied to it, whether its search index is built, whether its downloads can be read (`downloads`) and, if its snapshot was left for want of room, what that needs. How the downloads are going is a `progress` message of its own, so it does not make tabs re-read the state. The worker sends it whenever it changes, and the owner publishes it when it starts serving, when it stops (`serving: false`, before it lets go of the pool) and when a tab that has just joined asks with `who`, as a tab restored from the back/forward cache or unfrozen also does, since it may have missed what was published meanwhile. The progress also says whether the device holds at least one complete file (`holdsFile`, a file kept for the grace after a library change and one whose audio the server replaced included, which the counts leave out); an engine that holds nothing says so once, reading no library. An owner that stops serving forgets the progress it published, so owning again repeats none of it to `who`. Every tab keeps the last state as reactive state, so whether a library is on the device, whether its index is built and what Offline and downloads lists are read with no request. `heavy` is set while the worker is inside one call that holds it for seconds, a snapshot install's copy or an index build, and online reads skip the device meanwhile. A tab treats an owner that is not serving, or serves another account, as no owner; the owner itself refuses a query from another account's tab and leaves the election if its own session has gone. The worker answers only `busy`, whether a snapshot is downloading, ahead of its queue of work. Each tab also says what its player is doing with a stream (`streaming`, with the tab's ID): `waiting` for one to load or buffer, `playing` one, or `none`, which a paused or stopped player and one playing the device's own copy say. It says it again to a new owner. The protocol's number is `PROTOCOL` in `protocol.ts`, raised by one whenever an ask or message between tabs is added or changes shape. The owner keeps each tab's word and tells its worker whether any tab waits, which pauses the downloads. Asks about the downloads of a library (`pin`, `unpin`, `downloadsSummary`, `downloadStatus`, `downloadsUsage`, `local`, `extras`, `repair`) go to the owner like a query and are refused for a tab with no account, since whichever account owns the device would answer it. `local`, `extras` and `repair` go on only for a library the device holds, which is what the owner last said where the server can be asked and a wait for the owner, as a read makes, where it cannot; otherwise they fail at once, and the player streams and the page asks the server (`client.svelte.ts` `download`). A tab says `waiting` only once it holds a Web Lock of its own, on which the owner queues, so the wait ends when that tab says otherwise, closes or crashes and the lock goes.
- **A request is answered only to the tab that asked.** It carries an ID and the name of the asker's own reply channel (`jewelcase-catalog-reply-<random>`), and the owner answers on that channel alone, so no other tab or worker hears the answer. The owner keeps a reply channel open until it has been idle for 60 seconds. A request with no answer is given up on after 10 seconds, or sooner where the caller sets a shorter wait, and one still waiting when a new owner announces itself is sent again. Every message carries the protocol version. A tab that hears another version treats its sender as no owner: online, its reads go to the server, and offline the page says the app needs updating; an owner of another version is noticed only when it speaks. The lock's name does not change with the version, so two builds never open the pool together.
- **Deadlines.** An online read waits 1.5 seconds for the device. If the owner has not answered by then the tab takes it as gone, so the reads that follow go to the server at once, until the owner says it is there: the tab asks `who` and believes the reply. A read of a library that is applying, or made while the owner is `heavy`, goes to the server without asking. Where the server cannot be asked (offline, working offline, or a request that has just failed for want of an answer) the read waits for the device. If no owner is serving yet it waits up to 5 seconds, and only when the device holds the library, which an app launched offline at a deep link knows from the libraries it kept for the account in local storage while an owner served; a library not on that list is answered at once as not on this device. The timers are on an injectable clock, so the specs run them by hand.
- **One file per library.** Each library is its own SQLite file (`lib-<library>-<generation>.db`) in the `sahpool` VFS, and each file holds its own feed positions and the account's: the library feed's position, its staged pages, and the account feed's position, each with the epoch of the server's run its latest page came in, with only that library's playlists applied. A marker in the file says it is complete and belongs to the signed-in account, and a file of another account is deleted. Replacing a library's file replaces its feed positions and playlists with it. The pool is sized for four files a library (its file, its sidecar and their journals), two more for each import under way, and a spare.
- **A first sync is a file.** A library with no copy on the device downloads the server's gzipped snapshot, as it is sent, into a plain OPFS file outside the pool, named for the library and the snapshot's ETag. The worker then inflates the file into the pool in one local loop, since the pool's import holds the whole pool, sized from the database's own header and hashing the gzip as it goes, and deletes the download. That loop cannot yield, so it holds the worker in one piece: about 1.8 s at 500,000 tracks, 6.7 s throttled, during which reads wait for it or go to the server, as during an apply. The file is published only if the hash is the snapshot's ETag and gzip's own checksum holds; a mismatch, or a gzip that will not inflate, is discarded and downloaded again. A download whose body breaks off, because the network went or the worker closed, is kept: the next try (a `hello`, or the next worker's start) asks for the rest with `Range` and `If-Range`, and appends a `206`; a `200` means the server's file changed, and the download starts over. A start keeps the downloads of libraries not yet on the device and deletes the others, and an account pull deletes those of libraries the account no longer reaches. The snapshot's response carries `X-Jewelcase-Schema` and is never kept in the browser's disk cache, and a tab whose build has another schema stops syncing that library until it reloads. The server builds the snapshot's indexes after copying the rows, which is faster than keeping them up while it fills. The new file is swapped in by generation, so nothing shows until the swap and a library is never partly there. The account feed is pulled from the start into the new file before it is swapped in, and the library feed from the snapshot's position. The log's writes are then made on it, and once it is swapped in the account feed is asked once more: a write the server answered during the download had left the log when it was read, and the pages asked for before that may predate it. Before it downloads, the worker asks `HEAD /libraries/{id}/catalog` for the gzip's size (`Content-Length`) and the database's inflated size (`X-Jewelcase-Database-Size`) and compares what the download needs with the browser's storage estimate, its quota less its usage: the gzip less any part already kept, plus the database, plus 16 MiB for the journal the file keeps between transactions (`#room`). A download of another snapshot kept from an earlier try is deleted first, since the import would delete it. If the device has less, nothing is downloaded, the shortfall goes into the library's state for Offline and downloads, and the library is tried again at the next start or `hello`. The check is made again after a `503 catalog_building` wait, since a new server's first answer has no sizes; a browser with no estimate, or a server that gives no sizes, is not checked, and a full disk partway through is still reported as a quota error. A library already held that has fallen too far behind to catch up, and whose new copy would not fit, catches up through the feed instead, however long that takes. A download costs the gzip's size of temporary disk besides the new copy and its journal: about 127 MB and 360 MB (376 MB when every track has lyrics) at 500,000 tracks, so the check wants about 500 MB free. Libraries already on the device keep catching up while a new one downloads.
- **Catching up.** The worker pulls the library's feed and the account's on start (when online), on every realtime `hello` and on every `libraryChanged` or `accountChanged` hint. Pages of 1,000 changes are staged and committed as they arrive, so a closed tab resumes where it stopped. Each request sends the epoch the file holds for that feed with its position, and staging a page keeps the page's epoch, so a server restarted mid-catch-up is followed on and a restored one refuses the position (`410`). Once the head is reached a small catch-up is applied in one transaction. A big one is applied in slices, each its own transaction and each sized from the time the last took to hold the worker for about 50 ms (never fewer than 50 changes, since a commit costs a flush however few it holds; at 500,000 tracks a change costs 0.3 to 0.5 ms, and about 1 ms with the CPU throttled), and the worker answers between slices: a read of another library, a question of state or a pull of another feed waits for at most the slice under way. The worker's shell hands each read to the sync in turn but answers it whenever it settles, so a read that waits, for an index build or an offline apply, holds up neither other reads nor a hand-over; a read the hand-over cuts short is left unanswered, and its tab asks the next owner. The library being applied is never read part-way: pages read it from the server, and offline reads wait for the apply to finish (a page says whether it is offline with each read). A slice cannot be shorter than the disk lets it: on a btrfs disk the worst slices at 10% and 25% of 500,000 tracks take 0.6 to 0.9 s whatever their size, and a slow disk can stall a single commit for seconds (3.8 s was seen with the CPU throttled), outside what slicing bounds. An apply left part-way, because the tab closed, is finished when the worker starts, and one that fails counts as damage and is rebuilt from a snapshot, except when the device is full: then the copy stays, the error is reported, and the apply is finished on a later pull. One pull runs per feed at a time, and the worker keeps the highest position it has heard of, so a hint that arrives during a pull starts another when it ends. A catch-up that has pulled more than a tenth of a library's entities downloads the snapshot again, and never imports one at or below its own position. When the server's snapshot is not yet newer than the device's, the worker asks for it again a few times before it falls back to the feed. Each account pull re-reads the library list, so a library the account gained is downloaded and one it lost is deleted, and a hint for a library not on the list starts an account pull. An `accessChanged` message, sent when an admin changes the account's role or libraries, starts an account pull too, and the root layout runs its load again (`invalidateAll`) so the page shows the libraries and role the server now gives; a connection that was down missed any such message, so at every `hello` the layout reads the account and the library list and runs the load again only if the account, its role or its first library is not what the page shows, since a load run again rebuilds every list a page made from it, from its first page; a load run again keeps the realtime connection, which is keyed on the account. A player holding a track of a library the account lost stops there.
- **The device database is set up for a pool where every commit is a flush** (`Catalog::tune`, on every open, in `crates/catalog-wasm`). `locking_mode` is `EXCLUSIVE`, since one worker alone has the file open, which saves the lock traffic of each transaction. `journal_mode` is `PERSIST`, so the rollback journal is zeroed and kept rather than deleted and created again, and `journal_size_limit` is 16 MiB. `cache_size` is 32 MiB and `temp_store` is `MEMORY`, so a temporary table never spends a pool slot on a temporary file. `synchronous` stays `FULL`: `NORMAL` measured no faster here (see below) and risks a corrupt file that nothing on the device would notice. Prepared statements are cached 64 at a time. The device schema's version is `SCHEMA_VERSION` in `crates/catalog`, and every sort index ends at its sort key, with no trailing `id`: the row's own ID orders ties, serves a descending walk and a cursor's seek (`design/database.md` §4). Staged changes are a rowid table. A test reads the settings back after open, and another checks that every list's every sort, order and cursor walk is one index range with no temporary B-tree, leads excepted.
- **Reads cost what they return** (`design/database.md` §4): a tag-filtered page that walks a sort's index reads it in windows and leads from the smallest tag when the walk runs over its budget, a counted total is remembered, a page that leads from a tag or an artist sorts only IDs and keys under its `LIMIT`, and a recipe from a large tag filters the index walk against the tag's IDs in Rust.
- **An answer is written to JSON once.** The catalog builds each answer as one string, straight from the rows with no tree of values between, and the worker posts that string to the page, which parses it once (`query::answer` in `crates/catalog`).
- **A copy that cannot be trusted is replaced.** A library the account lost, sign-out, a file of another schema version, a hash that does not match, a corruption error from any query, a failed open, or storage the browser evicted (iOS does) each delete the copy and start again. A `404` from a feed does the same. A `410` downloads the snapshot again, and the old copy serves until the new one is swapped in. A snapshot of another schema version stops that library's sync until the tab reloads, keeping the copy for offline reads. Raising the device schema version also replaces files kept in an older format, such as positions without epochs. The device never runs `quick_check`: it would block the worker for tens of seconds at 500,000 tracks. Sign-out in any tab wipes the catalog for all of them. With no private file system (Safari's private windows) the worker answers nothing and pages read from the server. The page asks the browser to keep its storage and reports a full disk as a quota error. If a library the device listed for the account the last time an owner served has no file at the worker's start, for no reason the worker knows (an older schema, a file of another account and a failed start are known), the user is told once that the library is no longer on this device and will be downloaded again. A browser that clears a whole origin looks like a new device and is not reported.
- **Device data belongs to one account** (`requirements/offline.md` §9). The device wipes its catalog, kept images, queue lists, kept account details and sync log when a person logs out, when the server ends the session (a `sessionRevoked` message of any reason, or an answer `unauthenticated` or `session_revoked` to a request from a device that had an owner), and when another account signs in, which is compared with the owner the device kept, before anything of the new account is kept or connected. Only a session the server ended for `credentials_changed` or for no reason keeps its downloads, unreadable without the key (*Downloads*, Lifecycle). A server that cannot be reached wipes nothing. A tab can outlive its account's session (frozen, hidden, or deaf to the sign-out): a signed-in page reloads as soon as the device's owner is another account than the one it shows, checked on a change of the owner key, on `pageshow` from the back/forward cache, on becoming visible and on `resume`, at its start only where its own load claimed the device, which another account's sign-in has taken since, never twice for an owner it already read, and never for no owner (`stale-account.ts`). The sync log's sender, the request that sends a closing page's last play and Profile's Log out act for the page's account only while the device is that account's, or no one's and the page has never seen it that account's (`mayActFor`, which learns it from the page's claim and each read of the owner): a page whose account the device has lost, to another account or to a wipe under way, sends nothing and its Log out reloads instead, while a browser with no storage, or whose storage refused the claim, still sends and logs out. Where the server ended the session, the unsent plays and changes the log holds are counted first, and the login page says once how many were discarded. Like a logout, a session the server ended then reloads the page at the login page, so nothing of it, playback above all, stays in the page's memory. A visit to `/login` with a good session goes back to `/` and wipes nothing. One thing outlives a session the server ended for `credentials_changed` (a password change, a reset or a suspension, by the Problem or the socket message) or for no reason: the device's ID, kept under `jewelcase-reclaim` while an owner is recorded, so a second tab's sign-out keeps it too, and sent as `deviceId` with each login until one succeeds, so the browser returns as the same device (`last-known.ts` `reclaimedDevice`, `clearReclaimedDevice`). Profile changes the password (`changeMyPassword`); a wrong current password, a weak new one or the limit is an error on the form, never a session end. A wipe that did not finish (a worker or a database that did not answer, a connection that holds the log, a refused cache deletion) leaves `jewelcase-wipe-owed` set, and every load, the login and public pages included, finishes it first. A signed-in load that cannot finish it claims the device for no one: it keeps and connects nothing, so no catalog, log, queue, playback or service worker is told of the account and the server alone serves it, and the next load tries again.
- **Logging out offline still logs out.** The Profile section first sends what the log holds if the server answers within 3 seconds, and if anything is left asks "N plays and changes haven't reached the server. Log out anyway?", deleting only on yes. It then writes a `jewelcase-logout-pending` marker, wipes the device and asks the server to end the session, waiting 3 seconds. A marker still set means the server has not been told: the app shows only `/login`, with no redirect into the app, finishes the wipe as every load does, in case the page closed before it was whole, and sends `POST /auth/logout` the first time it is online. A login tells the server first, then clears the marker. The session is an HttpOnly cookie, which only the server can end, so the marker is the only record of a logout made offline.
- **The caches are per account.** Kept images are in `images-<user>`, and the queue's lists are in the `lists` store of the account's database; the account details and the libraries held are in local storage under keys that carry the account, beside the ID of the account the device belongs to. The page tells the service worker who is signed in (`postMessage`), the service worker keeps that in its own cache, `jewelcase-signed-in`, and with no account known it caches no image. A message naming another account deletes every other account's image cache. A new service worker deletes the caches older builds kept queue lists in, which no sign-out reaches any more: the unscoped one, and each account's `queue-lists-<user>` from before the lists moved into its database. A library the account loses has its file, images and queue lists dropped together, the lists by the catalog worker, which opens the account's database for it and lets go of it after. Every signed-in answer names its account in `X-Jewelcase-User`, and the worker checks it on each answer it acts on: one naming another account, as a session signed in elsewhere since gets, is pulled, applied and deleted on in no part, a `404` included. It never asks `GET /me` first.
- **Where a page reads from** (`catalog/read.ts`). A library not fully on the device reads from the server, and offline the page says the library is not on this device yet, never part of it. A library on the device reads from the device alone, at once, even while a catch-up is being pulled, and the catch-up's changes replace what is shown in place; only while a big apply is under way does an online read go to the server, and an offline one wait. Where the server cannot be asked, or a request has just failed for want of an answer, the read waits for the device instead. A query the device fails reads from the server when online, and a page that needs the server says so when offline. A device refuses a playlist read or a recipe whose tracks have not all arrived, instead of showing a shorter list, and the page reads it from the server. Writes are mutations of the sync log (*The sync framework*): they change the device's rows at once and reach the server in order; a playlist edit's conflict check reads the playlist from the server alone, never from the device, because a device that is behind would send a stale version.
- **Live changes.** After a commit the worker announces that the library changed, to every tab, naming the kinds of rows that changed: tracks, albums, artists, tags, playlists, liked and hidden (`kinds.ts`). The sync reads them from the feed entries it committed: a track, album, artist or tag entry names its own kind, a hidden-track entry names hidden, a playlist or playlist item names playlists and also liked where it is the account's Liked Songs, and a snapshot swapped in, or an entry of a kind it does not know, names every kind. Each list declares the kinds it depends on (`DEPENDS` in `live.svelte.ts`): a track list tracks, albums, artists, tags, hidden and liked; an album list albums, artists, tracks, tags and hidden; an artist list artists, albums, tracks, tags and hidden; a tag list tags, tracks and hidden; the list of playlists playlists, tracks and hidden; and one playlist's page playlists, tracks, albums, artists, tags, hidden and liked. So a like reloads a track list and a rename of a playlist does not. A page that shows the list reloads in place (`live.svelte.ts`), once for each burst, a second after the first announcement. A reload re-reads the loaded rows in pages of 1,000 and compares each page with the rows it replaces as it arrives (`Paged` holds them with `$state.raw`): the rows before the first page that differs keep their identity, the rest are taken as they come, and a reload that finds nothing new keeps the array itself, so a selection, a drag and the scroll position survive a scan that goes on for minutes. Every tab counts the announcements it hears for each library and kind (`changes.ts`), and a route's `load` takes the count before its first read and passes it on as `since`, so a change announced between that read and the moment the list starts listening reloads it once at once. An open playlist follows the account feed alone; the realtime `playlist` message is for third parties. A playlist edit queued or being sent from this device holds a refresh back until the server confirms it or refuses it.
- **Search** goes to the server when it is reachable and to the device when offline, when the server fails, and when the server has not answered in 1.5 seconds and the device's index of the library is already built. A device asked in place of a slow server is asked the search as it is and told the server is only slow, so it starts no lyric index for it: it searches lyrics only where the library's lyric index is already ready, and otherwise says that lyrics were not searched (`lyricCoverage`, *Lyric index* below). A lyrics section is not asked of it while the server is only slow, since it has no names to answer with. Without its names index it keeps waiting for the server: building an index online would spend the worker's time on a server that is only slow. If the device answers first the server's late answer is dropped. The worker builds the core's index from the device database in the background when the app goes offline or starts offline, for the library on screen, and otherwise the first time the device answers a search, which waits for it. It rebuilds after any change to the library's rows (the server only after a name changes), no more often than the server does (a rebuild waits ten times as long as the last one's work took), so a scan costs the worker a tenth of its time at most. A playlist edit does not stale the index. The worker keeps one index, since search covers one library at a time: building another library's lets the first go, and a rebuild lets the old index go before it starts, because WebAssembly memory never shrinks and whatever a build holds at its peak stays the worker's. The index is a few flat arrays, built from the rows as they are read, in slices of about 50 ms like an apply: reads of other libraries are answered between them, and the worker tells the page it is busy from the build's start to its end, so online reads go to the server meanwhile. The build's last step, merging the sorted runs, is in budgeted steps too, and the first slice is 2,000 documents' worth of work and each next is sized from the time the last took, up to about a million. Builds go one at a time with a pause between, so two libraries' searches each get their turn and neither build drops the other's index. A commit to the library mid-build restarts the build once the apply is over, since the rows are then of two versions. The device holds the same names the server indexes, so search says nothing of their coverage; its lyrics are the ones it has downloaded, searched through a lyric index of their own (*Lyric index* below), and its answer says when some were not searched (`lyricCoverage`). At 500,000 generated tracks in the browser, a build takes 0.65 to 0.7 s unthrottled and 2.6 to 3.4 s with the CPU throttled (about 4.5 times), and holds the worker for at most 76 ms at a time (192 ms throttled); a rebuild takes about 0.65 s and 2.6 to 2.8 s. The worker's WebAssembly memory, SQLite's included (its page cache is 32 MiB), is about 92 MB after three rebuilds, of which the index keeps about 27 MB.
- **Queue.** Starting or adding a recipe resolves on the device with the same SQL as the server, hashes with the core and attaches at once ([`design/queue.md`](queue.md#7-where-it-is-built-and-what-is-not-yet)). The server's snapshot names its own list, and the list is downloaded only if the hashes differ. Offline, a start gets the full list rather than the rows the view held, and lists stay in the account's database, kept for the account. A search recipe resolves on the device only when the app counts itself offline. A queue row for a track the device does not hold yet asks the server.
- **Measured at 500,000 tracks** (the browser's whole CPU throttled by a cgroup quota to about 4.5 times slower as a phone's stand-in; a library with a random ID, art and placeholders, built as the server builds it): the worker answers its first query about 150 ms after it starts unthrottled and 1.1 s throttled, most of it compiling the module (0.4 s) and the first query on a cold cache (0.4 s). A sorted page or a deep keyset page takes 2 to 3 ms unthrottled and under 25 ms throttled at the median, with first reads up to 28 ms and 55 ms; a tag total counted from two tags 24 to 25 ms and 93 to 100 ms at the median, its first read 105 to 107 ms throttled; and resolving and hashing a 500,000-track recipe 130 to 190 ms and 470 to 680 ms. The database is 359.7 MB, half of it sort indexes (16 MB more when every track has lyrics, for the index of the tracks that have them), and 126.6 MB gzipped on the wire; importing it takes 2 to 3 s unthrottled and 7 to 9 s throttled. The catch-up, slicing and `synchronous` figures below were measured on an AMD Ryzen 7 5800X desktop under Linux. Catching up feed changes costs about 0.3 ms each in the worker on a memory-backed disk, and the catch-up of 1%, 5%, 10% and 25% of the library took 3.9, 22, 60 and 119 s unthrottled on a btrfs disk, measured before the apply was sliced; throttled and sliced, 1% took 12.7 s and 5% 65.9 s. The longest time a slice held the worker at 1%, 5%, 10% and 25% was 56, 124, 573 and 791 ms on that disk, with a 99th percentile of 56.5, 59.4, 99.3 and 132.3 ms; on a memory-backed disk at 10% and 25% the median hold was 49.8 to 49.9 ms, the 99th percentile 52 to 53 and the longest 55 to 57. The tail on a disk comes from its stalls, not from the slice's size: a throttled run once stalled a single commit for 3.8 s, outside what slicing bounds, and the 99th percentile at 25% misses 100 ms unthrottled. Setting `synchronous` to `NORMAL` measured no faster than `FULL` (3,812 against 3,889 ms at 1%, 61.7 against 59.6 s at 10%), which is why it stays `FULL`. The benchmark is in `e2e/catalog-scale.bench.ts` ([`CONTRIBUTING.md`](../CONTRIBUTING.md)).

## Downloads

Downloads are kept by the catalog worker of the owner tab, in `src/lib/downloads/` ([ADR 0009](../adr/0009-encrypted-opfs-downloads.md)). The requirements are [`offline.md`](../requirements/offline.md).

### What is stored where

- **Audio** is one file per track in the origin-private file system (OPFS), under `audio/<user>/<library>/<shard>/<track>`, sharded by track ID so a directory stays small. **Art** is two renditions per wanted image (256 and 1024 pixels, `ART_SIZES`), each its own file under `art/<user>/<library>/<shard>/<image>-<size>`, and never trimmed as the image cache's 2,000 are.
- **Download rules** are in a sidecar SQLite database per account and library (`dl-<user>-<library>.db`, schema version 1, `crates/catalog/src/downloads/schema.sql`), attached to the library's connection as `dl`, so the tables outlive a snapshot swap and a password change. A sidecar a newer build wrote is left untouched. `pins` holds what the user asked for (a track, album, artist, playlist or whole library); `downloads` holds a row per track with `wanted`, a state (`queued`, `downloading`, `done`, `failed`, `unplayable`), the audio and extras revisions held, the size and the ETag; `art` holds the images wanted and held; `lyrics` and `waveforms` hold the API's JSON as sealed bodies; `state` holds named values such as the key's check value; `download_totals` is kept by triggers, so no render adds up the rows. The sidecar is the only copy of the user's pins.
- **The account's key** is in IndexedDB (`jewelcase-keys`) as a non-extractable key. The budget is in `localStorage` (`jewelcase.downloadBudget`), shared by the browser's tabs.

### Reconcile

`wanted` is derived, never counted: a track is wanted when a pin reaches it (its own, its album, an artist on it, a playlist holding it, or the library), it is not hidden, and it is not missing unless its file is already held. Each feed slice reports the IDs it touched, and `reconcile(touched)` recomputes `wanted` for the tracks they reach in its own transaction on the sidecar. A change on the account's side that leaves no row behind (a playlist removal) is found by comparing the pinned playlists' and hidden tracks' IDs before and after it. A pin or unpin only records the pin; a `sweep`, the same statements over everything, works out its tracks, and also runs at start and after a snapshot swap; with no pins it writes nothing. Both run in slices sized like a catch-up's.

**The deletion gate.** Files of tracks no longer wanted are deleted only when nothing is in flight for the library: no feed being applied, no sweep pending, and no write of the device's own the server has not answered. So a playlist deletion the server refuses, or the user undoes, costs no download. Removing a download is the user's own instruction and skips the last condition. A track a change in the library leaves out waits a day before its file goes, since a scan re-creates a retitled album a batch at a time and the pin follows only once the old album is gone; one left out by an unpin, a playlist change or a hide goes as soon as the gate allows.

### The engine

It fetches one file at a time with `Range`, from the bytes already held, encrypts each block at its offset and writes it through a synchronous access handle. A changed ETag or a `200` restarts the file, since the server does not honour `If-Range`. Lyrics and waveforms are fetched ahead of the audio, up to 100 tracks a request. The queue pauses offline, when the device is full, when the next file would pass the user's budget, and when the server is down, each shown with its reason; only a file's own failure backs that file off. It also pauses while the player waits on a stream, with no reason shown since the wait is over in moments: the request under way is cut, and a file goes on from its bytes once the queue resumes. It is one of the sync's runs, so a hand-over waits for it. Files of unwanted tracks are deleted a few at a time between downloads, and a whole library or account in one recursive delete.

**Checked at a start.** Before a library's first file of a run, a row a closed worker left `downloading` is queued again. If the library's files were written under another key than the one held, they are deleted and every row queued again. Otherwise rows and files are checked against each other from the files' names alone, in slices: a row held whole whose file is gone is queued again, and a file with no such row is deleted. A short file is not found here; the route answers `short` when it is played, and the player repairs it. A file is checked as it is written too: a resumed answer must carry the ETag and total the row recorded, and one with no strong ETag is refused.

### Encryption

One random 256-bit key per account, kept by the server and not rotated by a password change, is fetched by `GET /me/download-key`. No worker holds it in memory beyond the use in hand: the service worker reads it from IndexedDB for every request, and the engine reads it when a run starts and drops it when the run ends. Audio and art files are a small header (a version, a random nonce, a media type and the key's check value) then AES-CTR ciphertext, so any byte range decrypts alone; lyric and waveform bodies are a nonce then ciphertext. The key is cleared first at every session end, so a wipe cut short leaves nothing readable. The check value tells a key that is not the one the files were written under, and the library is then queued again. The catalog is not encrypted ([ADR 0009](../adr/0009-encrypted-opfs-downloads.md)).

### Playback

`choose` (`choose.ts`) gives the player the complete local copy when the device holds one and a service worker controls the page, else the stream while `connectivity.canStream`, else nothing, which passes the track over (*Player*). The local source is `/local/<library>/<track>`, which the service worker answers for the signed-in account and a library it was last told the account reaches, by reading the key from IndexedDB for each request, opening the file and decrypting: a `206` of at most 4 MiB for a request with `Range`, a `200` streamed whole for one without, a `416` past the end, and a `404` with a reason header (`no-file`, `short`, `no-key`, `wrong-key`, `no-account`, `no-library`) when it cannot. A local load that fails makes the player ask why; a missing or short file is downloaded again and the stream plays meanwhile where one can be had. A page's read of a track's lyrics or waveform (`getLyrics` and `getWaveform` in `api/client.ts`) asks the owner for the device's copy first (`extras`) and goes to the server where the device holds none, no key opens it, the owner or library is not there, or, online, the copy is known to be behind the server's. A copy the device holds whole but knows to be behind the server's, a file whose audio the server replaced (its row queued again, its fetch not begun) or lyrics and a waveform, is used offline and not online (D96): offline it plays or shows as held, and its row does not read "Not on this device"; online the server's is asked, and the engine replaces the copy when it can. Online is the owner's catalog worker's view (the browser online and not Work offline), and the worker withholds such a copy itself (`local` and `extras`), so `choose` is not the only decider of where a song plays from: with the browser online and the server out of reach, a copy known to be behind is not offered, and the song is passed over and the read fails as for a track the device holds nothing of. A track the browser cannot decode twice is `unplayable`. It needs iOS 18 or later, where a service worker can reach OPFS, and exists in production builds only.

### Lyric index

A library's downloaded lyrics are indexed for search in a lyric worker of its own (`lyrics-worker.ts`), a module worker with its own instance of the core's module (`crates/core-wasm`) and one `LyricSearch`: building an index can take hundreds of MB of WebAssembly memory, which only ending the instance gives back, and a build that cannot grow poisons its instance, which would take the catalog down with it. The page imports the lyric worker's script (`?worker&url`) and the core module's URL and sends both in `init`, so the build lists them with the page's files and the offline shell holds them; the catalog worker starts lyric workers with `new Worker(url, { type: 'module' })` and passes the module's URL on in the first message. Its side is `lyrics.ts`.

- **When one starts.** At the first `search`, or lyrics `searchSection`, the catalog worker answers whose lyric plan (`lyricPlan`) says it searches lyrics, in a library whose sidecar is attached and holds a lyric (one row read, no body opened). The search that starts it is answered at once; the build runs beside it. Never at a start, by a search under three letters or of names alone, or while the server is only slow. With no key kept nothing is built and the index is `failed`. One lyric worker per library searched, with no rule between libraries.
- **How it is fed.** The build is one of the sync's runs, so a close waits for it. It reads 100 sealed lyrics at a time (`heldLyrics`), opens them, posts the slice and waits for its acknowledgement, so no more than one slice is ever queued, then lets the worker answer what came meanwhile. After every wait it checks the library's file is still the one it began with and the build was not ended, before any call on the file. The lyric worker adds each slice and lets go of it; it keeps no lyric text. Nothing of an index or of opened lyrics is written anywhere.
- **When one ends.** Its worker is terminated and the library's index is `none` again, so the next lyric search builds it again: five minutes after the later of its build's end and its last search that was not asked for a slow server (never while it builds); when the engine stores a request's lyrics and waveforms, or queues the library's rows again (new lyric text or a new key); and when the library's file is closed, swapped for a new snapshot, discarded or lost. A forgotten track does not end it. A sign-out or a switch of account closes the sync, which ends every lyric worker.
- **When one fails.** A throw in the lyric worker, an `error` event or a body that will not open ends the worker and leaves the index `failed`: the catalog goes on answering, and the library is not built again until the engine next changes its lyrics or the catalog worker starts again. The lyric worker says only that it failed, never what threw, since a parse error can quote a lyric, and nothing of it is reported.
- **How a search uses it.** A `search` or `searchSection` the catalog worker answers asks the catalog's `lyricPlan` whether it searches lyrics; one that does not is one `query`, as any read. One that does is answered as the library's index stands, after the rule above may have started it: ready, in steps (the window of matches from the lyric worker, under the plan's sets, cursor place and limit; the sealed lyrics of the window's tracks read by ID and opened with the account's key, a body that does not open left out; `lyricAnswer` with the window and those texts); building, the names and `indexing`; failed, or no key kept, the names and `partial`; none (nothing held, or the sidecar not attached), `lyricAnswer` with an empty window, so `partial` exactly where a kept track's lyrics are not held. One asked for a server that is only slow starts nothing and moves no idle time: with the index ready it is answered in the same steps, and otherwise, a worker that ends while it waits included, with `lyricUnsearched`, the names and `partial` exactly where a kept track has lyrics. The plan is kept until the answer, which reads none of the kept tracks again, and let go of however the search ends. After each wait (the window and the key, the opening) it looks again before any call on the file: where the file is no longer the library's, is broken, has an apply begun or committed, or the index is not the one it asked or no longer ready, the search starts again from the top, which refuses it or waits as any read does. A `search` whose names index was let go of meanwhile, as another library's search does, has it built again before the answer and keeps its window. Nothing opened is kept past the answer.
- **What the search page shows.** An answer's `lyricCoverage` is said where lyric matches are or would be, on All and on the Lyrics tab, in muted text: `partial` says some lyrics were not searched on this device; `indexing` says lyrics are being made ready to search. While the Lyrics tab's answer says `indexing` it shows that notice in place of "No lyrics match", since nothing was searched yet. While the answer shown says `indexing`, the page asks the same search again (`invalidate` of the search load, once per burst as `reloadOnChange` gathers them) when `downloads` is announced for its library, so the matches show with no keystroke, in the owner's tab and in any other; while it says anything else, a `downloads` announcement asks nothing. An answer with no `lyricCoverage`, as the server's, shows no notice.
- **What it tells.** Every end of a build, whether it succeeded, failed or was ended, is announced once for its library as a change of `downloads`. `lyricState(library)` says `none`, `building`, `ready` or `failed`, and `matchLyrics(library, ask, slow)` asks a ready index step one of a search, moving its idle time unless the search is asked for a slow server.

### Lifecycle

A sign-out the person did not choose, with `credentials_changed` or no reason, clears the key and the catalog, image cache, lists and sync log, and keeps the files and sidecars, which it never opens; the tab that owns the catalog is asked `signOut` with `keep`. Any other end deletes every account's audio, art and sidecars as well. A second sign-out of a session already ended (another tab, or the socket after a failed request) has no owner recorded and keeps what the first kept. A start as any account deletes the audio, art and sidecars of every other account before it keeps anything, whichever page signed it in, and a browser that keeps no local storage runs without the catalog. A tab that hears its own account's session end while another account owns the device only leaves the catalog: it deletes nothing, marks no wipe and clears no key. `jewelcase-wipe-owed` holds `keep` or `all`; it is written before a wipe starts, never lowered from `all` to `keep`, and cleared only when every part has finished, a `keep` wipe clearing only a `keep`, so a load that finds it finishes the wipe in that mode before a next sign-in is kept. A value this build does not know is finished as `keep`. The sync log is deleted only once the worker that reads it has answered, so a read it makes on its way out cannot make the log again. The key is cleared first, and a key fetched across the clearing is not kept. A library the account no longer reaches loses its sidecar, audio and art, however the device learns of it: each account pull compares the libraries it holds anything of (a file, a sidecar, a directory of audio or art) with the list it just read, and deletes the rest, also after a kept-downloads wipe, where only the sidecar and files are left, and before any of them could be attached again. An open app hears `accessChanged` and pulls at once, so a revoked library goes without a reload. A pull asked for while one deletes stops the deleting, since the list it will read may name the library again. A reset link opened on a device signed in as its own account is redeemed there, and the page then signs the device out as a password change does, keeping the downloads.

Tabs that load together, as a restored session's do, finish an owed wipe one at a time, under the Web Lock `jewelcase-wipe`, each reading the mark only once the lock is its own: the first wipes and the rest find nothing owed, where a second wipe would delete what the first tab went on to keep. A load that cannot finish the wipe claims the device for no one: the app runs from the server alone, and the sync log is kept in memory instead of IndexedDB, so what the person does is still sent and nothing is written among what the wipe will delete. Such a page has seen no owner leave, so its log is held back only once another account owns the device.

### Art

The service worker answers an image request from the image cache when it holds that exact URL, else from a held rendition (the smaller one at least the size asked, else the larger), decrypted, else from the network. A pinned playlist's mosaic is one image. Only a request made as an image and with no `Range` is answered this way: the catalog worker's own fetch of art goes to the network, so it is neither kept nor answered from a rendition already held.

## The installable app

The app has a web manifest (`static/manifest.webmanifest`) with regular and maskable icons, standalone display, a theme colour and the iOS tags, and a SvelteKit service worker (`src/service-worker.ts`) with no extra library. The icons are a plain placeholder until the project has artwork.

- **The shell is kept per version.** The service worker downloads the build and the app's one page into `shell-<version>` when it installs, so the app opens offline, and answers navigations from it; an install whose download fails deletes that cache, so a later version never keeps an empty shell in place of the one open pages run. It takes over the page it was installed from too, so on a first visit the pages not opened yet load offline. A new version installs in the background and takes over as soon as it has installed, with no prompt and no reload of an open page: the page asks the browser to look for one at startup, when it is shown again and when the realtime connection says hello (a server upgrade restarts it), never while working offline, and the next load runs the new build. Open pages keep working, since the worker answers the build's hashed files from the previous version's shell too; it keeps that one older shell and no more, so a page left open across two upgrades must reload to load a new chunk. It is registered in production builds only, since in development it would serve a stale app, and the build writes absolute script paths (`paths.relative: false`) so the one page loads at any deep link.
- **Nothing from the API is kept in a cache except images;** downloads are kept apart (below). What an account may see is the server's to decide, and the device follows what the account's last pull listed.
- **Images** are kept as they are seen, for the signed-in account alone, in its own Cache Storage cache (`images-<user>`) of at most 2,000 images with the oldest dropped first. The cache outlives app versions, and Offline and downloads shows its size. The service worker learns who is signed in from the page and caches nothing while it does not know; sign-out empties every account's cache. Album and artist art draws its ThumbHash placeholder until the picture loads, and when the picture is not kept and the device is offline. Placeholders decode only near the viewport, so a long list does not decode every row.
- **The last known account and library list** are kept in the browser's local storage, under keys that carry the account, so the app starts with no network, and cleared with the catalog at sign-out. Beside them are the account that owns the device and the libraries its files held when an owner last served, which an app launched offline reads before an owner has spoken. A server that cannot be reached while the network is up, or that does not answer within three seconds (waited once for the whole start, not for each read), falls back on them too. A tab with a last known account joins the catalog election as it starts, so a page opened straight onto a deep link waits briefly (up to a few seconds) for its own owner rather than answering that the library is not on this device. The account's devices, its playback state and the ID the server knows this device by are kept the same way as realtime last told them (`playback.svelte.ts`), and so are the plugins it can connect as Connections last read them, so an app started with no network shows the Devices popover and the Devices page as one that lost its connection does.
- **Storage** is shown in the Offline and downloads section of the settings: whether the browser agreed to keep the device's storage (`navigator.storage.persisted()`), and for each library whether it is on the device or was not downloaded (or not downloaded again) for want of room, with the megabytes it needs and the device has. The Downloads section beside it (`routes/settings/offline/Downloads.svelte`) shows how the downloads are going and why they stopped, what each pin holds, the device's budget, and the limits of this browser (`downloads/limits.ts`).
- **Downloads are answered from the device and never kept in a cache.** The service worker answers `/local/<library>/<track>` and held art, for the signed-in account and the libraries it was last told (*Downloads*, Playback and Art). A track it cannot answer is a `404` naming why, not a fall through to the network. Where no service worker controls the page (after a hard reload) the player streams.

## Connectivity

`connectivity.svelte.ts` holds where the device stands with the server as one state, which decides where every read goes: `online`, `unreachable`, `offline` or `working-offline`.

- **The states.** `working-offline` is the person's choice, kept in the browser and shared by its tabs. `offline` is the browser saying it has no network. Neither makes a request, the realtime connection included. `unreachable` is a realtime connection that was lost and stayed lost for 3 seconds or was not up within 3 seconds of starting, or an HTTP request that got no answer. It still tries HTTP, and the device's copy answers where the server fails. Any realtime message, and any HTTP answer below 500, returns to `online`; a 5xx, such as a proxy's 502, is not the server answering. A concurrent success can return the state to `online` between a read's failure and its fallback, which at worst costs the read one more try. The workers are told only whether the device is working offline; they follow `navigator.onLine` themselves and report no HTTP successes. While the browser has no network the realtime connection makes no attempt and asks no `GET /me` whether its session ended; the `online` event connects at once. With a network but no server it backs off and asks as before. The typed client sends no request while the state is `offline` or `working-offline`, and a read or a write that fails for want of an answer while the device is not online rejects as `unavailable_offline`, "Unavailable offline. This needs the server, which this device can’t reach right now.", which a page shows as its error and a form in place.
- **Whether a stream can be had** is `canStream`, the states above and the player's tries of a stream on a device holding a complete file (*Player*, When a stream can be had).
- **An indicator** shows `Working offline` or `Offline`, which covers both `offline` and `unreachable`, in the player's status label, and nothing while online. The Devices popover says its list may be out of date.
- **Work offline** is a switch in the Offline and downloads section of the settings. It is per device: the choice is kept in the browser and shared by its tabs. Turning it on stops every request the app makes: the page's, both workers' (told, not restarted) and the images' (`gated-fetch.ts`, with art read from the cache through blob URLs), and it closes the realtime connection, pauses playback and drops the audio source. Reads are local, and the catalog worker stops pulling.
- **Surfaces that need the server** say so when offline and are not hidden: the admin and plugin pages show that they need the server, an error page says the same for any read only the server can answer, and an action only the server can carry out (logging in, setup, a scan, installing, setting up or running a plugin, connecting or disconnecting one) says "Unavailable offline" where it was asked. Settings' Connections section lists the plugins the server last offered, laid out as online; only one never read online says it needs the server. Sharing searches with one is a mutation, so it works offline.

## The sync framework

Every write the app makes, a play, a like or hide, a playlist's creation, edit or deletion, a queue's start, edit, restore or kept-queue deletion, a recent search recorded, removed or cleared, search sharing with a plugin turned on or off, goes up to the server in one way, so a feature builds on the framework and queues, retries and orders nothing itself (`requirements/general.md` §3.4 and §3.5, `requirements/offline.md` §8). Data comes back down the other way, through the change feeds (*Catalog worker*). The code is `src/lib/sync/`.

- **A mutation** is one write: its `name`, JSON `args` (ids the client mints included), a `scope`, a sequence number, an idempotency key and when it was made. The log keeps it until the server has it, so closing the app or losing power loses none of it, and the device shows its change at once, whether or not the server can be reached. Offline is the same path with a longer wait.
- **A feature declares a kind of mutation once**, as a `Definition` in `mutations/<feature>.ts` (`mutation.ts`), and the registry (`mutations/index.ts`) names it. The parts are:
  - `scope(args)`, which mutations are sent strictly in order of: the queue is one scope (`queue`), each playlist (`playlist:<id>`), each track's marks (`mark:<library>/<track>`) and the recent searches of every library with search sharing (`searches`, so a plugin hears only searches made while sharing was on) are one, and so are plays (`plays`). Scopes are sent side by side, so a playlist the server will not take never holds up the plays.
  - `send(args, { fetch, key })`, the request, sent with `Idempotency-Key: key`. What it resolves with is the answer: the next mutation of the scope is handed it as `carried` (a playlist edit's version), and whoever waits for this one hears it.
  - `apply(args)`, optional, the writes the mutation makes to the device's catalog, named as the shared Rust code (`crates/catalog/src/mutate.rs`) takes them. A mutation of no catalog data leaves it out; the queue's change is made by the queue's own core instead.
  - `merge(pending, next)`, optional, which folds a new mutation into an unsent one of the same scope: a track's latest like and hide state, or a play's latest listen time. The merged one is sent under a fresh key.
  - `batch`, optional, how many unsent mutations of a scope one request may carry: plays go 500 at a time, and a batch the server refuses is sent again in halves to find the play it refuses.
  - `confirmed(args, answer)`, optional, what a write's answer says it left (a playlist and its version), which the device checks itself against once the write has left the log (*Local apply*, below).
  - `silent`, for a kind whose feature tells the user itself when the server refuses it (the queue's, through the queue panel), or that need not be told at all (a recent search, only a convenience lost), and `refused(args, code)`, what to say for a refusal's code instead of "Couldn’t …"; `what(args)` finishes "Couldn’t …".
  - `depends(later, refused, name)`, optional, whether a later mutation of the scope was made on the one refused, so it goes with it. None does unless this says so: a playlist's edits all depend on each other, and a queue's edits on the start or restore that made their queue active.
  - A mutation may be logged with `notBefore`, a time before which it is held, and an unsent one may be cancelled (`Sender.cancel`), which takes its change back off the device. `Sender.hold` moves the time. A playlist's deletion is held for as long as its Undo toast is open plus a second, so Undo cancels it, which survives a closed tab since the log holds it.
- **The sender** (`sender.ts`) sends the log, one for each page, by these rules:
  - Within a scope, one at a time in order, each given what the answer before it carried; scopes in parallel.
  - Nothing is tried while `connectivity.blocked`: no network, or Work offline. It is woken at once by `online`, Work offline turning off, the realtime `hello`, the page becoming visible and the app starting, and each time something is logged.
  - **What follows a failure.**

    | Answer | Action |
    |---|---|
    | 2xx | delete from the log |
    | 401, or a redirect to log in | halt and keep everything until the next wake; where the session had been good, it has ended, so the device is wiped, the log with it, and the login page tells how many were discarded |
    | 403, 404, 413, 422 and any other refusal | drop it and the later mutations that depend on it, take their changes back off the device and tell the user once, in the definition's words |
    | 408, 429, 5xx, no answer | wait and try again: 1 second doubling to 30, spread at random between half and the whole, or as long as `Retry-After` says |

    A request that gets no answer, one made after the device went offline, and a proxy's gateway answer (502, 503 or 504) for a server behind it that is down do not count as failures, so a server that is down for hours costs a mutation nothing, and only its age sets it aside: over 7 days when a try fails. The age is checked only then, so a mutation kept offline for longer is still sent when the server can be reached. Any other 5xx counts. After 20 answered failures or 7 days a mutation goes to the `dead` store, with those that depend on it, each with when and why (`SetAside`), the user is told, the device takes back their changes, and the sender carries on.
  - **What was set aside is recoverable** (`requirements/offline.md` §8). The Offline and downloads section lists it, what each was and when it was made and why it was set aside, with those made on it counted under it, and offers **Retry** and **Discard** for each (`Sender.setAside`, `retry`, `discard`), but only Discard for a change to the queue: sent days late, a start or restore would make that queue the playing one on every device, and an edit is refused once another queue is active. Retry puts it back in the log with those made on it, after everything the log holds, with fresh tries and its age counted again from then (`since`), under its first idempotency key so a write that had applied is not applied twice; the device makes their changes again and they are sent. Discard lets go of them; their changes were taken off the device as they were set aside, and the device is rebased again to be sure. Either works offline. The count of what was set aside is part of the unsent count a logout asks about and a session that ended reports.
  - **Written before it is sent.** A mutation is written to the database, then sent, and the write of a user's action asks IndexedDB for `durability: 'strict'`, so it has reached the disk when the call settles; actions are infrequent enough that a flush each is cheap. A retry's bookkeeping is not strict. Everything is held in memory as well, and a write that fails is told once ("This browser couldn't keep your changes for later…") and the mutation is sent anyway. Every database call is given 2 seconds, a connection that was closed under a call or broke (`UnknownError`, `InvalidStateError`) is opened again once, and every connection closes when another asks to change or delete the database.
  - **Ownership and adoption.** Each mutation belongs to the tab instance that logged it, which holds the Web Lock `jewelcase-tab-<instance>` while it lives. A tab sends its own mutations at once and takes no lock to do so. Those whose owner's lock is free, which a closed tab leaves behind, are adopted: one tab at a time looks for them under the lock `jewelcase-outbox-<user>`, taken only if free (a tab that finds it taken tries again after 2 seconds), and each is claimed by a transaction that changes its owner only if the old owner is still the one named, so only one tab wins it. The lock guards the looking and nothing else, so a click followed at once by a navigation is never held back by it. A tab adopts before it sends anything of its own after a wake, so a scope reaches the server in order across tabs. A resend after a lost claim is harmless: every mutation is idempotent under its key.
  - **The epoch.** The sender counts the times it lets go of a log (a new user, a stop, a wipe), and a request or write that outlives its log does nothing to the next user's, so nothing crosses accounts.
  - **The wipe.** A wipe tells every tab over a `BroadcastChannel` named for the database to close its connection and write no more, then deletes the database; a deletion a tab still blocks is announced again, and after 2 seconds is left queued behind the connection that blocks it. The queue's worker stops too, and a connection that is told the database is deleted never opens it again, so a late write cannot make it anew.
- **Local apply, rewind and replay.** A mutation's `apply` runs in the catalog worker of whichever tab owns the device's copy (`device.ts`, `catalog/sync.ts`), through the same Rust the server's handlers call for the rows a device keeps (`crates/catalog/src/mutate.rs`, `crates/catalog-wasm/src/mutate.rs`), so a device and the server change the rows the same way. Each write is made at the time the mutation was made, so making it again changes the same rows, and is named by a call ID, so making it twice is making it once.
  - **The undo is in the file.** The write's undo, the rows it touched before it, is kept in the library's own file (`mutation_undo`), committed in the same transaction as the write, so a crash can neither leave a write that cannot be taken back nor take one back twice. A snapshot starts without any.
  - **Rewind, feed, replay.** Before the worker applies a page of the account's feed that holds changes, it takes back every write the file holds, newest first. It applies the feed, then makes again, in the order they were made, those writes whose mutations are still in the log (`#rewind`, `#replay`), in slices of about 50 ms, each one transaction with a savepoint per write (`applyCalls`), so a write refused on replay is that write's alone and a long log costs a few commits, not one each. A write the server has answered is gone from the log, so the feed's own rows stand and nothing doubles; one not yet answered stays shown over the server's newer rows. A write the device refuses on replay, such as an edit made on a version the feed has replaced, is not shown, and the server's answer decides it. A write answered after a feed page was fetched is still in the log when that page is applied, as the sender takes it out only once the device has heard the answer (below), so it is made again and stays shown.
  - **An answered write stays until the feed brings it.** The sender tells the device of each write the server answered, and the file marks it answered; only once the device has heard, or has not said so in 2 seconds (less than the 3 a log-out waits for the log to empty, so a busy owner does not make it count a sent write as unsent), does the sender take the write out of the log. So a rebase finds the write in the log or marked answered, and makes it again, unless the owner was busy for longer than that wait: taken out of the log first, it would be in neither while the answer was on its way, and a rebase then would take it back until the feed brought it, which a device gone offline meanwhile waits for until it is back. A log closed in between keeps the write, and its next opening sends it again under its idempotency key. One the file lacks, as where the library was not on the device when it was made, is left to the feed, as it may already have brought it: made again then, it could stand over the feed's rows with nothing left to take it back. Every other rebase (after a refusal or a cancel, or as a worker starts) keeps an answered write, with what made it, and makes it again before the log's, so nothing the user did vanishes while no feed comes, as offline for days. Only the rewind before an account feed's apply drops them, as that feed brings them, and the check of an answered append (`confirmed`), which finds the feed brought it. A library's own feed is applied with no rewind or replay: the writes' undos hold account rows only and a deleted track does not cascade into them.
  - **Refusals.** When a mutation is refused or cancelled, the sender asks the worker to take back every write of the library and make again those the log still holds (`rebase`). An append whose rows the feed brought before its answer reached the sender is told the version that answer named once it has left the log (`confirmed`), and the library is rebased if the copy is already past it, so it shows once.
  - **Announcements.** The worker tells pages what each apply changed by kind of row, so lists reload in place; for its own writes, the kinds of the rows the shared code reports it wrote (its `Effect`s). The sender tells whoever waits for a mutation what became of it (`settled`: `sent`, `dropped` or `cancelled`, with the answer, or the problem code and what the user was told) and its listeners (`onSettled`), once the log has let go of it, and toasts once for a refusal unless the definition is `silent`; one set aside is always told.
  - **Where the library is not on the device.** The writes are made when it is (the replay does it). Until then two overlays show a write at once: `marks.svelte.ts` for likes and hides, and the playlists' `deleted` set. They are the only display of a write for such a library, and not a second source of truth for one on the device.
- **The queue in the log** (`design/queue.md` §7). The queue worker applies a start, edit or restore, and a kept queue's deletion, at once, with the core and the kept queues it holds, and posts the mutation to the page (`enqueue`), whose sender logs and sends it as the `queue` scope; the page tells the worker what became of each (`settled`), with the server's answer. The worker does no sending of its own, and reads the queue from the server only once nothing it gave the log is unsent. It keeps one record in the database's `queue` store, the queue the server last confirmed, and when the app opens it shows that with the log's unsent mutations on top, in the order they were made, whichever tab made them (*Queue worker*, below). The mutations' definitions are `mutations/queue.ts`.
- **The database** is `jewelcase-outbox-<user>` in IndexedDB, behind a small port (`store.ts`): IndexedDB in browsers, memory in node specs and where the browser has no IndexedDB or Web Locks, which keeps nothing past the page. **The name is that of the first version's database, which held only an outbox, and stays: a new name would strand what version 2 held unsent.** Its stores are `mutations`, the log; `dead`, the mutations set aside; `queue`, the confirmed queue; `kept`, the account's kept queues with their states (version 4); and `lists`, the queue's lists by hash, each with its JSON body (version 5), each keyed by `key`. Every record carries a revision that changes with each write, so a delete can leave a newer write in place; the tab instance that owns it; when it was made; and how many answered failures it has had (a list's revision, owner and failures carry nothing). A store is added by raising the database's version, which `onupgradeneeded` creates without touching the others. The upgrade from version 2 to 3, inside its one transaction (`migrate.ts`), turns every play, each track's latest mark and each unconfirmed edit of a playlist chain that version 2's `plays`, `marks` and `playlists` lanes held into a mutation of the log, keeping an edit's own idempotency key so one that had applied is not applied twice, turns what version 2 set aside in `dead` into mutations set aside the same way, so they can be retried or discarded, and deletes the lanes. Version 2's queue records, each tab's unsent start and edits, are not moved: they were made on a queue of another shape and cannot be replayed safely, so a queue started or changed offline and not sent before the upgrade is lost. Only browsers that ran the unreleased version 2 hold any.
- **The server** carries out every signed-in write once for an account and `Idempotency-Key`, and sends the stored answer, kept 8 days (a day longer than the log's 7), to a repeat however late (`crates/server/src/api/idempotency.rs`, `design/database.md` §6). The answer is stored by a write of its own after the handler's, so a crash between them lets a retry meet the handler's own checks (a playlist's version or taken id). A queue edit's `editId` is its key when the request sends none. The client mints the ids it needs so the page can open what it made before the server answers: `createPlaylist` and `recordRecentSearch` take a positive 63-bit `id` (`409 id_taken` if used), so a removal names the same search on the device and the server whether or not its record has been sent, a like may carry the `likedId` Liked Songs is created with, and `playId` and a queue's `queueId` are minted already. Every signed-in answer names its account in `X-Jewelcase-User`.
- **What a page shows.** A page reads the device's rows, which already hold what is pending, so a like made offline still shows liked after a reload and a playlist's page shows its pending edits, whoever made them. A playlist page whose library is on the device reads the device alone, and a new playlist opens at its own address at once; where the library is not on the device, creating one online waits for the server's answer and offline is logged with a note that it will be created on reconnect. The search box offers the device's recent searches, online and offline, and records, removes and clears them through the log (`mutations/searches.ts`); only a library not on the device is read from the server. The device lists them without the server's 30-day window, which it has no clock for in its shared read: those aged out leave it when the feed's tombstones arrive.
- **Plays are checkpointed.** The play under way is logged whenever the page becomes hidden and every 30 seconds while it plays, each time in full under its own ID, which merges into the one before, and the server keeps the largest listen time, so a page closed without warning loses at most the last 30 seconds. When the page closes, the play's end is also sent by a request that outlives it.
- **Logging out with unsent work** sends what it can, and if mutations remain, asks before deleting them (*Device data belongs to one account*, above). Those the server ended the session with are counted before the wipe and the login page tells how many were discarded.
- **To add a mutation:** declare a `Definition` in `mutations/<feature>.ts` (`scope`, `send`, `what`, and `apply`, `merge`, `batch`, `depends`, `silent` or `refused` only where the feature needs them), add it to the registry, and call `sender.enqueue(name, args)` where the action is made. Never reuse a name for other arguments: a log written by an older build is sent by a newer one. A write the device must show needs a write in `crates/catalog/src/mutate.rs` for the server's handler and the device to share.

## Queue worker

`src/lib/queue/` holds the account's queue in a web worker, so loading and editing a queue of any
size stays off the page's thread (`design/general.md` §7.1). `worker.ts` is a shell around
`QueueStore` (`store.ts`, plain TypeScript, so it also runs in tests); `client.svelte.ts` is the
page's side, and `protocol.ts` is what they say. The store runs the shared core, built to
WebAssembly by `pnpm wasm`, and holds no rule about the queue's order. Its state holds no tracks:
the core knows each source's length and, once attached, its list, which the store fills in from
the server (*Lists and rows* below, `design/queue.md` §3).

- **Snapshot.** On every realtime `hello` the store fetches `GET /me/queue`, naming the `ETag` it
  holds, `"<run>.<queueId>.<version>"`. The server answers `304` when nothing changed, so a
  reconnect downloads and rebuilds nothing, and the page hears nothing. Otherwise the state loads
  into the core with `Queue.fromJson`. `404` is no queue.
- **Two queues.** The *confirmed* queue is the snapshot with every `queueEdit` applied in version
  order. The *view*, which the page shows, is a `copy()` of it with this device's *pending* edits
  replayed on top, so the copy shares attached lists. With nothing pending the view is the
  confirmed queue itself.
- **Edits.** `edit()` applies at once to the view, then hands it to the page's sync log as a mutation
  (*The sync framework*), which sends it in order with the rest of the `queue` scope. Each carries a device-minted
  `editId`, its idempotency key, resent unchanged if the answer is lost, so the server applies it once. The edit
  carries no base version. A `queueEdit` one past the confirmed version applies to it; if it is
  ours, by `editId`, the pending edit is done, so it is never applied twice. A gap, another
  queue's edit or an edit the core refuses means the copy cannot be trusted, and the queue is
  fetched again.
- **Edits that do not stay.** The store reports each, with a `Refusal` carrying the code and the
  edit, to the page (`client.refusal`, shown as *The queue panel* says): the core refused it here
  (`anchor_gone`, `invalid`); the server refused it (`anchor_gone`, `play_gone`, 422 and the
  like), and the view is rebuilt without it; a `queueEdit` heard first took what a pending edit
  needed (the core's code on the replay); the server had another queue active by the time it
  arrived (`superseded`, from its `queue_changed`, or a fetched queue that is not its own); or the server
  answered it but, after a restart, no longer has it (`lost`), which is told by its version
  being past the snapshot's. A lost edit is not sent again, since that could apply it twice.
- **An `add` of a `recipe`,** such as an album, applies at once as the number of rows its view
  counts (`edit(edit, length)`), which are `unknown` until the server's list or pages say what
  they are. Its `queueEdit` carries the source as the server registered it, with the length it
  resolved, and replaces the pending add. One sent with no length shows only when that arrives.
- **`queueReplaced`** for a queue other than the one held fetches the new queue, once the
  worker's own mutations are settled. `queuesChanged` reads the kept queues again (*Kept queues*, below).
- **Lists.** The store downloads each list the confirmed queue references, `GET
  /me/queue/lists/{hash}`, one at a time in the background, those the item playing and Up Next's
  first 100 rows read first. A list is kept by hash in the `lists` store of the account's database
  (`lists.ts`, not the HTTP cache, which iOS evicts quickly), read one record at a time, and
  attached to the core when it arrives. A fetch installs a fresh core queue that holds no list, so
  `#install` shares the lists the confirmed queue holds with it (`adoptLists`, which parses
  nothing), reads only the others from storage before the queue is swapped in, and downloads only
  those it still lacks. When a change leaves the queue no longer referencing a hash, as clean-up
  drops a source, the list is released: deleted from storage. Loading a snapshot also deletes every
  stored list it does not reference. A `404` marks the list `gone` for as long as the queue
  references it; a failed request, `failed`, is tried again on the next `hello`. Where the browser
  has no IndexedDB or Web Locks, as at a plain-HTTP address, or a call to the database fails, lists
  stay in memory instead and pages cover the gap. Every database call is bounded by a 2 s timeout;
  past it the list store gives the database up for the worker's life, so one that never answers
  cannot stall the queue. The store's connection for lists is let go of, after the writes begun,
  when the database is wiped, and no list is written to it then. A sign-out deletes the lists with
  the database.
- **Own adds.** An add of `tracks` shows its tracks at once: with no list and no page for a row,
  `rows()` reads the pending add's `tracks` by the row's source and position, which is right
  through a copy or the shuffle, since the server's list is those tracks. It needs no hash. When
  the `queueEdit` names the `list`, the tracks are kept under that hash and attached to the
  confirmed queue, so they are never downloaded back and no page is fetched.
- **Rows.** `rows()` (the `rows` message, `QueueClient.rows`) answers a window of `current`, `upNext`
  or `history` with each row's `item`, `libraryId` and `track`, filled from the attached list,
  else from a page (`rows.ts`), else from a pending add's own tracks, else not at all. A row without a track is `unknown` while its
  list is on its way or not yet confirmed, and `unavailable` when its list is `gone`, when it is
  `failed` and no page that holds the row is being fetched, or when a page says the server cannot
  read it, so the player can skip it in place. Pages,
  `GET /me/queue/rows`, are fetched for the first 100 rows of Up Next and of History and the item
  playing as soon as any lacks a track, and for a requested window; they fill by item, so any
  version's is right. A page is asked for again only when the confirmed version changes (or on
  `hello`), so a window asked for again whenever `revision` changes never loops. What a page gave
  for a source is dropped once its list is attached. No edit waits for a list or a page. The last
  fill of §3, the rows of the view a start came from, is *Starts* below.
- **Starts.** `start()` (the `start` message, `QueueClient.start`) makes the queue the new one at
  once, as a start from a view does: the state is the core's own start (`Queue.started`), the
  source as long as the view's `total` (or its `tracks`), no list, the clicked row current and
  the cursor after it, and the repeat mode shown, which the server's start copies from the active
  queue once any repeat change not yet sent reaches it. The start is a mutation of the log's
  `queue` scope (`design/queue.md` §7): the old queue's unsent edits are sent before it, and the
  edits made after it, which name the new `queueId`, after it. A start of `tracks` is answered with `{list, length}`: the tracks are attached under
  that hash and kept, so nothing is downloaded back. A start of a `recipe` then fetches the
  snapshot, with no `If-None-Match`, since the server's list and start may differ from the view's.
  A fetch that began before a start, or whose install was waiting on stored lists, is never
  installed over it. If the server's list is not as long as the view's, or its snapshot makes
  another item current, the view's rows are dropped, so the row waits for a page. A start the server refuses (4xx)
  is taken back with the edits made on it, which the log drops unsent; the failure is reported
  with no edit, and the server's queue is fetched.
- **The view's rows.** A recipe start holds the rows its view loaded, by position. While the
  queue is unshuffled, or for the item playing, they fill the rows read straight from the source,
  after the list and a page, so a page the server gives replaces them if the library changed.
  They are dropped once the list is attached or clean-up drops the source. A row nothing can fill
  is `unknown`, however the server answers: its list is on its way, after a confirmed start in
  the snapshot that follows and after an add of this device's own in the add's answer, so the
  player waits for it rather than skip it.
- **Kept queues.** The worker keeps the account's kept queues in the database's `kept` store, one record each: the entry the queue's switcher lists (`KeptQueue`), and the state a restore installs, with its version, context and where playback was left. On `hello` and `queuesChanged` it reads every page of `GET /me/queues` and makes that list the device's; the first page names the `ETag` of the list last read whole, and a `304` takes that list again, so an unchanged list costs one answer with no body: an entry that agrees with the one held stays as it is, one the server no longer lists goes (deleted, restored elsewhere or expired), and so does one inactive for 30 days when the app opens. Then it fetches, one at a time in the background, the state of each entry it holds no state for at that `lastActive` (`GET /me/queues/{queueId}`), keeping the state before it looks for the lists it lacks, so an install meanwhile does not let go of them, and counting it had only once every list is there; the page is told only when an entry changes, never for a state. The lists stay in the `lists` store beside the queue's and are let go of only once no kept queue or the queue shown references them. A start or restore made here keeps the queue it replaces at once if it was adjusted, as the server does: its view, so the edits made on it, with the lists only this device holds (a pending add's tracks, a start not yet answered) attached under the hash the server gives the same tracks (`listHash`), and where the player was (`parked`). Such an entry is kept while the mutation that parked it is unsent, whatever the server lists; once that mutation is settled the list is read again, and the server's entry and state replace it. A deletion leaves the list at once, and a read of the list leaves out a queue whose deletion or restore is unsent. The page holds the list as `QueueClient.kept`.
- **Kept for the next time the app opens.** The worker keeps the queue the server confirmed as the account's one record in the database's `queue` store, and shows it with the log's unsent starts and edits on top when the app opens, so a queue edited or started offline reopens offline as it was left; the page's sender sends them when the connection returns (*The queue survives closing the app offline*, `design/queue.md` §7).
- **Connection.** `connect()` spawns the worker and passes it `hello`, `queueEdit` and
  `queueReplaced`, gives the page's sender the mutations the worker posts (`enqueue`), and tells
  the worker what became of them (`settled`). The worker's own reads are not tried again on a
  timer: a fetch of the queue that fails waits for the server to be heard from.

## Player

`player.svelte.ts` plays the queue's current item through one audio element, and moves through
the queue only by editing it (`requirements/queue.md`, `design/queue.md` §3).

- **A start from a view** (`play(tracks, index, context, from?)`) plays the clicked track, whose
  summary the view holds, before anything is answered, and starts the queue in the background. The
  item is `<key>.<index>`, which the report names. With `from`, a recipe and the view's `total`
  (`PlayFrom`), the request carries the recipe, `start`, `startTrackId`, `total` and the loaded
  rows; without it, the tracks. Album, artist, songs, search and playlist views send a recipe,
  carrying the view's tag filter as `filters` (`tagAll`, `tagAny`) so the server resolves the
  rows shown; a sorted search sends tracks, since no recipe gives its order. A playlist's recipe
  is `{type: 'playlist', playlistId}` with the page's `sort` and `order` together, named as
  `listTracks` names them and date added as `addedToPlaylist` (D41), or neither for the
  playlist's own order (D40); the server resolves the stored
  playlist with the core's comparator, so it equals the rows shown, and never takes a `version`
  from the device. A playlist card sends the bare recipe and queues by the summary's `trackCount`
  without fetching its items. The
  recipe's filter is the one the rows were loaded under (`data.filter`), or on an album and a playlist, which
  filter their own tracks, the filter shown. An album or playlist whose `tagAny` tag has no known type (not
  carried by its tracks, not yet read) would group it differently from the server, so it sends
  the tracks shown until the type is read; so does a playlist with edits not yet confirmed, which
  the server would resolve as last saved. So does a playlist sorted by date added once songs were
  added on the page, an undo's included: the server dates them by its own clock as it saves them,
  and the page keeps this device's dates. A Next pressed before the
  worker has the queue is carried out once it has.
- **Following.** A device holding playback plays whatever the queue's current item becomes,
  whoever moved it. The item's row is read from the worker. `unknown`, a row still being learned,
  waits, and the player looks again with each change to the queue. `unavailable`, or a track
  that is missing, out of reach (403, 404) or fails as media, is skipped in place: one more
  `next`, or `previous` when going back, applied at once. Going back past History's start goes on
  forward. A failure to reach the server (a network error, 5xx, 429, 408) is no reason to skip a
  track: the player waits paused and asks again every 3 seconds, except on a device holding a
  download once a few such tries have run (*Where a track plays from*). A run of skips stops when it
  comes round to an item it already passed over (reset when audio plays): playback stops and says
  that nothing in the queue can play, under Repeat All too. A pause cancels a track waiting to be
  asked for again. If the server's queue makes the track just started
  another item, the same track goes on under the new item. A start the server refuses leaves the
  player paused on the chosen track with the refusal shown, while the old queue comes back.
- **Where a track plays from.** Before a load the player asks the catalog's owner whether the
  device holds a complete copy (`downloads.local`, the next row's asked ahead with its track),
  and `choose` decides; while the owner's catalog worker counts itself online it answers no copy
  for one known to be behind the server's (D96, *Playback*). Once the owner has said the device holds no complete file (`holdsFile`
  false), `local` and `extras` answer null with no ask, so an account with no downloads waits on
  no worker; while the owner has not said, they ask. For a track the server lost, which has no
  stream, the player first waits up to 5 seconds for an owner of a library the device keeps
  (`lostLocal`); a track the server has never waits. `choose` gives the copy
  (`/local/<library>/<track>`, no playback request) when a service worker controls the page, else
  the stream while `connectivity.canStream`, else nothing: the track is skipped in place as an
  `unavailable` row is, not asked for again every 3 seconds.
  Duration comes from the track's summary, as for the stream. The waveform is read once the
  choice is made, only for a track that plays, so one passed over asks the server nothing. A copy
  that fails while a
  controller is in place makes the player read two bytes of it to learn why. `no-file` or
  `short`: repaired, then the stream from the same position, or a skip where none can be had.
  `no-key`: the key is fetched while a stream can be had and the copy tried once more; otherwise
  the track is skipped. `no-account`, `no-library`, `wrong-key`, or no answer: nothing is
  repaired. A healthy answer is repaired with `decode` while the state is `online` (the owner
  marks the row `unplayable` when the same ETag fails again), and skipped, deleting nothing, where
  no stream can be had. A repair names the ETag the copy was chosen with, and applies only to a
  row `held` answers with that ETag. A failure seen with no controller (a hard reload) repairs
  nothing, since the request reached the web server. An answer that comes after another load
  started changes nothing.
- **When a stream can be had** (`canStream`, `connectivity.svelte.ts`) is the one answer the
  player, `choose` and the rows read (`notOnDevice` in `downloads/availability.ts`). It is false
  while the browser is offline or Work offline is on, and on a device holding a download once
  three tries of a stream in a row have found no server. A try is the player's request for a
  stream's playback information failing for want of an answer (a network error, 5xx, 429 or
  408), counted only while the state is `unreachable`, and only where the downloads' progress
  says the device holds a complete file (`holdsFile`; `connectivity.miss()` in
  `player.svelte.ts`). Each try short of
  the third leaves the player paused on the track and asks again after 3 seconds. The third makes
  the server count as out of reach: that track is passed over, and so is each later one with no
  copy, without a try, while the rows of such songs read "not on this device". A song with a copy
  still plays from the device. Any realtime message or HTTP answer below 500 (`reach()`) sets the
  count to zero and the songs play from the server again. A stream that breaks off while playing
  (the audio element's network error) with `canStream` true waits and is asked for again from
  where it got to, so each such retry is a try; with it false the track is passed over. A device
  holding no complete file records no tries, so it keeps its place and asks every 3 seconds for as
  long as the server is away. One gap is left: a stream whose connection breaks before its
  metadata arrives leaves the audio element paused with a network error, and the player waits
  there with no retry, on any device, until the person plays it again.
  What this costs, which is the rule as built and not a fault: nothing bounds a try but the
  browser's own connection timeout (`api/client.ts` sets none), so where the server's address
  drops packets, as from a phone on mobile data, the three tries may take minutes, against a few
  seconds where the connection is refused; and on a device holding any download, a server away
  for only the few seconds three tries take, such as a restart, passes over every song with no
  copy that comes due, so a queue with nothing downloaded runs to its end there.
  A search's top result, where it is a song, uses the rows' badge, download state and rule, so a lost
  song it holds plays and one it lacks says so and cannot.
- **Controls.** Next and a track's end send `next`; Previous restarts a track played more than 3
  seconds, or with an empty History, and otherwise sends `previous` with a fresh key; Repeat One
  plays the item again here, and Repeat All is the queue's own. `jump(item)`, shuffle (with a
  device-chosen `u32` seed) and repeat are edits too. The next row's track is fetched ahead.
- **Reports** name only the `itemId`, which the server refuses unless the account's active queue
  holds it. So a report waits until the server has the item: a start's takeover for the start's
  answer, a Previous's copy for its edit's confirmation (the queue worker says which item the
  server's queue has playing). A report the server refused is sent again when the queue next
  changes, once per change. A play records the queue's context. Its `context` and `origin` are the device's, as sent (the server cannot tell the Manual Queue from the context for a play reported after the queue changed), and the web records `manual` for a play of an item from the Manual Queue (the worker's
  `playingManual`, from the core), `context` otherwise.
- **Restores.** `restore()` (the `restore` message, `QueueClient.restore`) installs the kept
  queue's state the worker holds at once, online or not, as a fetch's is (stored lists attached),
  keeping the queue it replaces if it was adjusted, and logs `POST /me/queues/{id}/restore` in the
  `queue` scope, after what was made before it and before the edits made on it; its
  `Idempotency-Key` makes a resend harmless. A state not yet on the device is fetched first, after
  the list if the queue is not in it, unless the app counts itself offline, which answers
  `offline`; one that cannot be had answers `unreachable`, and one the server no longer keeps
  `not_found`. It answers `position`, where playback was left. The item playing is not `held`, so
  nothing is reported, until the server answers: then the queue is fetched once the edits made on
  it are settled, which answers `304` when the device's copy is the server's. A restore the server
  refuses is taken back with the edits made on it, as a refused start is, the server's queue is
  fetched and the refusal is shown once. A restore the log still holds as the app opens is
  installed again from the kept state.
- **Taking over** a track another device plays needs the state's `itemId` to be the queue's
  current item, with its row known: playback moves without rebuilding the queue. It fails, and
  starts nothing, while the queue here is not that far or the item is of another library.

## The queue panel

Opened from the player bar, as a column beside the page (over it on a narrow window). It shows and edits the
account's queue, so it works the same whichever device plays: every edit goes through the queue
client, applied here at once and sent on, and the device holding playback follows the queue. It
has two tabs, Queue (Up Next) and History, an accessible tab list (arrows, Home and End move between the
tabs, and the selected tab's panel is labelled by it); each tab draws its own list, so nothing but
the tab's name carries from one to the other.

- **The header** is the tab list, drawn as one pill on `--fill` like the search's scopes, with each
  tab's count in compact form ("500K"), so the tabs fit the narrowest panel however long the queue,
  and a count a locale does not shorten ("500.003") ends in an ellipsis before its label is cut;
  the exact count is in the tab's name ("Queue 500,003"). **Shuffle and Repeat** (Off, All, One,
  the player's `Modes`) are the player bar's, and on a phone the phone's player's; they go through
  the player (`setShuffle`, `setRepeat`), so a shuffle sends a random 32-bit seed. On a phone the
  queue's tabs are the phone's player's, with Lyrics as a third.
- **Up Next** is the Manual Queue's items, then one line carrying the Queue last icon, then the
  context's items; with nothing queued by hand the line leads the list. With nothing up next at
  all, the list gives way to "Nothing else in the queue." and no line; a drag from a view over it,
  or choosing a place, brings the line back to add at. Nothing above the Manual
  Queue and no text headings are drawn. The line (`role="separator"`, "Queue last adds songs here")
  is where Queue last inserts: a thin rule across the list, 16px tall (`LINE`), with the menu's
  Queue last icon left of the list, in the padding the host names (`--queue-gutter`, the panel's own
  padding). The list's scroller reaches into that padding on both sides and pads
  itself back, so the rows stay put, the icon is inside what scrolls, and the scrollbar is at the
  panel's edge. For screen readers the two
  runs are groups named with their counts, "Queued by you, 2 songs" and "Up next, 10 songs", inside
  the list "Up Next".
- **Rows are one fixed height, so the list is virtualized by arithmetic** (`queue/layout.ts`,
  `QueueList.svelte`): every item is `ROW` tall and the line (row `manual`, after the Manual
  Queue's) `LINE` tall, or `ROW` while something is being placed, to hold its Add last button.
  `Rows` turns a row into its top and a point into a row and back, with the one short row taken
  into account. The rows to draw come from the scroll
  position, and the worker is asked for those rows only (`rows('upNext', offset, limit)`, the Manual
  Queue's first). Each is drawn as soon as the worker names its item, and shows its track once the
  batch lookup by IDs has it (`queue/summaries.ts`, at most 100 IDs per library per request, never
  none). A `loading` row is one the worker is still learning (it is asked again when the queue
  changes); an `unavailable` one, or a track out of reach or missing, shows "Unavailable". A
  500,000-item Up Next draws about twenty rows. The list is drawn at most 10 million pixels tall,
  since Firefox ignores a taller height, and past that the scroll position is scaled into the whole
  list.
- **Editing.** A row drags alone, or with the selected rows together, anywhere in Up Next, across
  the line too (`move`, with an anchor from `anchorAt`: just above the line is the Manual Queue's
  end, just below it the context's first item). Rows are drawn for the input as well as the width
  (`viewport.touch`, the primary pointer being coarse). With a mouse on a larger window a row has no
  handle and no buttons beside its title: a mouse or pen pressing it anywhere and moving 4px drags
  it (its text is not selected and the browser's own drag does not start), a finger moving on it
  scrolls the list, and a press beside the title that does not move selects that row alone, or
  clears the selection if it was the only one selected; with Ctrl, Cmd or Shift it adds the row to
  the selection or takes it out (the list has no ranges). A press that has not moved and is let go
  of outside the list ends with nothing done, and after a drop focus is on the moved row's title.
  **Dragging out removes:** a drag let go to the side of the queue panel (left or right of its
  `<aside>`; above and below it, like its header and tabs, count as inside, where the drag aims at
  the list's start or end and scrolls toward it) removes the row, or the selection it carries, as one `remove` edit, exactly as Delete does.
  While the pointer is outside, the ghost reads "Remove from queue" on the danger colour, the drop
  line is hidden and the list does not edge-scroll; back inside it is a move again. Escape, a
  cancelled pointer or the window losing focus ends the drag with nothing moved or removed. On a
  phone nothing counts as outside, since the queue fills the phone's player above the tab bar, which
  a finger reaching for the list's end would cross. On a phone, or wherever the
  primary pointer is a finger (a tablet), a grab handle at the row's end drags, taking no scroll
  from a finger, and pressing it without moving selects or unselects; the row has no remove
  button. By touch a swipe right on a row (not its handle, whose press is claimed on the handle
  itself so the swipe never sees it) moves it to the top, rising there from where it was unless
  motion is reduced, and a swipe left removes it alone (`SwipeRow`). From the keyboard, Space on a title selects, Alt+↑/↓ moves the selection (or the row) a place,
  Delete or Backspace removes it. Presses made before the list has caught up with the last edit wait
  for it, so holding a key moves one place per press. Clicking a title jumps to it (`player.jump`),
  Ctrl or Cmd with it selects, and everything ahead of it goes to History. A row's menu (a
  right-click, a long press or the menu key, `contextMenu`) offers Move to top, unless it is the
  first, and Remove from queue, which removes
  its own row only, even inside a selection; a row whose track is not known yet has none, nor has one held to be moved, so a
  finger that pauses on a grip still drags, and a hold that opens the menu ends any press under way, so the lift does not select. The press
  itself (select, drag, drag out, Escape, a lost pointer) is `queue/row-press.svelte.ts`'s
  `RowPress`, given the list's gaps, panel edge and scrolling; the list decides which pointer may
  press and what each outcome does.
- **History** is the same virtualized list, newest first, read as `rows('history', offset, limit)`
  (each row carries its play number) and shown through the same by-IDs lookup. A row is named
  `<play>:<item>`, since Repeat All can play an item more than once, and every History edit names
  `{play, item}`. Clicking a title, or Enter on it, goes back to that play (`player.rewind`, a
  `rewind` edit with a key minted here, the device taking playback as for a jump); Delete removes
  it, or the selection it is in (`removePlays`). Rows do not move; with a mouse on a larger window a
  row has no buttons beside its title, and a click beside the title, or Space on it, selects, as in
  Up Next. On a phone or by touch a check button at the row's start selects, the ✕
  removes, and the plus puts the play at the front of Up Next (`requeue`, with its own key) and
  takes it out of History. Its menu, at every size, offers Queue next and Remove from history, the
  same edits. A row that is still being learned or cannot be read cannot be rewound to or
  re-queued, and can be removed. An empty History says nothing has played.
- **Kept queues** (`requirements/queue.md` §6) are reached from the queue's switcher
  (`QueueSwitcher.svelte`), in the corner of the panel's header (the `Panel`'s `tools`, with
  `closeButton` off) and above the phone
  player's tabs: a dropdown named for what the active queue came from opens the list below
  (`KeptQueues.svelte`) in a `Popover`, and Previous and Next on either side of it restore the
  queue before or after the active one at one press, so two queues are a press apart. They step
  through the switcher's own order (`queue/ring.ts`), kept while the app is open, not the list's
  most-recently-active order, which a restore rearranges: a newly active queue goes first, a kept
  queue not seen before goes last, and each keeps its place after that, so Next and then Previous
  come back to the same queue. A step that fails says why in a toast. Restoring from the list
  closes the dropdown. The active queue leads the list, marked, and the kept ones follow under the day
  each was last active (`since`). The list is the device's (`QueueClient.kept`, *Kept queues* above), drawn
  50 entries at a time with a Show more button. Each entry is named, as the switcher
  names the active queue, by its context (an album, artist, playlist or tag by name, looked up in the
  library of the song; otherwise by kind), and shows under it its Up Next count and the song
  it stopped on (the by-IDs lookup), beside that song's artwork; when exactly it was last active is
  said in its Restore button's name. Pressing the entry restores it (`player.restore`): the queue worker
  installs the state it holds at once (`#starting` keeps the queue playing from being followed
  meanwhile), then the player takes playback over here as a start does, plays the current item
  from `position` (`#resumeAt`, used when the item loads) and reports it as a start once the
  server has answered the restore. The panel then shows Up Next. The trash button deletes with one press, and
  `queue_active` is explained: the active queue is replaced by a start. A failed restore is
  shown and nothing changes. The list and a restore work the same offline (`design/queue.md` §7).
- **Adding to the queue** (`queueing.svelte.ts`). Every ⋯ menu (song rows and the selection they are in,
  album, artist and playlist cards and detail headers, the Songs page and the search Songs
  header) opens Queue next, Queue last and Add to Up Next…, above Add to playlist (which a view
  with no entity, such as all songs, lacks). They are an `add` at `manualStart` / `manualEnd`, or
  at a point chosen in Up Next, and a toast says what was done at once. **What goes as a recipe:**
  album, artist and playlist pages and cards (in the order shown), the Songs page, and an
  unsorted search's songs, each under the view's tag filter; the device holds no tracks for these, so the add shows at once as the view's count of
  rows, which wait for the server's list or pages. **What goes as `tracks`:** individual song rows, selections and sorted search rows; these show at once from the tracks sent. **Dropping at
  a point:** with a mouse (`pointer: fine`) song rows, the selection and cards drag from a view
  onto Up Next, which draws the drop line and scrolls near its edges; the gap becomes an anchor
  with `anchorAt`. Touch and keyboard use **choose where**: Add to Up Next… opens the panel on Up
  Next with a bar (Add first, Add to the end, Cancel), an Add-here button and the title of each
  row, and Add last on the line; Escape or Cancel gives it up, and closing the panel clears it.
  **With no queue** these say "Start something playing first, then queue
  more." and send nothing, since the core has no empty queue to add to (D25).
- **A change that did not stay is explained** in the panel from the client's `refusal` (`anchor_gone`,
  `play_gone`, `superseded`, `lost`, ...), until dismissed. A rewind to a play another device
  removed first (`play_gone`) is dropped from the view, as every refused edit is, and the panel
  says that song is no longer in History.
