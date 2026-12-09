import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { mouse } from '$lib/test-mouse';
import { render } from 'vitest-browser-svelte';
import Resizer from './Resizer.svelte';

function mount(side: 'start' | 'end' | 'corner', value = 300, extra: object = {}) {
	const onpreview = vi.fn();
	const onresize = vi.fn();
	render(Resizer, {
		label: 'Panel width',
		value,
		min: 200,
		max: 400,
		side,
		onpreview,
		onresize,
		...extra
	});
	const el = page.getByRole('separator', { name: 'Panel width' });
	// The resizer sits on the edge of a positioned box, as in the shell.
	el.element().parentElement!.style.cssText =
		'position:fixed;left:20px;top:100px;width:300px;height:300px';
	return { el, onpreview, onresize };
}

it('exposes its value, range and a name', async () => {
	const { el } = mount('end');

	await expect.element(el).toHaveAttribute('aria-valuenow', '300');
	await expect.element(el).toHaveAttribute('aria-valuemin', '200');
	await expect.element(el).toHaveAttribute('aria-valuemax', '400');
});

it('a drag commits one size', async () => {
	const { el, onpreview, onresize } = mount('end');
	const box = el.element().getBoundingClientRect();
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];

	await mouse('mousePressed', x, y);
	await mouse('mouseMoved', x + 20, y);
	await mouse('mouseMoved', x + 50, y);
	await mouse('mouseMoved', x + 500, y);
	expect(onresize).not.toHaveBeenCalled();
	await mouse('mouseReleased', x + 500, y);

	expect(onpreview.mock.calls).toEqual([[320], [350], [400]]);
	expect(onresize.mock.calls).toEqual([[400]]);
});

it('a start edge grows as it is dragged left', async () => {
	const { el, onpreview, onresize } = mount('start');
	const box = el.element().getBoundingClientRect();
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];

	await mouse('mousePressed', x, y);
	await mouse('mouseMoved', x - 30, y);
	await mouse('mouseReleased', x - 30, y);

	expect(onpreview.mock.calls).toEqual([[330]]);
	expect(onresize.mock.calls).toEqual([[330]]);
});

it('steps with the arrow keys, one commit each, within its range', async () => {
	const { el, onpreview, onresize } = mount('end');
	el.element().focus();

	await userEvent.keyboard('{ArrowRight}');
	await userEvent.keyboard('{ArrowLeft}');

	expect(onresize.mock.calls).toEqual([[316], [284]]);
	expect(onpreview).not.toHaveBeenCalled();
});

it('a start edge grows with ArrowLeft', async () => {
	const { el, onresize } = mount('start');
	el.element().focus();

	await userEvent.keyboard('{ArrowLeft}');
	await userEvent.keyboard('{ArrowRight}');

	expect(onresize.mock.calls).toEqual([[316], [284]]);
});

it('does not step past its limit', async () => {
	const { el, onresize } = mount('end', 400);
	el.element().focus();

	await userEvent.keyboard('{ArrowRight}');

	expect(onresize).not.toHaveBeenCalled();
});

it('a drag released where it began still ends once', async () => {
	const { el, onpreview, onresize } = mount('end');
	const box = el.element().getBoundingClientRect();
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];

	await mouse('mousePressed', x, y);
	await mouse('mouseMoved', x + 40, y);
	await mouse('mouseMoved', x, y);
	await mouse('mouseReleased', x, y);

	expect(onpreview.mock.calls).toEqual([[340], [300]]);
	expect(onresize.mock.calls).toEqual([[300]]);
});

it('Home and End go to the limits', async () => {
	const { el, onresize } = mount('end');
	el.element().focus();

	await userEvent.keyboard('{Home}');
	await userEvent.keyboard('{End}');

	expect(onresize.mock.calls).toEqual([[200], [400]]);
});

it('takes its key steps from `step`', async () => {
	const step = vi.fn((size: number, delta: number) => (delta < 0 ? 200 : size + delta));
	const { el, onresize } = mount('end', 300, { step });
	el.element().focus();

	await userEvent.keyboard('{ArrowLeft}');

	expect(step).toHaveBeenCalledWith(300, -16);
	expect(onresize.mock.calls).toEqual([[200]]);
});

describe('a corner', () => {
	/** The handle's centre, for a drag that starts on it. */
	const centre = (el: { element: () => Element }) => {
		const box = el.element().getBoundingClientRect();
		return [box.x + box.width / 2, box.y + box.height / 2] as const;
	};

	it('grows by the larger of its rightward and upward drag', async () => {
		const { el, onpreview, onresize } = mount('corner');
		const [x, y] = centre(el);

		await mouse('mousePressed', x, y);
		await mouse('mouseMoved', x + 30, y - 10);
		await mouse('mouseMoved', x + 10, y - 50);
		await mouse('mouseMoved', x - 20, y + 5);
		await mouse('mouseReleased', x - 20, y + 5);

		expect(onpreview.mock.calls).toEqual([[330], [350], [295]]);
		expect(onresize.mock.calls).toEqual([[295]]);
	});

	it('stays within its limits', async () => {
		const { el, onresize } = mount('corner');
		const [x, y] = centre(el);

		await mouse('mousePressed', x, y);
		await mouse('mouseMoved', x + 500, y - 500);
		await mouse('mouseReleased', x + 500, y - 500);
		expect(onresize.mock.calls).toEqual([[400]]);
	});

	it('grows with Up and Right and shrinks with Down and Left', async () => {
		const { el, onresize } = mount('corner');
		el.element().focus();

		for (const key of ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft']) {
			await userEvent.keyboard(`{${key}}`);
		}

		expect(onresize.mock.calls).toEqual([[316], [316], [284], [284]]);
	});

	it('does not claim to be a vertical edge', async () => {
		const { el } = mount('corner');

		await expect.element(el).not.toHaveAttribute('aria-orientation');
	});
});
