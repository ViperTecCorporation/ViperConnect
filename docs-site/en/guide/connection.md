# Connect a session

## Zapo SDK version

The `zapo-js` dependency is pinned to **1.14.0**. The upgrade improves announced
availability after name changes, group-message context, usernames and session
recovery for retry requests. Audio/Lottie sticker reception and existing
contracts remain supported. See the [webhook contract](./webhooks#audio-stickers).
Without a session or `ZAPO_WEB_VERSION` override, the Web version follows the
installed SDK's `WA_VERSION` (`2.3000.1055156383` in this release). Web recovery
after 405 stays enabled; Mobile Primary retains the device app version. See
[version precedence and reconnection](./concepts#whatsapp-version-and-reconnection).
The custom VoIP plugin in `vendor/zapo-voip` remains unchanged; an SDK upgrade
does not automatically implement new group or catalog endpoints.
The SDK's forced Signal session rebuild option is not automatically enabled
by the application. See [Recover a contact's encryption](./contacts#recover-contact-encryption)
for the manual per-contact maintenance action.

Redis/SQLite stores are pinned to **1.5.0** and preserve the new account-type
field `advAccountType`. SQLite applies additive migration `0023`, without
replacing identities or deleting sessions. Generation/liveness patches were
revalidated in CJS/ESM; this does not prove stability for every real workload.
Mobile Primary coex enrollment, message scheduling/cancellation and newsletter
media are new SDK capabilities, **not exposed by the ViperConnect API**.

Signal PQXDH requires server flags `pq_keys_upload` and
`pq_1on1_message_enabled`, a compatible store and ML-KEM runtime. **Noise PQ
stays off by default**: the application does not set `noisePq`. There is no new
public Manager/ENV toggle. Persistent keys require compatible
[backup/storage](./session-storage#zapo-113-and-post-quantum-keys).
The SDK upgrade does not replace the custom VoIP plugin with upstream video
features. Source: [Zapo 1.14.0](https://github.com/vinikjkkj/zapo/releases/tag/v1.14.0).

## Initial connection recovery

A recognized initial transport failure (such as connection timeout or network
reset) retains one managed instance and schedules another attempt using the
existing 1–60 second backoff. Initial callers still receive the original error;
while waiting, operations requiring the client may receive
`503 zapo_startup_recovery_pending`. This does not confirm an open connection
or automatically replay any message.

Every attempt revalidates registration, configuration, generation and lease.
Suspension, removal, provider/identity changes and manual disconnect cancel
recovery. If a previously paired account loses auth while waiting, recovery
stops with `zapo_startup_recovery_auth_missing` instead of silently starting QR
pairing. Unknown, configuration or cryptographic failures are not retried as
network errors. Web version, 405 recovery and SDK PQ flags are unchanged.

### Local bursts and Redis diagnostics

Optional group-cache hydration uses batches of at most four mappings per
invocation and yields between batches/groups. It rechecks socket, generation,
store and cancellation before continuing, without changing auth/cryptography
or restarting connections. Ten invocations may still issue forty concurrent
writes; events for one session may also overlap. This is not a global
per-session/worker quota or disk SLA.

Redis health checks retain the 15s cadence and 200ms warning threshold, with
one ping in flight. Slow/failure warnings add numeric fields `roundTripMs`,
`intervalDelayMs`, `eventLoopWindowMaxMs`, `eventLoopUtilization` and
`processCpuPercent`; unavailable telemetry is omitted. The local histogram
uses 20ms resolution. Window metrics may include work before the ping: they
support correlation, not exact attribution to server, network or scheduling.
No new ENV, timeout or connection is introduced. An older warning without
these fields does not prove Redis server slowness.

Register a phone number with the Zapo engine, then request either a QR code or
pairing code. Keep the same connection type until the session is deregistered.

```bash
curl -X POST "https://api.yourdomain.com/v15.0/15551234567/register" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"provider":"zapo","connectionType":"qrcode","zapoWebClientProfile":"default","label":"Sales"}'
```

## QR client profile

For a new QR session, `zapoWebClientProfile` accepts `default` (the existing Web
behavior), `wa_personal` (panel label **Personal WhatsApp**, UserAgent `ANDROID`)
or `wa_business` (**WhatsApp Business**, `SMB_IOS`). Personal keeps Android
Tablet and QR marker `e`. Starting with 4.0.37, Business defaults to iPad
(DeviceProps `IPAD`), `SMB_IOS`, WebInfo and QR `e`.
The user validated pairing, messages and media in local dev on 2026-10-14,
without the 401 seen with SMB_ANDROID. This does not guarantee every device
or network. Web version, keys, history and VoIP port 3480 are unchanged;
this is not Mobile Primary. Default/personal are unaffected. Publishing does
not automatically upgrade the VPS.

The profile is stored in Redis and reapplied on login, including deferred
payload construction. Personal/Business require QR, not pairing codes.
Changing a registered profile requires deregistration and a new link.
Do not remove other sessions' credentials.

Use `pairing_code` instead of `qrcode` when the phone must type a generated
code. Connection updates are also delivered through Socket.IO. Wait for the
connected status before sending traffic.

## Safe reconnection

### Temporary Business profile diagnostics

A server administrator can enable diagnostics for **one Business session** with
`zapo_business_diagnostics.json` beside the compiled `zapo_business_diagnostics.js`
module. Set `phone` (digits only) and `expiresAt` (UTC ISO, at most 30 minutes
ahead), then restart the worker. Personal settings remain unchanged, although
the restart briefly reconnects its sessions. Diagnostics are disabled by default;
missing, invalid or expired configuration enables no collection. Remove the
activation file after testing.

`ZAPO_BUSINESS_DIAGNOSTIC` only reports registration/login enums, identity
validation stages and inbound/outbound node types. It excludes QR, bytes, keys,
signatures, tokens, message IDs, recipients and content. Output expires and is
limited to 200 records per instance. Hooks do not bypass cryptographic checks,
resend events or modify the handshake. They depend on the pinned Zapo internals
and require revalidation before library upgrades; real acceptance remains unproven.

- A normal disconnect should reconnect automatically when `autoConnect` is on.
- Deregistration removes the native credentials and requires a new pairing.
- Do not run two owners for the same session.
- Keep Valkey and the session data volume persistent across container updates.

## Passkey bridge across separate workers

When Zapo requests a WebAuthn assertion, read `GET /passkey-bridge/pending` or
`GET /passkey-bridge/{bridgeId}/pending`. Use that request's `bridge_id`, never
an identifier from another pairing attempt. These routes require the global
token, the owning session's token, a valid embedded token or an administrator
Manager login; knowing the bridge ID does not grant access.

```http
POST /passkey-bridge/{bridgeId}/assertion
Authorization: Bearer YOUR_TOKEN
Content-Type: application/json

{"credential_id":"BASE64URL_ID","assertion_json":{"authenticatorData":"AUTHENTICATOR_RESPONSE"}}
```

HTTP forwards the assertion to the owning worker over internal RPC for both
Redis and SQLite sessions. The worker rechecks ownership, generation, phone,
active bridge and expiry before resolving the existing signer. It never creates
a client, opens the worker's SQLite file in the web process or connects an
offline session. An older bridge cannot answer a newer request for the same phone.

HTTP `200` with `status=response-sent` confirms delivery to the signer only.
`POST /passkey-bridge/{bridgeId}/confirm` returns
`provider_managed_confirmation=true` for Zapo and does **not** force `completed`.
Only `auth_paired` confirms authentication completion. Read
`GET /passkey-bridge/{bridgeId}/status`; a persisted `completed` result can be
queried again without another device operation.

`PASSKEY_BRIDGE_TTL_SECONDS` sets the original deadline (120s default, minimum
30s); assertion and confirmation do not renew it. Atomic Redis CAS updates retain
absolute expiry and cannot overwrite concurrent completion or recreate a
cancelled/expired bridge. At most three local metadata checks are attempted,
not three assertion submissions.

Errors: `404` missing/expired request; `409` ownership, generation, bridge or
pending-state conflict/suspended session; `502/503` unconfirmed result or
unavailable worker/RPC. POSTs are not automatically retried: timeout can occur
after signer delivery. Check status before acting. Synthetic process-isolation
tests do not establish real-device authentication.
