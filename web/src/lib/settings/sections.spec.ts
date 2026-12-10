import { describe, expect, it } from 'vitest';
import { activeSection, groupsFor, inSettings, sectionsFor, SETTINGS } from './sections';

const ids = (role: Parameters<typeof sectionsFor>[0]) => sectionsFor(role).map((s) => s.id);

describe('sectionsFor', () => {
	it('gives a user no administration group', () => {
		expect(sectionsFor('user').every((s) => s.group === 'you')).toBe(true);
		expect(ids('user')).toEqual([
			'profile',
			'appearance',
			'devices',
			'offline',
			'hidden',
			'connections'
		]);
	});

	it('gives an admin the administration group without the audit log', () => {
		expect(ids('admin')).toContain('plugins');
		expect(ids('admin')).not.toContain('audit');
	});

	it('gives the owner every section', () => {
		expect(sectionsFor('owner')).toEqual(SETTINGS);
	});
});

describe('SETTINGS', () => {
	it('puts every section at /settings/ and its id', () => {
		for (const s of SETTINGS) expect(s.route).toBe(`/settings/${s.id}`);
	});
});

describe('groupsFor', () => {
	it('lists the groups a role has under their headings', () => {
		expect(groupsFor('user').map((g) => g.label)).toEqual(['You']);
		expect(groupsFor('admin').map((g) => g.label)).toEqual(['You', 'Server administration']);
	});
});

describe('activeSection', () => {
	it.each([
		['/settings/appearance', 'appearance'],
		['/settings/profile', 'profile'],
		['/settings/hidden', 'hidden'],
		['/settings/accounts', 'accounts']
	])('%s belongs to %s', (route, id) => {
		expect(activeSection(route)?.id).toBe(id);
	});

	it('is nothing for the hub or a library page', () => {
		expect(activeSection('/settings')).toBeUndefined();
		expect(activeSection('/albums')).toBeUndefined();
		expect(activeSection(null)).toBeUndefined();
	});
});

describe('inSettings', () => {
	it.each([
		['/settings', true],
		['/settings/appearance', true],
		['/settings/offline', true],
		['/account', false],
		['/admin/audit', false],
		['/settings/audit', true],
		['/albums', false],
		[null, false]
	])('%s: %s', (route, inside) => {
		expect(inSettings(route)).toBe(inside);
	});
});
