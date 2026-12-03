import { expect, it } from 'vitest';
import { room } from './budget';

it('lets a file in that fits under the budget and the device’s room', () => {
	expect(room({ budget: 100, held: 60, next: 40, estimate: 1000 })).toBe('ok');
	expect(room({ budget: null, held: 60, next: 40, estimate: null })).toBe('ok');
});

it('says how much more the next file needs, and which limit stops it', () => {
	expect(room({ budget: 100, held: 70, next: 40, estimate: 1000 })).toEqual({
		need: 10,
		over: 'budget'
	});
	expect(room({ budget: 1000, held: 70, next: 40, estimate: 25 })).toEqual({
		need: 15,
		over: 'device'
	});
	expect(room({ budget: null, held: 70, next: 40, estimate: 0 })).toEqual({
		need: 40,
		over: 'device'
	});
});

it('counts a budget lowered below what is held in what is needed', () => {
	expect(room({ budget: 50, held: 70, next: 40, estimate: null })).toEqual({
		need: 60,
		over: 'budget'
	});
});

it('names the budget where both limits leave the same', () => {
	expect(room({ budget: 100, held: 70, next: 40, estimate: 30 })).toEqual({
		need: 10,
		over: 'budget'
	});
});
