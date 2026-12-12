// What the interface calls an account's role.

import type { User } from './api/types';

/** Each role's name, as an account's row or profile shows it. */
export const ROLE_LABELS: Record<User['role'], string> = {
	owner: 'Owner',
	admin: 'Admin',
	user: 'User'
};
