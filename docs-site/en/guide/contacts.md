# Contacts

## Cache counts and ERP progress

`GET /{phone}/contacts` retains `total_count` for canonical LID contacts in the
session, `raw_total_count` for raw records and `ignored_count` for excluded
aliases/non-canonical records. The total is not the current page length or a
sum across sessions. The panel requests a minimal page to show this total;
failure leaves the count unknown rather than zero.

These counts describe the observed cache, not proof of the phone's complete
address book. ViperERP must use the snapshot/delta from `contacts/changes`,
persist each page before its checkpoint, and track progress through that feed.
Do not count tombstones as active contacts or use legacy counts as a cursor,
proof of completed synchronization or authorization to delete ERP records.

## Safe replication v1 (ViperERP)

Additive contract included in version 4.0.45; applying the image is required.
Publication does not prove deployment or ViperERP acceptance. Existing routes are unchanged.
With the normal API token in `Authorization` and session access, call
`GET /{phone}/contacts/capabilities`: `read`/`delta` describe the new routes,
not the old directory. Only Zapo + SQLite supports v1; Redis reports false/501,
without presenting SCAN as delta. No WhatsApp connection or legacy-engine fallback.
Capability does not prove worker availability or initialized storage.

`GET /{phone}/contacts/changes?limit=100` returns
`{schema_version:1,session_id,contacts,next_cursor,has_more}`. Without cursor,
it reads a fixed LID snapshot, then a commit-sequence journal. Limit 1–200
(default 100), without OFFSET/SCAN/full COUNT per page. Commit consumer data
before saving cursor; keep polling `next_cursor` after `has_more=false`.
Replays are at least once and require idempotency; polling checkpoints may
include later commits. Contact rows and triggers share the same transaction,
covering equal/older timestamps and rollback. Initial O(directory) seeding
per generation writes auxiliary tables, never native contacts. Owner RPC has
a 15s deadline, no retry; web never opens the remote file and Redis does not
receive a directory/journal copy.

Items carry canonical LID `user_id`, opaque `version`, `deleted` and
`last_updated_ms` (not a cursor). `provider_phone_number` preserves exact
Zapo digits; `phone_number` keeps Brazilian display formatting. Do not turn
LID into PN, apply heuristics to provider PN or use username as identity.
Names/username come only from contact store, without network/alias enrichment.
`GET /{phone}/contacts/{user_id}` reads exact LID with the same version.
Physical deletion/clear/prune creates tombstones and individual 404; logical
TTL alone does not emit an event. **Cache removal is not proof of remote
deletion. ERP must not delete because of absence or tombstones.** Observations
may persist after logical TTL.

Signed cursors bind session/storage/owner/generation and expire after 24h per
round. Supported restore/migration/owner changes invalidate old ones.
410 `contact_sync_generation_changed`/`contact_sync_cursor_expired` requires
a fresh load without deleting ERP records. Superseded versions remain at
least 7 days; opportunistic cleanup removes at most 1,000/read, keeping current
anchors/tombstones. No polling means no new scheduled cleanup; retention is
not a disk-size ceiling. Manual concurrent file copies are not supported restore.

`PATCH /{phone}/contacts/{user_id}` validates
`{expected_version,full_name?,phone_number?}` and returns **501
contact_sync_outbound_not_supported**. No remote CAS comparison/execution,
import, Zapo write or retry is performed. Installed `chat.set(Contact)` lacks
distributed CAS: `outbound=false`, `outbound_cas=false`. A cache version is
not authority for address-book overwrite or replay of uncertain mutations.

Failures never become empty success: 400 invalid input; 401/403 auth/scope;
404 absent contact; 409 incompatible provider/owner/generation/state; 410
expired cursor/changed generation; 501 missing capability; 503 unavailable
worker/schema/record or invalid response. Never advance cursor on errors.
Full coordination contract/tests: `docs/vipererp-contacts-sync-contract.md`.
Synthetic SDK/SQLite/HTTP/reopen/restore tests do not deploy or accept the ERP consumer.

## Recover a contact's encryption {#recover-contact-encryption}

In the session's **Contacts** tab, use the affected contact's refresh icon,
labelled **Recover encryption** in its tooltip and accessible name. The label
does not overlap the icon row. Confirm the warning. Use only when investigating encryption failures
such as “Waiting for this message”, not merely an offline recipient or a missing
delivery receipt.

A worker communication failure while listing contacts returns HTTP 503 with
the stable code `contact_directory_unavailable` or `session_storage_worker_unavailable`,
without terminating the web process. Lightweight SQLite queries have a 15s
deadline; expired queued reads are not executed. This does not cancel accepted
writes or automatically recover encryption or replay a message.

```bash
curl -X POST "https://your-domain/15551234567/contacts/recover-crypto" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"user_id":"000000000000002@lid","confirm":true}'
```

```json
{"success":true,"user_id":"000000000000002@lid","resent":false,"cooldown_seconds":300}
```

