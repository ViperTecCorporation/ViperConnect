# Webhooks

## Automation metadata in echoes

Sends carrying authenticated optional `automation` in the
[messages API](./messages#erp-automation-metadata) include it inside
`message_echoes[]` for the existing ViperChat/Chatwoot destination. The contract
also covers media/PDF and interactive/Pix messages, including the existing
simple-Pix-to-text echo adaptation. Synthetic example:

```json
{
  "field": "smb_message_echoes",
  "value": {
    "messaging_product": "whatsapp",
    "message_echoes": [{
      "id": "synthetic-uno-id",
      "provider_message_id": "SYNTHETIC_PROVIDER_ID",
      "from": "14155550101",
      "to": "14155550102",
      "type": "text",
      "text": { "body": "Synthetic reminder" },
      "automation": {
        "source": "vipererp",
        "type": "payment_reminder",
        "reference_id": "synthetic-123456"
      }
    }]
  }
}
```

`id` remains the public UnoAPI ID. The optional opaque `provider_message_id`
and quote/reaction correlation aliases remain unchanged. For partner official-provider +
ViperConnect inboxes, ViperChat must correlate the existing actual transport IDs
and merge metadata even when the external provider event arrives first. **The external provider's native webhook
does not receive or return this field.** Never manufacture a `wamid.` prefix,
replace IDs, deduplicate by ERP reference or interpret missing `automation` as
proof of a manual send. Interpretation/merging in ViperChat belongs to the consumer.

Queue envelopes retain the block across retries, delays and echo completion.
Replays without inline metadata query the session-scoped persisted ID/alias
binding within its retention. Lookup failures remain retryable errors rather
than acknowledging an echo with lost metadata. There is no distributed
exactly-once guarantee and no second marker-only event. Other webhooks, incoming
messages and receipts do not gain the field. It is never sent to WhatsApp.

## Send confirmation and auxiliary media caching (Zapo)

After a Zapo-accepted send, the worker records and queues the `sent` receipt
**before** downloading/copying media into its cache and publishing the echo.
A slow or unavailable auxiliary copy must not keep an accepted message waiting
for send confirmation. `sent` does not mean `delivered` or `read`; those stages
require actual WhatsApp receipts. Recovery does not replace a known delivered,
read or played state with `sent`.

The auxiliary copy streams HTTP → storage instead of calling `arrayBuffer()`
on the entire document. It has its own 60-second transfer deadline, independent
of `FETCH_TIMEOUT_MS`, without a new ENV setting. S3 keeps its existing bounded
multipart settings and scheduled deletion. Streaming does not mean zero RAM:
HTTP buffers and bounded multipart parts are still allocated.

If cache, echo or receipt queuing fails after acceptance, a retry checks the
persisted own key (`fromMe=true`) and identities in the **same session**, republishes
the confirmation and resumes completion without calling WhatsApp send again.
Confirmed cache metadata is reused only for the matching session/message/MIME;
already staged Base64 media is not downloaded again. This Zapo completion guard
also applies with `outgoingIdempotency` disabled. An unavailable guard fails
closed instead of blindly resending. Explicit provider errors remain `failed`,
never an invented `sent` outcome.

Repeated events retain the same `id` and `provider_message_id`; consumers must
deduplicate/merge by identity and stage. This is not a distributed exactly-once
transaction: protection depends on persisted, retained acceptance evidence.
Existing session/generation fences remain in force during migration and restore.
Do not remove evidence to force a retry or reuse IDs for other content. Exhausted
retries may leave auxiliary completion in a dead-letter queue without changing
a previously accepted send into a failed send.

A transport failure **before** proven acceptance keeps the existing AMQP retry
policy (normally 60 seconds). An isolated `ECONNRESET` cannot identify whether
the source storage, WhatsApp or an intermediary reset the connection.
`OUTGOING_COMPLETION_FAILED` with `phase=post_send` identifies auxiliary failure
without the signed URL or media content. Existing historical messages are not
automatically repaired; DEV tests do not mean deployment.

## Delivery isolation and lag diagnostics

The broker routes live deliveries into 16 fixed durable queues,
`outgoing.live.0` through `outgoing.live.15`, selected by a session hash, never a
contact hash. Each lane consumes serially. A shared process budget permits at
most `min(16, UNOAPI_QUEUE_OUTGOING_PREFETCH)` active HTTP deliveries (four by
default), not that many per lane. The global router uses prefetch one and does
not perform HTTP. History keeps its dedicated processing and delivery queues.
Hash collisions share a lane: this is not a strict ViperChat account quota or
a guarantee of global ordering across processes or retries.

Payloads, public IDs, filters, current credentials, publisher confirms and retry
budgets remain unchanged. Routing does not count as an HTTP attempt. A consumer
webhook-consumer deadline aborts the HTTP signal and fences late publish/HTTP calls in that
context. Other consumers retain their previous timeout semantics without aborting
long-lived SDK callbacks. Finished contexts cannot taint new events' trace or age.
Non-cancellable external work may still finish internally; a previous
recipient acceptance cannot be recalled. Delivery remains at least once and
receivers must deduplicate by message ID.

AMQP deliveries may include three diagnostic headers without message content:

- `X-ViperConnect-First-Queued-At`: first-publication epoch milliseconds,
  preserved across fanout/retries; not the original WhatsApp event time.
- `X-ViperConnect-Queue-Lane`: `live` or `history`.
- `X-ViperConnect-Trace-Id`: operational UUID without phone, token or contact ID.

When a configured authentication header conflicts, authentication is preserved
and telemetry is omitted. ViperChat accepts these values only on authenticated
UnoAPI webhooks. History must not raise live-traffic lag alarms. HTTP 200 means
webhook acceptance, not display, audio playback or an empty pipeline.

**Deployment:** update the broker coherently while preserving legacy/global,
history, retry and new lane queues. An old broker does not consume the new
lanes. Before reverting to an older image, drain the lanes or retain a compatible
consumer; never purge or republish jobs as a shortcut. Local synthetic tests
do not mean production deployment or real-device acceptance.

## Audio stickers

**Scope agreed on 2026-11-29:** this phase only covers **receiving an audio
sticker and delivering both components in the webhook**. Sending audio stickers
through the API is outside this phase and is tracked as future work. This does
not replace real-message reception validation or consumer-side playback support.

Zapo 1.12.2 recognizes `audioStickerMessage` and `lottieStickerMessage`.
Uno delivers **one `type=sticker` message**, not a second audio bubble. The
optional `sticker.audio` component is separately downloaded/decrypted by Zapo
and saved in the session's normal local/S3 media storage:

```json
{
  "id": "UNO_UUID",
  "provider_message_id": "PROVIDER_ID",
  "type": "sticker",
  "sticker": {
    "id": "999123456789/UNO_UUID",
    "mime_type": "image/webp",
    "url": "https://media.example.test/sticker.webp",
    "animated": true,
    "audio": {
      "available": true,
      "id": "999123456789/UNO_UUID-sticker-audio",
      "mime_type": "audio/ogg",
      "url": "https://media.example.test/sticker-audio.ogg",
      "filename": "UNO_UUID-sticker-audio.ogg",
      "file_size": 12345,
      "seconds": 3
    }
  }
}
```

This is an item in `value.messages`; own-message echoes preserve the same
object in `value.message_echoes` with `field=smb_message_echoes` for ViperChat.
Existing authentication, session scope, webhook filters, queue, IDs, replay
and media TTL still apply. No new permission or ENV is needed. S3 URLs are
signed for seven days; the ID works with the existing media endpoints while
the object exists. The audio ID is distinct so it never overwrites the image.
Deduplicate messages by session/ID and files separately by each component's
ID/hash, not by the sticker image alone.

No provider audio means no `audio` field. Download failure, including audio
above 16 MiB, produces `audio: {"available":false,"error":"download_failed"}`.
Storage failure produces `storage_failed`. Neither exposes partial bytes/URLs
nor blocks the visual sticker. There is no independent automatic audio
retry/reupload, transcription or autoplay. `seconds` is optional; `sha256`
follows `WEBHOOK_INCLUDE_MEDIA_DATA`. Keys, encrypted CDN URLs, Base64 and
buffers are never exposed. Each component keeps its MIME. `animated` mirrors
the provider; `is_lottie=true` needs a consumer-side Lottie renderer and does
not convert the file to WebP. The strict Typebot adapter removes `audio`,
`animated` and `is_lottie`, preserving the previous visual sticker behavior.

**Send limitation:** `sticker.link`/`base64` still send the visual sticker only.
The SDK fixes raw wrapped sends, but its typed API does not automatically build
the audio wrapper. This delivery adds no HTTP sticker+audio composer. Bubble
playback and native cache/dedupe need ViperChat support. Synthetic local tests
do not prove receipt of a real audio sticker or production deployment.

Sources: [1.12.2 release](https://github.com/vinikjkkj/zapo/releases/tag/v1.12.2)
and [envelope fix](https://github.com/vinikjkkj/zapo/pull/353).

### Future work: sending audio stickers

- [ ] Implement combined API sending: define and document the payload,
  prepare/send image and audio in the official envelope, and test IDs, echoes,
  quotes/expiration and failures with synthetic tests and a real send.

This is not implemented or included in the current reception/webhook scope.
The received webhook's `sticker.audio` object is not an available send contract.

## Zapo delivery and read occurrence times

For Zapo receipts, `statuses[].timestamp` carries the explicit occurrence time
from the stanza's `t` attribute, in Unix seconds. Every ID in a batch receives
that time. Only positive valid integers up to five minutes in the future are
accepted; missing, invalid or millisecond values omit the field. Message creation
time and webhook arrival time are never substituted.

Timestamped `sent`, `delivered` and `read` receipts may arrive after an equal or
more advanced status. They are forwarded without regressing the stored message
state. Repeated/regressive callbacks without a timestamp remain suppressed.
Consumers must idempotently merge occurrences by ID/provider/stage and retain
the earliest valid occurrence, since timestamped receipts may be repeated.
A read confirmation does not automatically provide a delivery occurrence time.

No additional permission or configuration is needed. This does not create
messages, resend calls or backfill unknown historical times. It requires the
updated worker; local source/documentation do not prove deployment or delivery
to the real receiver.

## Status replies with media context

For Zapo sessions, incoming replies to the session's own image/video status
attempt media recovery before webhook delivery. The worker reuses stored media
or downloads through the active Zapo client and persists it in configured
storage. No WhatsApp message is sent and the status is not modified.
Ownership accepts a phone JID or LID. A LID is checked only against the native
contact record stored in the same Zapo session: its associated phone must match
the session phone. Unknown/foreign LIDs are rejected; lookup failures do not
block the reply. No WhatsApp network lookup is performed for this check.

The original reply retains its text, identity and ID. Its `context.status`
contains `id`, `type`, `available`, `caption` and, when recovered, `media.url`,
`media.mime_type` and `media.file_name`. For Chatwoot/ViperChat destinations
recognized by the existing adapter, two sequential POSTs carry one message each:

1. Status image/video labeled “Status publicado por você”, with a stable
   `status-media-<hash>` ID scoped to session, status and contact/conversation.
2. The original reply, with `context.id` and `context.message_id` referencing
   that synthetic parent. The parent does not quote or repeat the reply.

The existing receiver can render this using its quote/reply support; no
ViperChat change is required. Other webhooks receive only the enriched reply.
Existing credentials, filters and webhook/media authentication are unchanged.

Retries and further replies to the same status in the same chat reuse the
parent ID; receivers must deduplicate by ID. HTTP 2xx confirms acceptance, not
the processing order of the receiver's internal jobs. HTTP failures use normal
delivery retries without generating fresh IDs.

Missing/expired media or recovery failures do not block the reply: context has
`available=false` and no media bubble is emitted. View-once/protected ephemeral
content and third-party statuses are not recovered. Recovery depends on an
active client and quote/store data still being available. No historical chat
replay occurs automatically. Both worker and delivery adapter need updating;
local changes do not deploy this behavior to production.

## Canceling queued deliveries

Removing or disabling a session message webhook prevents pending deliveries
when updated consumers process them. Before fan-out and dispatch to HTTP/CB,
the worker reads persisted Redis configuration directly and checks the ID,
effective URL and enabled state. Removed, disabled or replaced bindings finish
with ACK, without HTTP, retries or dead-letter publication. Changing a URL
does not redirect old events to its replacement.

Valid bindings use current credentials, timeouts and filters. Newly added
destinations do not receive older queued fan-outs. An explicit `webhooks: []`
does not revive the environment default; legacy sessions without the property
still inherit environment configuration.

This applies to live and history queues, including retries. Transcription also
checks `sendTranscribeAudio` before downloading/processing audio and again after
processing, before publishing the result. Redis read failures remain retryable
errors, not evidence of removal. Drop logs include the session, ID and a
classified reason, never the URL, token or message contents.

Limits: already started HTTP or AI requests cannot be canceled. Existing dead
letters/quarantined items are not deleted. Separate session-lifecycle and VoIP
webhooks are unchanged. Removing then recreating the same ID and URL before
the next read is not distinguishable. No route or permission is added; source
publication alone does not deploy this behavior to production.

## Forwarded messages

When the current message received through Zapo carries
`contextInfo.isForwarded=true`, ViperConnect emits `context.forwarded=true` in
`entry[].changes[].value.messages[]`. Partial message example:

```json
{
  "type": "text",
  "text": { "body": "Received message" },
  "context": { "forwarded": true }
}
```

This is an additive, automatic change with no extra configuration or permission
beyond the existing webhook. The shared converter handles text, media, groups
and normalized wrappers. History/replay messages passing through that converter
retain the marker when present in stored content. No network lookup fills
missing metadata and previously delivered webhooks are not updated retroactively.

- Only boolean `true` is emitted. An absent marker is not proof of original authorship.
- `context` may contain only `forwarded`, without a reply `id` or `message_id`.
- Reply references retain `context.id`, `message_id` and optional
  `provider_message_id`. Forwarding flags on quoted content do not mark the reply.
- Delivery statuses do not gain this context. This does not mark ordinary sends
  as forwarded or prepend a label to the text.
- Neither `forwardingScore` nor `frequently_forwarded` is emitted by this contract.
  Do not infer counts, original authors, conversation chains or a “frequently forwarded” badge.

The Portuguese receiver handoff is maintained in the repository at
`docs/WEBHOOK_FORWARDED_CONTRACT.md`.

Connection events use a separate [session lifecycle contract](./session-webhooks).

## Original transport message ID

In the Zapo runtime, `provider_message_id` is **optional, additive correlation
metadata**. Existing message, echo, status, reference and media IDs and API
responses stay unchanged. Never replace the UnoAPI ID with this field when
sending, quoting, editing or deleting messages.

**Typebot:** webhooks marked as Typebot do not receive this field, including
context, reaction and status objects. It is removed only from that destination's
copy; ViperChat and other webhooks retain the metadata. Existing Typebot event
filters remain unchanged.

| Object | Meaning of `provider_message_id` |
| --- | --- |
| `value.messages[]` / `value.message_echoes[]` | Original message/event ID |
| `value.statuses[]` | Original ID of the message whose status changed |
| `message.context` | Original ID of the quoted or edited message |
| `message.reaction` | Original ID of the reaction target |

Deletion uses the existing `statuses[].status: "deleted"` contract: both `id`
and the new field refer to the **deleted message**, not the deletion event.
For edits, the message ID identifies the event; context identifies the target.

```json
{
  "id": "UNOAPI_EVENT_UUID",
  "provider_message_id": "PROTOCOL_EVENT_ID",
  "type": "text",
  "message_type": "message_edit",
  "text": { "body": "Corrected text" },
  "context": {
    "id": "ORIGINAL_UNOAPI_UUID",
    "message_id": "ORIGINAL_UNOAPI_UUID",
    "provider_message_id": "ORIGINAL_PROTOCOL_ID"
  }
}
```

Treat the value as an opaque string. Do not truncate, change case or add a `wamid`
prefix. Cross-transport correlation still requires production validation.
The ID is captured before UUID conversion and travels through normal webhook
delivery and retries. Queues, filters and sending rules are unchanged.
It is omitted without a proven original ID, including synthetic call notices,
failures before confirmation and old events. Previously delivered events are not
replayed; consumers must accept payloads without the field.
API sends are confirmed asynchronously by the worker: the additional ID arrives
in the corresponding echo/status, not the API enqueue response.

## View-once media

Incoming image, video and audio messages include `message_type: "view_once"`
inside `value.messages[]` when identified as view-once. The existing `type`,
UnoAPI ID and media object are preserved. This ViperConnect extension is not
an edit or a later event: it adds neither edit context nor `edit_timestamp`.
Existing reply context remains unchanged.

Detection uses the original media's `viewOnce: true` or `viewOnceMessage`,
`viewOnceMessageV2`, and `viewOnceMessageV2Extension` wrappers before unwrapping.
There is no extra Redis lookup, media download or duplicate notification.
Ordinary messages, quoted view-once content and disappearing messages alone
are not marked. Unavailable media keeps the existing fallback; this does not
recover content or automatically replay previously delivered webhooks.

```json
{
  "id": "ORIGINAL_UNOAPI_ID",
  "from": "5566996269251",
  "timestamp": "1790672409",
  "type": "image",
  "message_type": "view_once",
  "image": {
    "id": "5566936183915/ORIGINAL_UNOAPI_ID",
    "mime_type": "image/jpeg",
    "url": "https://example.test/media.jpg"
  }
}
```

Consumers should persist the flag, show a view-once notice and deduplicate by
the normal message ID. Do not process it as an edit or wait for another event.
Avoid automatic previews until a viewing policy is defined. This metadata does
not enforce single access: existing storage and media URLs remain unchanged.

## Status update errors are not send failures

`statuses[].status=failed` reports a message send failure, not a failure to apply
an application-requested status/receipt. Update errors remain observable through
the existing queue retries/failure logs, without emitting `failed` for the
original message, even on the last attempt. HTTP acceptance of an asynchronous
request does not confirm that the status was applied.

Private notes and call bubbles/artifacts are receiver-internal events. Never
submit IDs such as `voip-call:382` as WhatsApp message status updates. Storage ID
validation remains enabled. Fixing the ViperChat status emitter requires a
separate backend update; updating ViperConnect alone does not clear errors
already stored in existing bubbles.

## Blacklist and history isolation

`POST /{phone}/blacklist/{webhook_id}` accepts phone numbers, `@s.whatsapp.net`,
`@lid` and `@g.us`. TTL is in **seconds**: positive expires, negative persists,
zero or omitted removes. Phone/LID aliases are matched only within the same session's
known contact mapping. Groups are independent from their participants. Legacy keys
remain effective as new events arrive; no re-registration is needed. HTTP success
acknowledges enqueueing when using AMQP, not immediate blacklist application.

History processing, delivery and transcription have dedicated queues with two
consumers per process/stage. Existing payloads and filters stay unchanged; live
messages may overtake history. CPU, network and Redis remain shared. AMQP publisher
confirms gate consumer ACKs, not WhatsApp delivery; duplicates remain possible.
VoIP audio/control do not go through this publication path.

Each session may have multiple independent destinations. Configure the URL,
authorization header, token, timeout and event switches in the Manager.

The common event envelope follows this structure:

```json
{
  "object": "whatsapp_business_account",
  "entry": [{
    "changes": [{
      "field": "messages",
      "value": {
        "messaging_product": "whatsapp",
        "messages": []
      }
    }]
  }]
}
```

Media persisted by ViperConnect keeps both `id` and `url` for compatibility.
Consumers should prefer the authenticated download flow by ID when available.
Profile pictures additionally provide a stable `picture_id` and cache
information.

Interactive replies preserve their original context. Button and list replies
are sent as replies to the originating message and must not prepend an agent
name. Delivery statuses are normalized and lower-rank or repeated updates are
discarded.

Use the outgoing blacklist TTL to suppress selected follow-up events for a
recipient without disabling the entire webhook.

## Identity lookups during synchronization

With SQLite session storage, bounded local identity reads used for delivery
(including PN/LID blacklist resolution) use one internal queue per worker,
`unoapi.session-storage.<owner>.identity`, with prefetch 1. Media preparation,
listing queries and every mutation stay on the original serial queue. The
identity consumer rejects non-allowlisted operations and retains owner,
generation, read-deadline and migration/restore checks. Lookup failure never
becomes permission to bypass the blacklist.

Equivalent phone lookups are deduplicated only within the current resolution.
There is no cross-event cache of missing mappings or block decisions. Changes
from other replicas remain authoritative; LID digits are never treated as a phone.

Deploy storage workers first and verify the `.identity` consumer, then update
broker and HTTP producers. Keep the original consumers while old work drains.
On producer rollback, retain the new consumer until `.identity` has no ready or
unacknowledged deliveries. Never purge or move jobs. Public HTTP contracts, IDs
and retry budgets are unchanged. Isolation does not fix S3 signature failures
or prove that media was displayed on a device.

Local metadata reads `data.loadMediaPayload` and `data.getImageUrl` also use
the fast queue, including the HTTP service. This does not include preparing,
downloading or uploading media, or group lookups that may access the network or
write a cache; those operations remain on the original queue.

For ViperChat/Chatwoot delivery, image/audio/video/document/sticker messages must
include their media object and a non-empty `id`. Incomplete events fail before
the POST with `webhook_media_payload_incomplete`; they are not converted into
text or acknowledged as delivered. The queue retains its normal retry budget,
without extra replay. View-once placeholders and optional sticker-audio failures
do not require a download or a second message. This validates the contract,
not the file's availability in object storage.

Optional contact-cache enrichment no longer holds the HTTP delivery slot. It
runs serially in a process-local queue capped at 16 tasks, retaining only the
identifiers and names needed by that derived cache, not full media payloads.
On saturation or process restart this optional update may be skipped. Messages,
receipts, blacklist decisions and canonical writes never use that queue. The
blacklist remains mandatory and HTTP failures still propagate normally. Cache
failure never requests message replay or retries.
