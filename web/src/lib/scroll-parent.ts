/** The nearest ancestor of `el` that scrolls, or null for the page itself. */
export function scrollParent(el: Element | undefined): HTMLElement | null {
	for (let p = el?.parentElement; p; p = p.parentElement) {
		if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
	}
	return null;
}
