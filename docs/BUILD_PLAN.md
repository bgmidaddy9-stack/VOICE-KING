# VOICE KING build plan

## Foundation in place
- Neon PostgreSQL project and schema.
- Neon Auth email/password with email OTP verification.
- Main Owner one-time claim table and MAX VIP entitlement.
- Exactly two Co-Owner seats and permission grant table.
- Express API starter with JWT/JWKS validation, rate limiting, health check, profile provisioning, room metadata endpoints, wallet read, owner pricing settings and audit logs.
- Expo Router visual starter.

## Required before a testable beta
1. Confirm real Neon Auth access-token claims; finish native mobile sign-up/sign-in/session persistence and sign-out.
2. Connect mobile app to API and replace all preview/local state with server data.
3. Deploy API to an HTTPS host with private Neon secrets and production CORS/origin settings.
4. Add LiveKit (or equivalent) and issue short-lived room access tokens only after backend membership checks.
5. Implement private-room invites, room moderation, chat/DM, friend graph, gifts and a ledger-safe coin spending flow.
6. Integrate an approved payment gateway and verify signed webhooks before crediting coins or VIP.
7. Add tests, abuse prevention, privacy/terms, reporting, account deletion and production monitoring.
8. Build and sign Android APK/AAB after the production configuration is complete.

## Release status
No APK, deployed API, live audio service or payment integration exists yet. Do not represent this source as a completed or production-ready app.