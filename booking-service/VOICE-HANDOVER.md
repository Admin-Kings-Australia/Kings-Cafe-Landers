# KINGS reservations v1

The shared service handles the two websites, staff book and private reservations API. Public voice booking mutations default to off. Check the live release and operation allowlist before connecting a phone workflow. Staging and production require separate agent IDs, credentials and data.

[Dashboard setup and dialogue](ELEVENAGENTS.md) · [OpenAPI 3.1](reservations.openapi.json) · [HTTPS examples](voice-examples.json)

## Run the rehearsal

Use Node 22.23.1, npm and OpenSSL. From the repository root run the following commands.

```sh
cd booking-service
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run spec:check
npm run rehearse
node --check public/app.js
node --check public/approval.js
```

The original 40 tests passed before editing. The clean install passed **73 of 73** tests including **33 of 33** private rehearsal checks. The schema validator accepted all ten operations and the generated specification matched the server contract. Both front-end scripts passed syntax checks. Tests use disposable databases, a controlled Brisbane clock and fake transports. The new suite makes real loopback HTTPS requests with a temporary local certificate. No browser automation or staff credentials are used to make voice requests.

For a manual session run `node tests/preview.mjs`. In a second shell copy the printed BASE and DIR assignments locally. They identify a loopback address and a temporary directory. Keep its contents private. The clock starts on 2 January 2027 at 06:00 Brisbane and advances each second. This sample checks a table without holding it.

```sh
curl --silent --show-error --cacert "$DIR/ca.pem" -H "@$DIR/headers" \
  -H 'X-Agent-Turns: 1' \
  -d '{"venue":"steakhouse","date":"2027-01-09","time":"18:30","guests":4}' \
  "${BASE}availability"
```

Repeat with the suffixes and request bodies in the examples. Replace sample IDs with values from this session. Increment the turn counter only on a new agent turn. Use fictional addresses ending in `.invalid`. Private review mail is written to `$DIR/mail`. Treat those files as sensitive. For a manual page test use the local CA only in an isolated test client. Never disable certificate checks or install it as a system root. The automated rehearsal handles the same review and decision calls without a browser. Ctrl+C or the one-hour limit closes the direct Node preview and removes its temporary directory. After an abnormal termination discard that specific rehearsal directory. Never forward the loopback port to the internet.

### What the tests demonstrate

| Area | Evidence |
| --- | --- |
| Creation and contact | Website and phone use one book and one email/phone pair. Both sender paths, short references, exact retries, shared cover counts, active totals, history and eligible jobs are asserted. |
| Boundaries | Brisbane midnight, invalid calendar dates, lead time, closures, blocked starts, café cutoff and missing rules, a café group of 100, and steakhouse 14 versus 15 are covered. |
| Privacy and consent | Neutral misses, legacy identification, shared family contacts, withheld or misleading caller ID, wrong venue, wrong conversation, scoped handles, denial, link reuse, scanner GET and review, transfer, stale correction and same-turn rejection are covered. The event gate tests interruptions, ambiguity, refusal and disconnection. |
| Competing writes | A web and phone race for the last covers, full-slot decrease, oversized increase, staff optimistic lock, two moves and a new closure all use the real SQLite transaction path. A forced receipt failure rolls back the booking and jobs. |
| Recovery and mail | Concurrent commits and status after restart recover one receipt. Later changes are flagged. Tests cover resend, skipped work, cancellation after a reminder, retry bounds, late SMTP acceptance, uncertainty, startup reconciliation and an unavailable callback queue. |
| Staff and isolation | Tests exercise authenticated staff data and resolution endpoints with an isolated fixture session, verify escaping paths, environment rejection, disabled integration and restored SQLite snapshots. Staff page layout on actual devices, a Docker build, external mail and real ElevenAgents behaviour need separate checks. |

## What changed

