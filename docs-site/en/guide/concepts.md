---
title: How the API works
description: The minimum mental model for sessions, identities, messages, media and webhooks.
---

# How the API works

These five concepts explain the message path without requiring knowledge of the
internal implementation.

## 1. A session is one connected account

The `{phone}` route value identifies the session carrying traffic; it is not the
message recipient.

```http
POST /v15.0/{session}/messages
```

- `{session}` is the connected account;
- `to` is the destination conversation;
- `version` preserves the HTTP contract version.

### WhatsApp version and reconnection

The initial WhatsApp Web version follows this precedence: the session's Manager
value → owning worker's `ZAPO_WEB_VERSION` → the installed Zapo SDK's `WA_VERSION`.
A blank Manager value inherits the worker; an unset/blank ENV inherits the SDK.
In Zapo 1.14.0 this is `2.3000.1055156383`: upgrading the dependency updates the
default without another revision pinned in ViperConnect or a network lookup on
each connection. Existing overrides are preserved: leave both the session field
and ENV blank to follow the SDK. This is neither the product's `4.x` version nor
the HTTP `v15.0` prefix.

`recoverFromClientTooOld:true` lets Zapo fetch the current version from
`https://web.whatsapp.com/sw.js` only after `405/failure_client_too_old`, then
reconnect the same client. The override lasts one attempt and does not update
Manager, ENV or credentials; a new instance starts with the configured version.
The manual value is therefore an initial version, not an absolute pin. Recovery
does not guarantee future protocol compatibility or fix fetch/parser failures.

ViperConnect retains its lease and generation for at most 45s, permits one SDK
connection attempt per episode and does not start a competing client. Each
connect revalidates ownership, configuration and storage state. Manual disconnect,
logout, migration and lease loss prevent a late recovery from reopening the
socket. If recovery does not complete, normal cleanup discards the client and
waits at least 60s before retrying. An outstanding SDK fetch may finish, but
cannot authorize connecting a discarded client.

The DEV fix after withdrawing 4.0.49 coalesces repeated 405 events into one
lookup per client. Before applying the returned revision, the adapter requires
the same current client/generation and the same active recovery episode. A late
result cannot change a cancelled client's revision or borrow permission from
a later episode. This per-instance guard validates audited SDK hooks and fails
with `zapo_sdk_recovery_unsupported_runtime` if they disappear, without changing
the global prototype or disabling official recovery.

Concurrent bind/send requests for one session also share pending initialization:
the cache does not release a client before `connect()` settles. Different sessions
keep independent initialization, versions and profiles. These are DEV-tested
fixes, not production validation with ten real accounts.

Saving the Manager version uses the existing reload flow and may reconnect the
session/interrupt calls; HTTP success does not confirm Online. Only Web accepts
overrides (3–5 numeric parts, at most 54 characters); invalid values are rejected
without silent fallback. `ZAPO_CONNECTION_POLICY` logs the initial version and
owner. Mobile Primary retains `deviceInfo.appVersion` and its previous policy,
without Web ENV or automatic Android versions on iOS credentials. This error
does not justify deleting credentials, SQLite or pairing again.

### Transport isolation and diagnostics

Version 4.0.50 adds a bounded classification stage before business handlers.
IQ `result/error` replies matching a pending query on the current connection
do not wait behind PQ key maintenance/status work that needs those replies.
Other stanzas retain the normal pipeline, ACKs and cryptography; the eight
business slots are not increased and PQ is not disabled. Noise session and
generation are checked before and after decoding. The classifier runs one task
at a time; both queues share 4096 waiting credits. Probe input is limited to
256 KiB and inflated output to 2 MiB; the cache bounds retained stanza bytes
to 8 MiB, not total RSS/heap. Larger frames, custom `inflateFrame` or registered
stanza filters retain their original path, outside the priority guarantee.
A full cache does not stop IQ probes; a normal message may be decoded again.
Close clears queued tasks without resetting already-active counters.

WhatsApp account flags can enable Signal PQ independently of Noise PQ. The
real canary had PQ off; the enabled path was exercised only with a synthetic
server. Fixed liveness does not establish a new PQ drain guarantee during
migration/backups or validate all real accounts.

