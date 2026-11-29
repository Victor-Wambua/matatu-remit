export const ROLES = ['owner', 'manager', 'crew'] as const;
export type Role = (typeof ROLES)[number];

/**
 * What each role may do. The server checks these on every route (`perm`); the web app only reads the
 * same table to decide what to show. A crew member is additionally limited to their own vehicle and
 * balance: see `server/domain/scope.ts`.
 */
export const PERMISSIONS = {
  'fleet.view': ['owner', 'manager'],
  'setup.manage': ['owner'],
  'target.change': ['owner'],
  'cash.record': ['owner', 'manager'],
  'day.close': ['owner', 'manager'],
  'deduction.decide': ['owner', 'manager'],
  'dispute.resolve': ['owner'],
  'waiver.create': ['owner'],
  'week.settle': ['owner', 'manager'],
  'week.reopen': ['owner'],
  'exception.resolve': ['owner', 'manager'],
  'audit.view': ['owner', 'manager'],
  'statement.view': ['owner', 'manager'],
  'crew.self': ['crew'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, permission: Permission): boolean =>
  (PERMISSIONS[permission] as readonly Role[]).includes(role);

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  manager: 'Manager',
  crew: 'Crew',
};