- `server.mjs`, `voice-http.mjs`, `voice-contract.mjs`, `voice.mjs` and `voice-approval.mjs` handle the ten narrow operations, authenticated call context, scoped lookups, private decisions, immutable proposals and durable receipts. `public/approval.*` serves the separate private review page.
- `store.mjs`, `reservations.mjs` and `venues.mjs` share synchronous mutations, eligibility and cover checks with the original writers. `migration.mjs` and `book-backup.mjs` handle upgrade and recovery. `public/app.js`, `index.html` and `style.css` add reference search, source, history, policy, callbacks and delivery exceptions inside the existing staff book.
- `mail-schedule.mjs`, `mail-worker.mjs`, `booking-email.mjs` and `rehearsal-inbox.mjs` own the outbox, state checks, existing sender routing, receipt content and isolated staging mailbox. The approved artwork, steakhouse schedule and existing confirmation renderer remain in place.
- Package files pin the validator, JSON runtime validation and international phone validation. The Dockerfile now includes the approved schedule. `openapi.mjs` builds and checks the JSON contract. Regenerate with `npm run spec:build` and `node tests/make-examples.mjs` after a contract change. See `tests/voice*.test.mjs`, `tests/rehearsal.mjs`, `tests/turn-gate.mjs` and `tests/preview.mjs`.

### Service rules and staff operation

The deployed code and current breakfast form auto-confirm a successful booking. Older prose said staff confirmation and mentioned a 12-person limit. Neither matched that code. Existing web paths, form fields, campaign tags, retry keys, receipt IDs and staff sessions remain compatible. Both website receipts now include a short reference. The steakhouse site already displays the reference. The café can optionally show it on its thank-you page. Confirmation mail carries it. No form change is needed.

### One room and two-hour stays

The room holds **50 guests at once across both venues**. Each booking occupies two hours from its chosen start. A table at 11:30 counts at 13:00 and releases at 13:30. Capacity uses the peak inside the proposed interval, including later arrivals. A party leaving at the same moment another arrives frees its seats immediately. Pending, confirmed and arrived count once. Cancelled and no-show release covers. A move excludes exactly its original ID. Existing bookings are preserved.

Breakfast starts run from 07:00 through 11:30 every half hour. The café retains its 366-day website horizon and daily opening rule, with no additional party cap below room capacity. Never infer café lunch from breakfast. Steakhouse starts run every 30 minutes from 13:00 through 20:30, with dinner from 16:00, up to 14 per online table, 90 days ahead. For a steakhouse group of 15 or more, offer to connect the caller to a manager. The availability result is `staff_required` with `next_step=offer_manager_transfer`. Never split the group. A callback requires separate consent if a transfer cannot go ahead. The booking API does not dial or transfer calls.

The service reads `cafe-schedule.json` and `steakhouse-schedule.json` or the corresponding `CAFE_SCHEDULE_FILE` and `STEAKHOUSE_SCHEDULE_FILE` overrides. Keep `durationMinutes`, `sharedCapacity` and `covers` consistent across the room. Both venue files define party cap, horizon, weekdays (Sunday 0 to Saturday 6) and closed dates. Optional `leadMinutes` is nonnegative and `blocks` is a list of objects with date and time. Review then restart for a policy change. Staff can inspect the policy in the daily book. No seat assignment, cancellation deadline or deposit rule has been added.

Phone creation saves confirmed status. A future confirmed booking may stay confirmed after an edit or become cancelled. All other transitions belong to staff. Protected or closed cases go to staff. Cross-channel duplicates at the same venue and start with matching name and at least one matching contact are flagged. Another start or booking name can proceed. Existing web retry semantics are preserved. A phone edit never overwrites staff notes, the shared profile, booking source, campaign data or received timestamp.

Open **Daily bookings** for the correct venue. Search by reference, then open **Details** for event times, source, previous and new sittings, statuses and callback state. The calendar still counts all statuses, daily active totals exclude cancellations and no-shows, and received reports count the original creation date. **Staff follow-up** lists all open callbacks for that venue, the most recent 30 resolved tickets and up to 50 recent mail alerts. Mark resolved only after follow-up. A callback is separate from capacity. Staff PATCH still changes status and staff notes only. A cancellation through the staff HTTP route queues a receipt. Legacy direct store callers retain silent cancellation unless they opt in.

## Mail contract for the email builder

The booking service is the only sender. Never create a second consumer to send these events. A write transaction saves the reservation, a versioned `booking_events` row, any voice receipt and outbox jobs together. The immutable event has a string ID and booking ID, millisecond timestamp, source, action, version and previous/current JSON snapshots of service, date, time, guests and status. Guest requests remain in `bookings.notes` and staff notes remain separate. The worker renders from the current eligible booking and the private queue payload.

