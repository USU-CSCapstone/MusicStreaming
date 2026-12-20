import { resolve } from '$app/paths';
import type { User } from '$lib/api/types';
import type { IconName } from '$lib/components/Icon.svelte';

export type SettingsSection = {
	id: string;
	/** The route a page of the section has, which says whether the section is the one on screen. */
	route: string;
	href: string;
	label: string;
	icon: IconName;
	group: 'you' | 'admin';
	/** Only the owner has it. */
	owner?: true;
};

/** Every settings section in the order they are listed. */
export const SETTINGS: SettingsSection[] = [
	{
		id: 'profile',
		route: '/account',
		href: resolve('/account'),
		label: 'Profile',
		icon: 'user',
		group: 'you'
	},
	{
		id: 'appearance',
		route: '/settings/appearance',
		href: resolve('/settings/appearance'),
		label: 'Appearance',
		icon: 'sun',
		group: 'you'
	},
	{
		id: 'devices',
		route: '/account',
		href: resolve('/account'),
		label: 'Devices',
		icon: 'devices',
		group: 'you'
	},
	{
		id: 'offline',
		route: '/account',
		href: resolve('/account'),
		label: 'Offline and downloads',
		icon: 'download',
		group: 'you'
	},
	{
		id: 'hidden',
		route: '/account/hidden',
		href: resolve('/account/hidden'),
		label: 'Hidden songs',
		icon: 'hide',
		group: 'you'
	},
	{
		id: 'connections',
		route: '/account',
		href: resolve('/account'),
		label: 'Connections',
		icon: 'link',
		group: 'you'
	},
	{
		id: 'libraries',
		route: '/admin/libraries',
		href: resolve('/admin/libraries'),
		label: 'Libraries',
		icon: 'folder',
		group: 'admin'
	},
	{
		id: 'accounts',
		route: '/admin/accounts',
		href: resolve('/admin/accounts'),
		label: 'Accounts',
		icon: 'user',
		group: 'admin'
	},
	{
		id: 'invites',
		route: '/admin/invites',
		href: resolve('/admin/invites'),
		label: 'Invites',
		icon: 'plus',
		group: 'admin'
	},
	{
		id: 'plugins',
		route: '/admin/plugins',
		href: resolve('/admin/plugins'),
		label: 'Plugins',
		icon: 'plugin',
		group: 'admin'
	},
	{
		id: 'audit',
		route: '/admin/audit',
		href: resolve('/admin/audit'),
		label: 'Audit log',
		icon: 'list',
		group: 'admin',
		owner: true
	}
];

/** The sections a role has: a user only its own, an admin the server's too, the owner its audit log. */
export function sectionsFor(role: User['role']): SettingsSection[] {
	return SETTINGS.filter(
		(s) => (role !== 'user' || s.group === 'you') && (role === 'owner' || !s.owner)
	);
}

/** The groups of the sections a role has, in order and never empty, each with its heading. */
export function groupsFor(role: User['role']): { label: string; sections: SettingsSection[] }[] {
	const sections = sectionsFor(role);
	return [
		{ label: 'You', sections: sections.filter((s) => s.group === 'you') },
		{ label: 'Server administration', sections: sections.filter((s) => s.group === 'admin') }
	].filter((group) => group.sections.length > 0);
}

/**
 * The section whose page has this route id, the first listed where sections share a page.
 * Nothing for the hub.
 */
export const activeSection = (routeId: string | null) => SETTINGS.find((s) => s.route === routeId);

/** Whether the page with this route id is the settings hub or one of the sections'. */
export const inSettings = (routeId: string | null) =>
	routeId === '/settings' || activeSection(routeId) !== undefined;
