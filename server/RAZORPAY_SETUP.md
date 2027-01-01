# VOICE KING — Razorpay setup

## Render environment variables

Add these to the `voice-king-api` service in Render → Environment:

- `RAZORPAY_KEY_ID` — Razorpay **Test** key ID initially
- `RAZORPAY_KEY_SECRET` — matching Test key secret
- `RAZORPAY_WEBHOOK_SECRET` — a new webhook secret you choose in the Razorpay Dashboard

Never put the key secret or webhook secret in the Android app, GitHub, or chat.

## Webhook

In Razorpay Dashboard → Account & Settings → Webhooks, add:

`https://voice-king-api.onrender.com/api/webhooks/razorpay`

Subscribe to `order.paid` and `payment.captured`. Use the same webhook secret as `RAZORPAY_WEBHOOK_SECRET`. Configure Test Mode first; create a separate Live Mode webhook when going live.

## Flow

1. App requests a server-created order using a coin pack from the database.
2. App opens Razorpay Checkout with the returned public Key ID and Order ID.
3. App posts the Checkout response to the API.
4. Server validates the Checkout HMAC and fetches the payment from Razorpay; it credits only a captured payment.
5. Signed webhooks provide a second, asynchronous confirmation path. Event IDs and payment/order locking prevent duplicate coin credits.

Coin prices and coin quantities are read from the existing `pricing_settings.coin_packs` record. The app cannot submit its own price.

## Test then go live

Use Test Mode keys and test payments first. After successful end-to-end testing, replace the Render key variables with Live Mode keys and configure the Live webhook. Do not accept real payments until Razorpay account KYC and settlement setup are complete.