| `booking_mail.kind` | Dispatch eligibility and contents |
| --- | --- |
| `verification` | Uses a unique approval ID, active unconsumed scope and expiry. Resolve only the stored contact or the new guest’s confirmed email. Purpose and private review link only. No marketing, reminder or reservation effect. |
| `confirmed` | Confirmed, current revision, before sitting. Existing branded template with reference. |
| `change_receipt` | Confirmed, current revision, before sitting. Previous name, service, time, date and guests are in `previous`. Current details come from the saved row. A request change is acknowledged without exposing private text. |
| `cancellation_receipt` | Only the cancelled revision. Queued once, with a 24-hour dispatch window. Obsolete waiting work is suppressed. |
| `resend` | Active future confirmed booking only. Render latest confirmation to the stored address. One use per verified grant and a ten-minute per-booking cooldown. No reminder changes. |
| `threeDays`, `oneDay`, `evening`, `threeHours`, `twoHours` | Current confirmed revision only. Café uses 72h, 24h, 17:00 previous Brisbane day and 3h. The first three require two hours of lead before their due time. The 3h cutoff is inclusive. Café messages expire two hours after due or by the sitting. Steakhouse uses 24h and 2h with a two-hour and ten-minute expiry window respectively. Past due times are skipped on scheduling. |

A move or status transition advances `revision`. An edit without a move retains the reminder sequence. Superseded unsent receipts retire. The unique job key is booking, kind, revision and event ID, with unique approval IDs for private reviews. Initial legacy message and provider IDs remain compatible. Later revisions or events add a suffix. Google Workspace remains the default route. The existing verified steakhouse sender switch, reply routing and no-reply wording remain in effect. Resend receives a stable provider idempotency header. Disable click rewriting and analytics on private approval links and confirm this on staging.

The worker claims a specific row, checks state again immediately before SMTP and only acknowledges its claim. No database lock spans SMTP. A successful handoff records `sent` internally, meaning provider acceptance only. Known temporary failures back off 1, 2, 4 and 8 minutes, up to five attempts within expiry. Permanent failure becomes `failed`. Ambiguous or abandoned handoffs become `uncertain`. A late success after supersession becomes `accepted_obsolete`. Check the provider before any manual resend. Never infer delivery, undo the reservation, or restart old reminders. A status replay reports the original receipt and its notification state at commit.

## Release and recovery

