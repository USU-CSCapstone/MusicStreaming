import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { WANTS } from './sync';

test('every write the device makes is classified by how it changes what downloads want', () => {
	const source = readFileSync(
		new URL('../../../../crates/catalog/src/mutate.rs', import.meta.url),
		'utf8'
	);
	const body = source.slice(source.indexOf('pub fn apply_in('));
	const arms = body.slice(body.indexOf('match name {'), body.indexOf('other =>'));
	const names = [...arms.matchAll(/^\s+"(\w+)" =>/gm)].map(([, name]) => name);
	expect(names).toHaveLength(11);
	expect(Object.keys(WANTS).sort()).toEqual(names.sort());
});
