import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import EditableTitle from './EditableTitle.svelte';

const field = () => page.getByRole('textbox', { name: 'Playlist title' });
const shown = () => page.getByRole('button', { name: 'Road Trip' });

describe('EditableTitle.svelte', () => {
	it('becomes a field when pressed, and Enter saves what was typed', async () => {
		const onsave = vi.fn();
		render(EditableTitle, { title: 'Road Trip', label: 'Playlist title', onsave });
		await shown().click();
		await expect.element(field()).toHaveFocus();
		await expect.element(field()).toHaveValue('Road Trip');
		await userEvent.keyboard('Drive North{Enter}');
		expect(onsave).toHaveBeenCalledExactlyOnceWith('Drive North');
		await expect.element(field()).not.toBeInTheDocument();
		await expect.element(shown()).toHaveFocus();
	});

	it('does not save on the Enter that accepts an input method’s candidate', async () => {
		const onsave = vi.fn();
		render(EditableTitle, { title: 'Road Trip', label: 'Playlist title', onsave, editing: true });
		await userEvent.keyboard('とうき');
		field()
			.element()
			.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
			);
		expect(onsave).not.toHaveBeenCalled();
		await expect.element(field()).toBeInTheDocument();
	});

	it('starts as a field, its text selected, when it is told to', async () => {
		const onsave = vi.fn();
		render(EditableTitle, { title: 'Road Trip', label: 'Playlist title', onsave, editing: true });
		await expect.element(field()).toHaveFocus();
		const input = field().element() as HTMLInputElement;
		expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Road Trip'.length]);
		// Leaving it saves too.
		await userEvent.keyboard('Gym');
		input.blur();
		expect(onsave).toHaveBeenCalledExactlyOnceWith('Gym');
	});

	it('saves nothing for Escape, an empty title or the same one, and Escape gives focus back', async () => {
		const onsave = vi.fn();
		render(EditableTitle, { title: 'Road Trip', label: 'Playlist title', onsave });
		await shown().click();
		await userEvent.keyboard('Other{Escape}');
		await expect.element(shown()).toHaveFocus();

		await shown().click();
		await userEvent.clear(field());
		await userEvent.keyboard('   {Enter}');
		await shown().click();
		await userEvent.keyboard('{Enter}');
		expect(onsave).not.toHaveBeenCalled();
	});
});