1. **Separate staging.** Have the authorised host create an isolated HTTPS service from the reviewed branch with its own persistent volume, no production data, no production credentials, one Node process, and a trusted TLS terminator. Restrict direct access to its internal HTTP listener. Use the existing full-repository build and start commands from `render.yaml`. Explicitly set `BOOK_ENVIRONMENT=staging`, `NODE_ENV=production` for secure staff cookies, a fresh `DATABASE_PATH` and a private absolute `VOICE_TEST_INBOX` directory outside the app. Use only synthetic guests. The staging worker uses a filesystem mailbox for `.invalid` recipients and cannot use the live SMTP routes. Never clone a production disk or use a production database in preview.
2. **Transport and access.** Enable `VOICE_TRUST_PROXY=true` for voice transport only after verifying the sole ingress overwrites both forwarded IP and protocol and rejects public cleartext. Native HTTPS works in the local rehearsal. Require HTTPS for the fixed origin, the API and the private approval page. Disable body, header, fragment, tool-result and query logging. Protect the mailbox and database with restricted volume access. No staff cookies, caller ID or spoken values are authentication for the machine.
3. **Secrets.** Provision separate random 32-byte or stronger base64url values in the server secret store. `VOICE_LINK_KEY` is an independent private signing key. If omitted, the server generates it in a protected mode-0600 file beside the database. Protect that file and include it in restricted host recovery procedures. `VOICE_ACCESS_JSON` is an object with `environment`, `origin` (exact HTTPS origin without trailing slash) and a `credentials` array. Each entry has `token` (environment name, underscore, then 43–128 random base64url characters), `agents` (approved starting IDs), `venues` and `operations` (explicit operation IDs). For a verifier-only service configuration replace `token` with `authorizationSha256`, the lowercase SHA-256 hex of the exact Authorization header value including the Bearer prefix and space, with no trailing newline. Provide exactly one of the two. Never commit either value. Store the matching Authorization header only in that environment’s ElevenLabs secret store. Never commit configuration values. Remove or rotate a credential and restart to revoke it. Scope includes the credential, environment, agent, conversation and venue. Rotation makes old grants and receipt queries unavailable to the replacement credential. Reconcile outstanding actions first.
4. **Roll out privately.** `VOICE_ENABLED` defaults off. Begin with only availability enabled and `VOICE_WRITES=false`. Next allow lookup start and result. These can queue verification emails. Verify permission, real bindings and failed-tool handling with fake mail. Test the callback queue, the absence of seat holds, and resends separately. In staging only, set `VOICE_WRITES=true` and allow preparation for create with commit and status. Add change after creation passes. Add cancellation last. Scope grants by venue. Verify the staff book, old/new days, contact record and jobs after each step. Do not enable a tool if its variables or prerequisites cannot be enforced.
5. **Production remains off.** A separate production configuration, an explicit owner launch decision, `VOICE_OWNER_LAUNCH=approved` and `VOICE_WRITES=true` are all required for production writes. Do not provide those settings to previews. Rehearse rollback first. To pause mutations remove `VOICE_WRITES` and restart. Status recovery remains available for authorised operations. To stop all voice and approval traffic set `VOICE_ENABLED=false` and restart. The web paths and staff sessions are independent. Existing valid transactional mail still runs unless separately paused with `MAIL_DISABLED=true`. Do not overlap old and new workers during a release.
6. **Audit.** `voice_audit` records time, trace, opaque scope, operation, HTTP status and result, including private decisions. Booking events and action receipts record the durable effects. Avoid transcripts and request logs. The fixed 15-minute limits include 600 per credential, 90 per conversation, 120 per available caller and tighter budgets of 120, 16 and 20 respectively for lookup and send operations. Destinations get eight attempts per window. Lookup mail suppression stays neutral. Review retention for logs, grants, tickets, mail payloads and backups. Expired proposals are scrubbed on subsequent voice traffic. No general historical purge policy is assumed.

### SQLite migration and rollback rehearsal

Use private absolute paths. The following commands show the tested copy mechanism. They refuse to overwrite a destination. Use an isolated book for practice. The production run is a later, separately authorised maintenance operation.

```sh
node book-backup.mjs "$SOURCE_BOOK" "$NEW_BACKUP"
node book-backup.mjs "$NEW_BACKUP" "$FRESH_RESTORE"
```

Stop ingress and drain workers before schema cutover. Take and verify an off-volume backup before starting the new code. The helper uses SQLite VACUUM INTO with integrity and foreign-key checks, avoiding a raw copy of an active WAL database. Retain legacy migrations. The upgrade additionally snapshots non-empty books under `backups/before-voice-*.sqlite`, labels the environment, assigns unique references, records source and schedule revision, and copies all legacy outbox attempts and states. New auxiliary tables share the existing book. Existing unlabelled books are treated as production. Reopening a matching book is idempotent.

Prefer disabling phone writes for an incident. For a pre-traffic rollback, stop both writers and worker, preserve a fresh incident snapshot, copy the pre-upgrade backup to a new path, point the previous release at that fresh file with mail paused and verify reservations, received totals, queue state and sender configuration. Never mix old WAL or SHM files with a restored database. **If any writes occurred since backup, do not roll back over them.** Reconcile all web, staff and phone changes plus provider handoffs against the incident snapshot first. Prefer a forward repair where possible. Resume a single worker only after suppressing already accepted mail.

## Decisions still needed

- Keep special closure dates, blocked starts and group exceptions up to date at both venues.
- Confirm email as the private channel and approve the extra exact-proposal email for all writes. No SMS integration is enabled. Phone-only booking would need a verified mobile identity, an approved notification provider, a revised customer key and nullable email migration, deduplication and a contact recovery process. Until then use a callback.
- Name the person or shift monitoring each venue’s callbacks and uncertain delivery alerts. Set retention and escalation expectations. Approve isolated hosting, the Kings Admin staging agent ID and the release sequence before any launch.
