# KINGS booking book

A small Node.js service with SQLite storage and a responsive staff page. The café sends through Google Workspace. The steakhouse can use its own verified sender. Requires Node 22.13+ (tested on 22.23.1). Node 22 still labels its built-in SQLite module experimental.

## Run locally

From `booking-service/`:

```sh
npm ci
export ALLOWED_ORIGINS='http://localhost:4174'
npm start
```

Open `http://localhost:4174/bookings`. Set `DATABASE_PATH` to choose storage; default is `./data/bookings.sqlite`. No sample guests are inserted. For local Vite form testing, add its exact origin to `ALLOWED_ORIGINS` and set `VITE_RESERVATION_ENDPOINT=http://localhost:4174/api/bookings` in the campaign’s ignored `.env.local`, then restart Vite. Use test contacts only while verifying.

The shared four-digit PIN is generated beside the database in a mode-0600 file named `staff-pin`. A manager can read it in the private Render shell or set a replacement using the `STAFF_PIN` environment secret.

## Booking email

Set `GOOGLE_MAIL_APP_PASSWORD` privately for `info@kingsaustralia.com`. Both venues use this route until a steakhouse sender is selected. SQLite queues a confirmation on booking. Café reminders remain at 72 hours, 24 hours, 5 pm the previous evening and 3 hours before the sitting. Steakhouse guests get reminders 24 hours and 2 hours before the table in Brisbane time. Cancelled bookings stop pending mail. Short-notice bookings skip reminder times already past.

On startup the service retires pending steakhouse reminders from the previous schedule and adds missing future ones. It preserves delivery history. Guests who already received an evening or three-hour reminder skip its equivalent. The two-hour reminder expires ten minutes after its due time to prevent stale arrival advice. Artwork in email-assets/reminders covers the current sittings. If a new sitting has no artwork the heading uses live text.

The active service reads these settings from its Render environment. Keep credentials out of the repository. A sender change affects future deliveries, including pending reminders. Previously sent messages stay sent.

1. Verify `kingssteaksandseafood.com.au` in Resend using its exact DKIM record and its return-path MX and SPF records. Keep the website records and the existing DMARC policy intact. Verify forwarding separately if using the bookings address for replies.
2. Stage a domain-restricted sending key in `STEAKHOUSE_RESEND_API_KEY` and deploy. Leave `STEAKHOUSE_MAIL_FROM` unset during testing.
3. From the Render shell, run `node booking-service/send-steakhouse-sample.mjs bookings recipient@example.com` with an authorised recipient substituted. Use `no-reply` instead of `bookings` if forwarding is unavailable. This command sends one labelled example without accessing the booking database. An optional final argument of `oneDay` or `twoHours` selects one reminder sample. Verify the recipient inbox, both sizes of the inline booth artwork, and the authentication results. An SMTP success alone only confirms acceptance by the provider.
4. Set `STEAKHOUSE_MAIL_FROM` to the tested address, either `bookings@kingssteaksandseafood.com.au` or `no-reply@kingssteaksandseafood.com.au`. Deploy and verify the startup log identifies each venue's sender. An invalid sender or missing key pauses the selected steakhouse route. Unset the address and redeploy to restore the shared Google sender.

## Deploy the landing page and bookings together

From the **repository root**, build with:

```sh
docker build -f booking-service/Dockerfile -t kings-bookings .
```

Run this image on one Node/container host behind HTTPS, attach a **persistent volume at `/data`**, and provide `ALLOWED_ORIGINS` (exact HTTPS origin of your site). The image listens on port 4174. Use the host’s secret settings, not frontend variables or committed files. Mount ownership must allow the container’s `node` user (UID 1000) to write.

Routes:

| URL | Purpose |
| --- | --- |
| `/` | Redirect to the breakfast campaign |
| `/escape-the-usual-breakfast/` | Existing landing page, built with `/api/bookings` enabled |
| `/bookings` | Staff sign-in and daily guest list |
| `/api/bookings` | Shared form endpoint (POST); staff daily list (GET) |

Use one running instance with one durable disk. Do not use ephemeral/serverless disk or multiple replicas with separate databases. For multiple writers/replicas, migrate to managed PostgreSQL. The service does not arrange hosting, a domain, backups or HTTPS automatically.

Alternatively keep landing pages on their current host, point their `VITE_RESERVATION_ENDPOINT` to `https://YOUR-BOOKING-HOST/api/bookings`, and allow each landing-page origin. Serve staff page and staff API on the same host so secure session cookies work. If you want `/bookings` on the original domain, route `/bookings`, `/bookings/*` and `/api/*` to this service through that domain’s reverse proxy, or host the supplied combined image there. GitHub Pages has no reverse-proxy or Node runtime.

`NODE_ENV=production` makes staff cookies Secure: HTTPS is required. `TRUST_PROXY=true` is only for a trusted proxy that overwrites `X-Forwarded-For`; otherwise leave false. Without it, rate limits apply to the proxy’s IP, which may group visitors together. Tune deployment rate limits after testing real traffic. Five incorrect PINs lock sign-in for 15 minutes across all devices. The lock survives restarts. Booking submissions are limited to 30 per IP per 15 minutes. Internet exposure should include the host’s standard request/body/time limits and abuse controls.

