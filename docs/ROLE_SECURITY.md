# VOICE KING role and VIP policy

## Role hierarchy
- `main_owner`: exactly one account; maximum VIP entitlement (`vip_level = 2147483647` / UI label `MAX`), all platform permissions, and authority to grant/revoke Co-Owner permissions.
- `co_owner`: at most two accounts; only permissions explicitly granted by the Main Owner. Cannot grant permissions, alter role hierarchy, transfer ownership, or modify Owner security/billing credentials.
- `user`, `moderator`: ordinary roles; no implicit administrative privileges.

## Required server-side enforcement
1. Verify the Neon Auth session/JWT on every protected API request using the configured JWKS URL.
2. Resolve the authenticated subject from the verified token; never accept user ID, role, VIP level, or permissions from client request bodies.
3. Map the verified auth subject to `public.app_users.auth_subject`.
4. Authorize each Co-Owner operation against `role_permissions` plus the Owner-managed grants. Deny by default.
5. Only a `main_owner` may create/revoke Co-Owner grants. Enforce at most two active Co-Owners in a transaction with a row/advisory lock.
6. Keep owner-only operations separate: ownership changes, role hierarchy, security credentials, payment provider secrets, and global platform shutdown.
7. Record every admin mutation in `admin_audit_logs` with actor, action, target, timestamp and metadata.
8. Assign the Main Owner role only after the exact configured email has completed verified sign-up and atomically claims a one-time server-side bootstrap record.

## Permission keys
`users.manage`, `rooms.manage`, `moderation.manage`, `gifts.manage`, `memberships.manage`, `pricing.manage`, `audit.view`, `roles.manage`, `analytics.view`.

The app screen currently demonstrates permission selection locally. It does not yet call an authorization API. Do not treat UI state as security enforcement.