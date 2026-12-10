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
		route: '/settings/profile',
		href: resolve('/settings/profile'),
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
		route: '/settings/devices',
		href: resolve('/settings/devices'),
		label: 'Devices',
		icon: 'devices',
		group: 'you'
	},
	{
		id: 'offline',
		route: '/settings/offline',
		href: resolve('/settings/offline'),
		label: 'Offline and downloads',
		icon: 'download',
		group: 'you'
	},
	{
		id: 'hidden',
		route: '/settings/hidden',
		href: resolve('/settings/hidden'),
		label: 'Hidden songs',
		icon: 'hide',
		group: 'you'
	},
	{
		id: 'connections',
		route: '/settings/connections',
		href: resolve('/settings/connections'),
		label: 'Connections',
		icon: 'link',
		group: 'you'
	},
	{
		id: 'libraries',
		route: '/settings/libraries',
		href: resolve('/settings/libraries'),
		label: 'Libraries',
		icon: 'folder',
		group: 'admin'
	},
	{
		id: 'accounts',
		route: '/settings/accounts',
		href: resolve('/settings/accounts'),
		label: 'Accounts',
		icon: 'user',
		group: 'admin'
	},
	{
		id: 'invites',
		route: '/settings/invites',
		href: resolve('/settings/invites'),
		label: 'Invites',
		icon: 'plus',
		group: 'admin'
	},
	{
		id: 'plugins',
		route: '/settings/plugins',
		href: resolve('/settings/plugins'),
		label: 'Plugins',
		icon: 'plugin',
		group: 'admin'
	},
	{
		id: 'audit',
		route: '/settings/audit',
		href: resolve('/settings/audit'),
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

/** The section whose page has this route id; nothing for the hub. */
export const activeSection = (routeId: string | null) => SETTINGS.find((s) => s.route === routeId);

/** Whether the page with this route id is the settings hub or one of the sections'. */
export const inSettings = (routeId: string | null) =>
	routeId === '/settings' || activeSection(routeId) !== undefined;
