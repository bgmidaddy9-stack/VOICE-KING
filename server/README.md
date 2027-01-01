# VOICE KING API

Express API starter for the VOICE KING Expo client. It is **not deployed** and is not production-ready until a private environment is configured and the checks below pass.

## Runtime configuration

Copy `.env.example` to `.env` on the server only. Never commit `.env` or send database credentials through chat.

Required:
- `DATABASE_URL`: Neon `voice_king` database connection string, preferably pooled for the API runtime.
- `NEON_AUTH_JWKS_URL`: JWKS URL from Neon Auth settings.
- `OWNER_BOOTSTRAP_EMAIL`: the single pre-seeded owner claim email.

Also configure:
- `ALLOWED_ORIGINS`: exact production web origins; mobile native requests do not rely on browser CORS.
- `NEON_AUTH_ISSUER` and `NEON_AUTH_AUDIENCE`: set only to values confirmed from a real Neon Auth access token / resource configuration. Do not guess these values.
- `PGSSL=require` and `PORT` as appropriate for the host.

## Routes

- `GET /health`: API and database readiness.
- `GET /api/me`: authenticated profile, role, VIP level, permissions and wallet balance.
- `POST /api/bootstrap/owner`: one-time verified-email owner claim; owner receives MAX VIP.
- `GET /api/rooms`: discover public live rooms.
- `POST /api/rooms`: create a room (2–12 seats; public/private).
- `POST /api/rooms/:id/join`: join a room; private rooms currently require an invitation flow that is not implemented.
- `GET /api/wallet`: read coin balance.
- `GET /api/owner/co-owners`: owner-only two-seat overview.
- `PUT /api/owner/co-owners/:seat`: assign a registered user and explicit permission keys to seat 1 or 2.
- `GET /api/owner/settings`: owner-only pricing, gift and membership-plan settings.
- `PUT /api/owner/settings/:key`: owner-only JSON pricing setting update with audit log.

## Security / release gates

1. Confirm Neon Auth JWT claim names and values using a real verified test account. The current middleware expects `sub`, `email`, and a boolean `email_verified` or `emailVerified` claim. If Neon returns verification state elsewhere, adapt the verifier before enabling owner bootstrap.
2. Confirm token issuer/audience and set both env vars when available.
3. Configure a production HTTPS domain, trusted origins, SMTP sender, secrets, database pool limits, backups and monitoring.
4. Add invitation-backed private-room access, a voice provider (for example LiveKit), signed room tokens, moderation controls, push notifications and reconnection handling.
5. Add payment provider checkout and verified server webhooks before granting coins or memberships. Never trust client-side payment success.
6. Add automated integration tests for sign-up, email verification, owner bootstrap, role isolation, room capacity, seat reassignment, and pricing audit logs.
7. Add app-store policy, privacy policy, terms, abuse reporting, age/safety controls and data deletion workflow.

The room API currently manages room metadata and membership only. It does **not** provide live audio. The wallet endpoint is read-only; no client can mint coins. Payment and gifting are not active until server-side ledger and payment verification are implemented.