Version 4.0.49 fences inbound work to its originating Noise connection.
Queued or decoded work from a discarded connection cannot run on its replacement;
an already-running handler cannot send its receipt through the new connection.
Outbound messages are not automatically replayed. Existing inbound redelivery and
deduplication remain responsible for recovery. Credentials, persistent data,
certificate checks and PQ policy are unchanged. This Node-only fix covers both
CJS/ESM distributions of reviewed Zapo 1.13.0 and 1.14.0; another SDK version requires review and
installation fails explicitly instead of silently applying an outdated patch.

The watchdog still samples local transport state every 15s without extra pings.
A brief Online interval no longer resets the failure episode: that requires 30s
of continuously observed availability. An Offline sample at least 60s after the
episode began can recover only that session through existing lease/backoff checks.
Watchdog attempts are at least 60s apart. Manual disconnect, ownership loss and
generation changes continue to take precedence.

`ZAPO_TRANSPORT_DIAGNOSTIC` observes a fixed allowlist: Noise decode/handshake,
queue saturation, keepalive and socket open/close failures. It includes a session
hash and bounded numeric counters, never stanzas, content, URLs, raw errors,
tokens or keys. At most one record per event/session every 30s includes the count
of suppressed repetitions; global trace is not enabled.

Diagnostics also distinguish `SOCKET_OPEN_START`, `NOISE_START` and
`NOISE_READY`. Matching stages of an attempt include `socketElapsedMs` and
`noiseElapsedMs`, without copying SDK context, URLs or keys. These durations
include worker scheduling delays: they do not isolate network latency or prove
an IPv4/IPv6 fault.

This does not establish the initial trigger of the reported 4.0.48 instability.
RPC and SDK changed together; RPC benchmarks and reconnection tests do not replace
real-account validation. Versions 4.0.48 and 4.0.49 were withdrawn; do not install
4.0.49 as a validated fix. Its successor requires an authorized canary before
promotion. Commit history was preserved.

## 2. The token authenticates the installation

```http
Authorization: Bearer YOUR_TOKEN
```

Never place tokens in query strings, logs or public examples. The
[interactive API](/en/api-reference) lets you edit the URL and token locally.

## 3. One person may have multiple identity forms

The phone number is useful for display and compatibility. When available,
`user_id` is the canonical identity. `username` is an optional alias.

```json
{
  "to": "15557654321",
  "user_id": "273877414502425@lid",
  "username": "maria",
  "type": "text",
  "text": { "body": "Hello" }
}
```

Resolution prefers a valid `user_id`, then the local identity cache, then a
network lookup only when needed. See [Identities and contacts](/en/guide/contacts).

## 4. Request acceptance and delivery are different moments

HTTP `200` from `/messages` means the request was accepted. Final state arrives
asynchronously in the webhook.

| Moment | Observe | Meaning |
| --- | --- | --- |
| accepted | HTTP response | valid payload and send started |
| sent | `statuses[].status = sent` | message published |
| delivered | `delivered` | destination device received it |
| read or played | `read` or `played` | recipient confirmation |
| failed | `failed` with `errors[]` | final error to record |

Store the returned ID and correlate later status events with it.

## 5. Media has a source, persistence and download path

Use exactly one outgoing source: `link`, `id` or the ViperConnect `base64`
extension. For persisted incoming media, webhooks keep both `id` and `url` for
compatibility. New consumers should prefer the ID and the API download route
instead of coupling directly to a storage bucket.

```text
HTTP client
   | authenticate, register and send
   v
ViperConnect API -> queue -> session worker -> network
   ^                                      |
   | normalized webhook                   | events and receipts
   +--------------------------------------+
```

Heavy work such as video preparation can run in a dedicated worker without
blocking regular messages. Valkey stores state and indexes; RabbitMQ transports
jobs and retries.

Core payloads follow a Cloud API-compatible shape. ViperConnect-only features
are marked as extensions and do not replace the existing URL or ID contracts.
Use guides to learn flows and the [interactive API](/en/api-reference) for exact
schemas and responses.

