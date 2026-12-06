import { expect, it } from 'vitest';
import { choose } from './choose';

it('plays a held copy under a controller, else streams while it may, else has nothing', () => {
	const table = [
		// local, controlled, blocked, chosen
		[true, true, false, 'local'],
		[true, true, true, 'local'],
		[true, false, false, 'stream'],
		[true, false, true, 'absent'],
		[false, true, false, 'stream'],
		[false, true, true, 'absent'],
		[false, false, false, 'stream'],
		[false, false, true, 'absent']
	] as const;
	for (const [local, controlled, blocked, chosen] of table) {
		expect(
			choose({ local, controlled, connectivity: { canStream: !blocked } }),
			`${[local, controlled, blocked]}`
		).toBe(chosen);
	}
});
