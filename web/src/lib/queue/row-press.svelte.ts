// A press on a row of a list, from the pointer going down to its release: a press that does not
// move selects the row, one that moves far enough drags the row (or the rows it carries) to a gap
// between rows, and a drag let go outside the list's panel removes them. Escape, the window losing
// focus, or the browser taking the pointer end it with nothing done. It knows rows only by their
// item and the list only through the hooks it is given.

/** A point in the window, as a pointer event's `clientX` and `clientY`. */
export type Point = { x: number; y: number };

/**
 * What a press that does not move does to the selection: nothing, toggle the row, or make the
 * row the only one selected.
 */
export type Selects = 'none' | 'toggle' | 'alone';

/** How a press may end: whether moving it drags the row, and what not moving does. */
export type PressHow = { movable: boolean; selects: Selects };

/** What the press reads of the pointer's events. */
type PointerLike = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>;

/** What the press needs of its list, and what it tells the list once it ends. */
export type RowPressHooks = {
	/** The gap between rows nearest `y`: before that row. */
	gapAt(y: number): number;
	/** Whether `x` is beside the list's panel, where letting go removes. */
	outside(x: number): boolean;
	/** Scrolls the list if `y` is near its top or bottom; says whether it did. */
	nudge(y: number): boolean;
	/** Keeps the pointer's events coming to the list once a drag starts, wherever it goes. */
	capture(pointer: number): void;
	/** A press let go where it went down: select `item` as `how` says. */
	onselect(item: string, how: Selects, pointerType: string): void;
	/** A drag let go at `gap`: move `items`, which hold `item`, the row pressed. */
	onmove(items: string[], gap: number, item: string): void;
	/** A drag let go outside the panel: remove `items`, which hold `item`, the row pressed. */
	onremove(items: string[], item: string): void;
};

/** Where a drag would drop: before row `gap`, or outside the panel. */
type Aim = { gap: number } | 'out';

type Press =
	| {
			phase: 'pressed';
			item: string;
			items: string[];
			pointer: number;
			from: Point;
			movable: boolean;
			selects: Selects;
	  }
	| { phase: 'dragging'; item: string; items: string[]; pointer: number; at: Point; aim: Aim };

/** How far, in pixels, a press moves before it is a drag rather than a press. */
const THRESHOLD = 4;

/** The press of a row under way, if any. */
export class RowPress {
	#hooks: RowPressHooks;
	#press = $state.raw<Press | null>(null);
	#frame = 0;

	constructor(hooks: RowPressHooks) {
		this.#hooks = hooks;
	}

	/** Whether a row is pressed or dragged. */
	get pressing(): boolean {
		return this.#press !== null;
	}

	/** Whether a press has moved far enough to drag. */
	get dragging(): boolean {
		return this.#press?.phase === 'dragging';
	}

	/** Whether a row is held to be moved: pressed where moving drags it, or being dragged. */
	get grabbed(): boolean {
		const press = this.#press;
		return press !== null && (press.phase === 'dragging' || press.movable);
	}

	/** What follows the pointer while dragging: where, whether it is outside, and how many rows. */
	get ghost(): { x: number; y: number; out: boolean; count: number } | null {
		const press = this.#press;
		if (press?.phase !== 'dragging') return null;
		return { ...press.at, out: press.aim === 'out', count: press.items.length };
	}

	/** The gap a drag would drop into, or null while not dragging or outside the panel. */
	get gap(): number | null {
		const press = this.#press;
		return press?.phase === 'dragging' && press.aim !== 'out' ? press.aim.gap : null;
	}

	/** Whether `item` is among the rows being dragged. */
	carries(item: string): boolean {
		const press = this.#press;
		return press?.phase === 'dragging' && press.items.includes(item);
	}

	/** Starts a press of `item`'s row, which carries `items` if it becomes a drag. */
	down(e: PointerLike, item: string, items: string[], how: PressHow) {
		this.#press = {
			phase: 'pressed',
			item,
			items,
			pointer: e.pointerId,
			from: { x: e.clientX, y: e.clientY },
			...how
		};
	}

	/** Follows the pointer: a press that moves far enough drags, or ends if it cannot. */
	move(e: PointerLike) {
		const press = this.#press;
		if (press?.pointer !== e.pointerId) return;
		const at = { x: e.clientX, y: e.clientY };
		if (press.phase === 'pressed') {
			if (Math.hypot(at.x - press.from.x, at.y - press.from.y) < THRESHOLD) return;
			if (!press.movable) {
				this.cancel();
				return;
			}
			this.#hooks.capture(e.pointerId);
			this.#frame = requestAnimationFrame(this.#autoScroll);
		}
		this.#press = { ...press, phase: 'dragging', at, aim: this.#aim(at) };
	}

	/**
	 * Ends the press as it is let go: a drag drops where it is aimed or removes outside the panel;
	 * a press that did not move selects.
	 */
	up(e: Pick<PointerEvent, 'pointerId' | 'pointerType'>) {
		const press = this.#press;
		if (press?.pointer !== e.pointerId) return;
		this.cancel();
		if (press.phase === 'pressed') this.#hooks.onselect(press.item, press.selects, e.pointerType);
		else if (press.aim === 'out') this.#hooks.onremove(press.items, press.item);
		else this.#hooks.onmove(press.items, press.aim.gap, press.item);
	}

	/** Ends `pointer`'s press with nothing done, as when it is let go off the list. */
	lose(pointer: number) {
		if (this.#press?.pointer === pointer) this.cancel();
	}

	/** Ends any press with nothing done. */
	cancel() {
		this.#press = null;
		cancelAnimationFrame(this.#frame);
	}

	#aim(at: Point): Aim {
		return this.#hooks.outside(at.x) ? 'out' : { gap: this.#hooks.gapAt(at.y) };
	}

	/** Keeps scrolling while a drag is held near the list's top or bottom. */
	#autoScroll = () => {
		const press = this.#press;
		if (press?.phase !== 'dragging') return;
		if (press.aim !== 'out' && this.#hooks.nudge(press.at.y)) {
			this.#press = { ...press, aim: { gap: this.#hooks.gapAt(press.at.y) } };
		}
		this.#frame = requestAnimationFrame(this.#autoScroll);
	};
}