- Uses normal API authentication: global token, session token, or a Manager
  credential assigned to this session. Do not use the VoIP service token.
- Requires an already connected Zapo session and a LID in its contact cache.
  Use the exact `user_id` from `GET /{phone}/contacts`, not a phone number,
  username, group or device address.
- Runs on the owning worker and calls the official Zapo 1.11.0
  `message.syncSignalSession(user_id, { force: true })`. Deletes the Signal
  session for that address and fetches a replacement, preserving the identity.
  Does not request an identity change or refresh the device list.
- Does not clear the account, log out, start pairing, resend old messages or
  change other contacts or the custom VoIP plugin. This is not transactional:
  failure after deletion can leave that address pending reconstruction.
  There is no automatic rollback.
- An atomic Redis reservation allows one attempt per session/LID every five
  minutes, including failed attempts. This action is not automatically retried.
- Success confirms that the SDK operation completed, not message delivery or
  recovery of old content. Validate a new send deliberately. Other devices
  may require further investigation.

Errors: `400` invalid LID/confirmation; `401/403` authentication/scope;
`404 contact_not_found`; `409` incompatible provider or disconnected session;
`429 contact_crypto_recovery_cooldown` with `Retry-After: 300`; `502` failed or
unconfirmed operation, including RPC timeout. Timeout does not prove cancellation:
do not retry immediately. Logs `ZAPO_CONTACT_CRYPTO_RECOVERY_STARTED`,
`_COMPLETED` and `_FAILED` contain the session and LID, not keys or message content.

The contacts endpoint returns the cached directory for a Zapo session. Results
are cursor-paginated and use a canonical LID-first identity contract.

```http
GET /15551234567/contacts?cursor=0&limit=100&q=mar
Authorization: Bearer YOUR_TOKEN
```

```json
{
  "contacts": [
    {
      "user_id": "12345678901234@lid",
      "phone_number": "15557654321",
      "username": "maria",
      "name": "Maria"
    }
  ],
  "next_cursor": "100",
  "has_more": true
}
```

`user_id` is the canonical LID, `phone_number` contains digits only and
`username` is optional. A username complements the identity; it does not
replace the phone number or LID. Searches start after three characters in the
Manager.

Contact import is idempotent. When the network confirms a new canonical LID,
the local alias cache is updated and the response returns the resolved value.

## Contact errors in the panel and API

The panel displays the public API explanation in Portuguese by default, or
English according to `UNOAPI_API_LANGUAGE`. HTTP status and symbolic `error_code`
remain unchanged. Integrations must use those fields rather than compare message
text. No new permission or configuration is needed; authentication and session
isolation are unchanged. Address-book import errors include:

- `400`: identifies the invalid phone, name, LID or username field.
- `404 zapo_contact_phone_not_found`: identity resolution failed before saving.
  Check the country code, area code and number. The contact was not saved; this
  **does not prove that the number does not use WhatsApp**.
- `409 zapo_client_not_connected` or `zapo_session_owned_by_another_worker`:
  check the session connection and owning worker rather than repeat the import.
- `501 contact_book_not_configured`: address-book registration is not configured.
- `503 zapo_contact_lookup_unavailable`: lookup is temporarily unavailable,
  not a negative result about the recipient.

Example HTTP 404 with English API configuration, without real data:

```json
{
  "error": "Could not resolve this contact's WhatsApp identifier. Check the country code, area code and number. The contact was not saved; this does not prove that the number does not use WhatsApp.",
  "error_code": "zapo_contact_phone_not_found"
}
```

Listing, search and encryption recovery also explain known failures, including
missing confirmation and the five-minute cooldown. Recovery failure or timeout
does not prove cancellation or undo a completed change. Unknown internal errors
remain generic, without showing stacks, private URLs or credentials. The panel
does not automatically retry imports, resend messages or recover encryption.
If saving is unconfirmed, refresh the address book before retrying. Better error
text does not itself fix provider failures.

## PN/LID mappings and group participant names

`GET /v15.0/{phone}/jidmap/{contact}` reads a phone/LID mapping.
`GET /v15.0/{phone}/jidmap` listing requires `JIDMAP_LIST_ENABLED`; its default
scope is `session`, while `scope=global` reads legacy shared records. Both retain
the route's session authentication and authorization scope.

For SQLite sessions, local records are read on the owning worker; the HTTP
process does not open its database. An absent key is a genuine cache miss.
SQLite/RPC failure, generation changes or an ongoing migration produce explicit
errors (`409` conflicts; `503` unavailability), not a silently incomplete HTTP
`200` listing or stale Redis fallback. Responses do not expose internal diagnostics.

With group-management routes enabled,
`GET /v15.0/{phone}/groups/{groupId}/join_requests` resolves participant names
through cached PN/LID aliases only. It visits at most four distinct identities
and stops cycles, including PN → LID → PN. Unknown names fall back to an already
available username, phone or LID; no identity is fabricated and no WhatsApp
lookup is performed solely to obtain a name. Group permissions, participant
approval and addressing contracts are unchanged.