## Connect any campaign

Send JSON to `POST /api/bookings`, with `Content-Type: application/json` and `Idempotency-Key: <unique UUID>`. Keep the same key and identical payload when retrying an uncertain response; use a new key after changing details. The supplied React integration keeps this key while the form stays open/in memory; refreshing the page loses it, so staff should check possible duplicates if a customer reports a retry after reload.

```json
{
  "name": "Test Guest",
  "email": "guest@example.com",
  "phone": "+61412345678",
  "date": "2027-01-15",
  "time": "09:00",
  "guests": 3,
  "notes": "Birthday breakfast",
  "attribution": {
    "campaign": "escape-the-usual-breakfast",
    "landing_path": "/escape-the-usual-breakfast/",
    "utm_source": "facebook",
    "utm_medium": "paid_social",
    "utm_campaign": "skip-the-usual-breakfast",
    "utm_content": "creative-03"
  }
}
```

Successful response: `201 {"id":"...","status":"confirmed","replayed":false}`. An identical retry returns 200 and the existing ID/status. Do not show a successful submission or fire a conversion until a valid saved receipt returns. No customer details go in the thank-you URL. Attribution captures landing-time parameters only; no ad pixels, ad-platform uploads or marketing consent are introduced.

Current rules mirror the existing form: a positive whole-number guest count, half-hour slots 07:00–11:30 Brisbane time, future times within the next 366 days. These are **request slots, not capacity/availability guarantees**. Breakfast service finishes at noon, followed by the lunch menu. All requests require staff confirmation. Notes limit is 1,000 characters; private staff notes 2,000. Local Australian numbers are normalized to +61; international numbers need a country code.

## Staff use

1. Sign in and check today’s list. Change the date for future or past bookings.
2. Tap Call, or open Details for email, guest requests and booking history.
3. Set Confirmed after contacting the guest. Set Arrived when they attend. Cancellation/no-show removes them from active totals.
4. Add staff notes and save. If another device changed the booking, close Details, refresh and reopen before editing again.

History matches the exact normalized email + phone pair. A changed phone or email creates a separate customer record; no fuzzy merging. Booking count includes cancellations; attended count includes only Arrived. Campaign information remains in the database for the later reporting project. Staff sign-in uses a shared café password in stage one; individual accounts and per-person audit trails are not included. To revoke all sessions when rotating the password, stop the service and delete records from the `sessions` table before restart (or let sessions expire within 12 hours).

## Backup and retention

Back up the SQLite database daily using SQLite’s online backup API or a volume snapshot that is consistent with SQLite WAL, and store backups privately outside the runtime disk. Copying only the `.sqlite` file while the service is running can miss WAL writes. A simple maintenance backup is: stop the service, copy the entire `/data` directory, restart. Test restoring a backup to a separate instance before going live. Never commit database files or real booking fixtures.

Choose a retention period and restricted backup access with the owner before accepting customer data. There is no automated deletion schedule or export UI in this stage. Remove test bookings from the production database before launch; do not delete a database that already holds real bookings.

## Launch checklist

- Host and domain selected; persistent disk mounted and backup/restore tested.
- HTTPS, strong staff password and origin allowlist configured; confirm staff can sign in on phones/tablet.
- Confirm 07:00–11:30 request times and 12-guest maximum; review customer privacy wording and retention.
- Submit a test via the real landing page; verify one saved booking, Brisbane date, notes and campaign tags.
- Retry an identical request; verify no duplicate. Confirm another device sees it within 30 seconds.
- Test call/email links, status changes, refresh, login expiry, midnight rollover and outage recovery.
- Remove test records and distribute the staff URL/password privately.

## Verification

`npm test`: 14 passing checks. Landing-page `npm run build`: passed. UI script syntax check: passed. Tests invoke the actual HTTP handler using streams, without opening a listening socket. Browser/device QA and deployed end-to-end/Docker checks remain unverified because this environment denied local listening (`EPERM`). No live deployment or customer messaging was performed.

## Prepared Render deployment

The root `render.yaml` prepares one paid web service in Singapore with a 1 GB persistent disk. It builds the existing campaign with the shared endpoint enabled and serves it at `/escape-the-usual-breakfast/`; staff use `/bookings` on the same Render URL. A long staff password is generated by Render. The server automatically allows its `RENDER_EXTERNAL_URL`, alongside the configured GitHub Pages origin.

[Review deployment on Render](https://render.com/deploy?repo=https://github.com/Admin-Kings-Australia/Kings-Cafe-Landers/tree/codex/shared-booking-system). Review the current charges, sign in, and complete the hosting setup before any service is activated. No Render service has been provisioned by adding these files. Automatic code deployments are off.

The GitHub Pages `/bookings/` page is an isolated design preview using fictional records. It does not call this API or store customer records. After the live host is verified, use the live staff URL; the existing GitHub Pages campaign must be separately rebuilt with the full live API URL if it is to accept bookings there.
