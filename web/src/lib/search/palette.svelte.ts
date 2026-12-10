/**
 * Whether the search palette is open. The app has one, `palette`, which the top bar's button and
 * the search keys open and `SearchPalette`, in the shell, draws and closes.
 */
export class Palette {
	#open = $state(false);

	get open() {
		return this.#open;
	}

	show() {
		this.#open = true;
	}

	hide() {
		this.#open = false;
	}
}

export const palette = new Palette();
