# Messages

## ERP automation metadata

Authenticated `POST /v15.0/{phone}/messages` accepts optional top-level
`automation`, using the existing token and session scope, including registered
alternative phone identifiers. No panel setting, extra permission, ENV or container is added.

```json
{
  "messaging_product": "whatsapp",
  "to": "14155550102",
  "type": "text",
  "text": { "body": "Synthetic reminder" },
  "automation": {
    "source": "vipererp",
    "type": "payment_reminder",
    "reference_id": "synthetic-123456"
  }
}
```

When provided, all three fields are required. `source` and `type` are 1–64
ASCII letters/digits/`_`/`.`/`:`/`-`, starting with a letter/digit.
`reference_id` is an opaque 1–128 character string; leading zeros are preserved.
Controls and surrounding whitespace are rejected. Null, arrays, numbers,
missing/extra fields return HTTP 400 `automation_invalid` before upload or
enqueueing. Receipt updates (`status`) reject the block with
`automation_requires_message`.

The same contract supports text, audio, image, video, document/PDF and
interactive messages, including static Pix and Pix orders. Existing message
content rules remain unchanged. Video staging/transcoding queues retain the
block without forwarding it to WhatsApp. Omission keeps existing payload behavior.

Metadata travels in the durable queue envelope and is persisted **before** the
provider call in the session's existing Redis or SQLite store. It is bound to
the public UnoAPI ID and, after acceptance, the actual provider ID. Bindings
are immutable: conflicting replacements fail with `automation_conflict` without
overwriting data. Retention follows `DATA_TTL` (30-day fallback when invalid or
non-positive); retries do not extend existing records. SQLite includes it in
session backups and migration scope. There is no global scan, unbounded cache
or new infrastructure.

Recovery using the original public ID restores stored metadata when omitted;
a different block cannot replace it. Pre-send persistence failure prevents an
unlabelled automatic send. Post-acceptance failure resumes completion using
existing evidence, without an automatic second send. Echo delivery remains
*at-least-once*: consumers deduplicate by message IDs, never by `reference_id`.
Persisted correlation is unavailable after retention expires; queued envelopes
still carrying the block preserve it.

UnoAPI strips `automation` before the provider call and emits it only inside
`message_echoes[]` for ViperChat webhooks, not in `messages[]`, receipts or generic/
Typebot webhooks. Interpretation belongs to ViperChat. `source` is a label
declared by the authenticated caller, not verified ERP identity or financial
authorization. See [echo and partner inboxes](./webhooks#automation-metadata-in-echoes).

## Typing in the messages panel

History, status and avatar updates preserve editing fields, the new conversation
recipient, focus and text selection. On mobile, returning to the list and
reopening a conversation restores that conversation's text draft. Drafts live
only in this tab's memory: leaving the messages area, changing sessions or losing
permission clears them. There is no persistent browser storage or automatic
send. Sending moves the text from the editor into a pending send; failures still
require explicit retry.

Outer page renders wait for text composition (IME) to finish; this does not block
session exit or access revocation. Attachments and quoted replies are not part
of drafts restored when returning to the list. No new permissions, environment
variables or API changes. Mobile validation uses a Chromium viewport; physical
Android/iOS keyboard checks are still required.

## Send acceptance does not depend on the auxiliary copy

The Zapo worker queues provider acceptance before media caching/echo work.
Link caching streams data with its own 60-second deadline. Later failures resume
completion without another send when persisted evidence proves acceptance.
`sent` does not mean delivered/read. See [confirmation and retry limits](./webhooks#send-confirmation-and-auxiliary-media-caching-zapo),
including consumer deduplication and pre-acceptance connection failures. Sending
shape and authentication are unchanged; historical messages are not repaired
automatically.

Received audio stickers use the optional [webhook `sticker.audio`](./webhooks#audio-stickers)
extension. Typed `sticker.link`/`base64` sends remain visual-only; they do not
automatically combine sticker and audio.
The scope agreed on 2026-11-29 is reception and webhook delivery only.
[Sending audio stickers](./webhooks#future-work-sending-audio-stickers) remains
future work and is not implemented yet.

## Redis message-copy experiment

A dev prototype, **not wired into application readers/writers**, compares the
current envelope against native Zapo content plus a compressed fallback. UnoID,
ZapoID, `unoapi-key`, authentication, permissions and TTLs are unchanged. No new
route, public flag, migration or production feature is enabled.

A read-only sample of 200 real records showed identical envelopes/IDs and no
edit/recovery-consumer differences with fake senders. The safeguarded format
saved only 1.06% of serialized bytes; pointers without a fallback are not approved
because native records can expire or mutate. Isolated dev Valkey tests verified
48 records after a normal restart and 48 fallbacks after deleting only synthetic
native records, without real sends. Details and limits are in repository file
`docs/auditorias/message-copy-dev-20261108.md`. These results do not guarantee
absence of regressions in every possible case.

## Editing media captions

The existing `type: message_edit`, `context.message_id` (original UnoAPI ID),
`text.body` payload edits text or captions of **images, videos and documents
sent by this session**. An empty body clears the caption. Do not supply media
again. The worker retrieves the original Zapo protobuf or session cache,
preserves encrypted media descriptors and changes only `caption`, using the
original `editKey`. No download, upload or independent send is performed.
Ownership (`fromMe`), destination and group participant are checked/preserved.
An explicit `to` that does not match the original chat is rejected.

Explicit errors include `message_edit_original_content_not_found` (404),
`message_edit_original_not_from_me`, `message_edit_target_mismatch` (400),
`message_edit_original_identity_mismatch` (409),
`message_edit_original_content_invalid`, `message_edit_original_media_incomplete`,
`message_edit_original_type_unsupported`, `message_edit_view_once_unsupported`
(422). Audio, stickers, view-once and incomplete media are not replaced with
text. Independent `recover_delivery` rejects `message_edit` to avoid sending
an edit as a new message.

The endpoint remains asynchronous: acceptance does not prove a visible edit.
Worker failures produce `statuses[].status=failed` on the edit-event ID with
`errors[].error_data.reason`, without a success echo. For ViperChat compatibility,
the edit echo still uses `type=text`, `message_type=message_edit`, `text.body`
and the original UnoAPI reference. This event format does not mean that the
media was replaced with text. WhatsApp's final acceptance and restrictions
still apply. Synthetic tests do not replace an authorized device-level check.

## Send supplied content as forwarded

Use `context.forwarded: true` on `POST /v15.0/{phone}/messages`:

```json
{
  "messaging_product": "whatsapp",
  "to": "15551234567",
  "type": "text",
  "text": { "body": "Content to forward" },
  "context": { "forwarded": true }
}
```

No source message ID is required. ViperConnect maps the field to the official
Zapo `client.message.send(recipient, content, { forward: true })` option.
It marks a **new send**, without retrieving/copying a source message.
Supply text or media using the existing fields. The send gets its own ID and
retains existing authentication, session scope, queue and media rules.

`context.id` and `context.message_id` still mean a **quoted reply**, not the
source of forwarding. Do not put the source message/conversation ID there when
forwarding to another contact. A supplied quote follows existing reply rules
independently of the forwarding marker.

Supported: `text`, `image`, `video`, `audio`, `document`, `sticker`, `contacts`,
`location`. False/absent leaves ordinary sends unmarked. Non-booleans return
`400 forwarded_must_be_boolean`. Supplying the field for unsupported types
(including Status, receipts, edits, reactions, polls, interactive messages,
templates and raw) returns `400 forwarded_unsupported_message_type`.
Explicit forwarding scores are not exposed in this contract.

Enabled outgoing webhooks retain `context.forwarded=true` in `messages[]`
and Chatwoot/ViperChat `message_echoes[]`, without changing the text.
Server ACK/echo does not prove delivery or rendering. Requires the updated
worker; does not change ViperChat's direct integrations with other providers.
Reference: [Zapo forwarding](https://zapo.to/en/guides/sending-messages#forwarding).

## Messages tab in session management

Group names in the sidebar/header come from the session's cached subject. Group bubbles and quotes display the contact name (`sender_name`), resolved by canonical LID/phone in the same session cache; `sender` preserves the original identity. Unknown names fall back to the identifier. Reads use bounded pipelines without scanning contacts, external queries or retention extension.

Contact/group avatars use the authenticated stored-picture endpoint, at most four concurrent lookups and an icon when unavailable. Checks display the strongest historical/captured status: sent (✓), delivered (✓✓), read/played (blue ✓✓). Missing confirmation is not proof of sending or reading. A group's provider-reported status does not establish that every participant read it.

Sending uses the regular messages POST and respects the session's webhook/echo policy. Known individual phone numbers are normalized (including Brazil's mobile ninth digit) and used as recipients while history remains keyed by LID. This lets ViperChat associate outgoing echoes. If no phone is known, LID is preserved and echo association depends on the receiving integration's identity support.

Replies show a short original-message preview, respecting revocation and view-once protection. Clicking the quote scrolls to and highlights the original. If not loaded, `around=<ID>` loads a bounded window within the same conversation, not a full history scan. Expired originals display an unavailable warning and are not fetched from WhatsApp.

Open **Manage → Messages**, next to Groups, to browse direct chats and groups from **Zapo/Redis or per-session SQLite**. SQLite reads run on the owning worker, not the web process. Search names/phones (minimum 3 characters), filter chat type and load more pages. Bubbles show direction, time, group participants and edit/revoke/view-once notices. Contacts, locations and interactive messages have compact summaries; unknown formats show a fallback. Initial avatars use icons without automatic profile-photo lookups.

The compact composer sends text, images, videos, audio files and documents, with cancelable attachments and replies through the original ID. It reuses the existing send route. **Accepted in queue is not delivered**; HTTP/worker failures are displayed and retry requires a user click. Worker video preparation remains active. No microphone recording or helpdesk workflow. Start direct chats using country/area-code phone or LID; select existing groups from the sidebar.

- Default retention: **30 days from the original message date**, for both Zapo/Redis and the `unoapi-message` compatibility copy. Rewrites, edits, receipts and history synchronization do not renew it. `DATA_TTL` (seconds) controls the copy and `ZAPO_REDIS_MESSAGES_TTL_MS` (milliseconds) controls the store. The copy uses 30 days for nonpositive `DATA_TTL`; Zapo store configuration must be positive. Missing/invalid dates use a fixed first-write window; future dates are capped at write time. Panel summaries/overlays follow original age; conversation index writes prune old references. Reads do not fetch remote history or mark chats read. Existing `readOnReceipt`/`readOnReply` policies remain independent.
- No bulk cleanup is performed: untouched old data physically retains its previous TTL, but message reads no longer return records whose original date has expired. Credentials, Signal, app-state and contacts are unaffected. See [Per-session storage](/en/guide/session-storage) for SQLite migration, expiration and limits.
- `unoapi-message-status` also has a fixed deadline: incoming statuses consider the located message date/expiry and existing UnoAPI/provider ID status deadlines without extending the earliest one. Scheduled sends, failures and IDs without identifiable message data use up to `DATA_TTL` from the first still-stored status; updates do not renew this window. A receipt arriving after all identifying data has expired may start a new fallback window because the original date is unavailable. Lookups are direct and bounded, with no Redis scan. Untouched old statuses retain their prior TTL; cache expiration does not suppress status webhooks.
- HTTP, media and live updates require administrator, session token or existing Manager assignment. Socket.IO authorization is separate from QR broadcasts, revalidated before events and removed when leaving the tab.
- First access builds auxiliary indexes in background under a per-session lock, batches up to 200. The sidebar can fill while indexing. Normal queries use sorted sets/pipelines, without per-view SCAN/KEYS. Search examines at most 200 summaries per page; an empty page can have a continuation.
- Defaults 30 conversations/50 messages, API maximum 100. Browser limits: 300 conversations/500 messages in the active chat; reload for another window. Invalid/expired cursors return 400/409 and require reload.
- Media loads **on click**, authenticated, from storage or official Zapo download/decrypt respecting proxy. Maximum 256 MiB/60s. Expired CDN media can fail. View-once/revoked media is never exposed. Blob URLs are released on exit; documents are not executed inline.
- Only persisted data is available. This is not a full Chatwoot app; no Vue. SQLite requires a configured volume on its owning worker; media requires shared S3. Redis, worker and volume failures are explicit, without creating an empty database or reading an old Redis copy.

```http
GET /v15.0/5511999999999/conversations?limit=30&kind=all
GET /v15.0/5511999999999/conversations/123456789%40lid/messages?limit=50
GET /v15.0/5511999999999/messages/PROVIDER_MESSAGE_ID/media
```

Lists return `{ data, has_more, next_cursor }`; conversations also return `indexing`. Cursors are opaque. History is newest-first with timestamp ties preserved. Use `reply_id` in `context.message_id` when sending. `ids` (up to 100 comma-separated provider IDs) retrieves affected messages within the chat; `status_ids` recovers pending UnoAPI send statuses after reconnect.

Socket.IO `/ws`: emit `messages:subscribe` with `{ phone, token }`, ACK `{ subscribed: true }` or `{ error }`. `messages:changed` contains only `{ phone, conversation_id, id? }` or compact `outgoing: { id, status, error? }`, never bodies/media. On reconnect reload the first page and active chat. Emit `messages:unsubscribe` on exit. Do not use public QR broadcasts for messages.

Local/lab implementation; documentation updates are not publication or deployment.

## WhatsApp WebView (Zapo)

Use the authenticated `POST /v15.0/{phone}/messages` route with existing session send permissions. Optional fields live in `interactive.action.buttons[].url` and are forwarded in the `cta_url` button JSON. They also apply to carousel card buttons.

`webview_presentation` only accepts `full`; `webview_interaction` accepts booleans, including `false`. Optional `merchant_url` defaults to `link`. Omitting WebView fields preserves previous behavior. Invalid values produce a worker send failure via webhook, not an opening confirmation.

Validated in the lab on **2026-10-03**: an interactive message with `webview_presentation: "full"` and `webview_interaction: true` pointing to `https://vipertec.com.br`. The user confirmed in-app opening on **iPhone in a direct chat** (with `delivered` recorded by the worker) and **Android in tests sent to two groups**. App and operating system versions were not recorded; this does not validate every client, carousel or form interaction.

An ACK or `delivered` alone does not confirm WebView rendering. This extension forwards client hints which may be ignored or open an external browser; validate the devices used by your application. No embedded HTML or form callback is provided; the page handles its own submissions. No extra environment variables. Avoid permanent tokens in URLs.

```json
{
  "messaging_product": "whatsapp",
  "to": "5511999999999",
  "type": "interactive",
  "interactive": {
    "type": "button",
    "body": { "text": "Abra o formulário pelo botão." },
    "action": {
      "buttons": [{
        "type": "cta_url",
        "url": {
          "title": "Abrir formulário",
          "link": "https://example.com/form",
          "webview_presentation": "full",
          "webview_interaction": true
        }
      }]
    }
  }
}
```


## Editor-prepared video: Zapo HD and SD

Set `video.quality` to `hd` (default) or `sd`, alongside `video.link` or
`video.base64`. This ViperConnect extension does not guarantee WhatsApp's HD badge.

| Recommended parameter | HD | SD |
| --- | --- | --- |
| Landscape / portrait bounds | 1280×720 / 720×1280 | 854×480 / 480×854 |
| Quality | CRF 23 | CRF 27 |
| Video maxrate / VBV buffer | 2500 / 5000 kbps | 1200 / 2400 kbps |
| Audio | AAC-LC 96 kbps, 48 kHz | AAC-LC 64 kbps, 48 kHz |

64 kbps is the SD encoding target, not its acceptance ceiling. Both profiles
accept prepared AAC-LC up to **96 kbps + 5% (100,800 bps)** with no 64 kbps floor.
48 kHz and mono/stereo are still required. If only audio needs correction,
`-c:v copy` preserves encoded video packets; logs show `mode=audio-transcode`.
The existing `VIDEO_TRANSCODED` warning reports processing on the same message.

Both use MP4/H.264 `yuv420p`, `veryfast`, square pixels, preserved aspect ratio,
no cropping/upscaling, original FPS capped at 30, mono preserved (maximum stereo),
and `+faststart`. Bake rotation into pixels. Silent files remain silent. Use
CRF with VBV, not constant bitrate or a 15 MiB target. See
[FFmpeg libx264](https://ffmpeg.org/ffmpeg-codecs.html#libx264_002c-libx264rgb).

All sources are inspected, including browser-prepared files. Compatible streams
in a non-fragmented MP4 with `moov` before `mdat` reuse the original stored object:
no FFmpeg, remux, recompression or second storage upload. Local download, ffprobe,
box inspection and the WhatsApp upload still occur. Compatible files lacking
faststart are remuxed; incompatible files are transcoded. Logs distinguish
`mode=passthrough`, `mode=remux` and `mode=transcode`. Checks cover even
dimensions, FPS, rotation, pixel aspect ratio, reported bitrate and audio format.
AAC average bitrate allows 5% encoder tolerance. Original CRF and instantaneous bitrate peaks cannot be proven from ffprobe;
missing metadata or incompatible parameters trigger conversion. HD reduces 1080p.

Converted video emits `VIDEO_TRANSCODED` in
`entry[].changes[].value.statuses[].warnings` on the original message ID after
sending. This is informational, not a request to resend; no second message is
created. The warning outbox supports status replay without resending the video.

Input defaults to 256 MiB (Base64 also has separate HTTP limits). Output defaults
to **256 MiB**, independently configured with
`UNOAPI_VIDEO_MAX_OUTPUT_BYTES` on the worker. This operational ceiling is not a
universal WhatsApp limit and still needs real-channel validation.
`UNOAPI_VIDEO_TARGET_BYTES` is no longer used. No Compact mode or silent HD-to-SD
downgrade: oversized output emits `failed`, error 131053, and
`VIDEO_OUTPUT_TOO_LARGE` on the original ID, suggesting SD, trimming or a document
when supported. Other preparation failures use `VIDEO_PREPARATION_FAILED`.
Provider rejections still follow the regular failed-status flow. ViperChat is
not modified by this implementation.

Send messages through the Cloud API-compatible endpoint:

```http
POST /v15.0/{session}/messages
Authorization: Bearer YOUR_TOKEN
Content-Type: application/json
```

## Choose a format

Every message uses the same endpoint. The `type` field selects the required
content block.

| I want to send | `type` | Source |
| --- | --- | --- |
| plain text or a reply | `text` | `text` object |
| image, video, audio, document or sticker | media type | matching media object |
| buttons, lists or carousel | `interactive` | `interactive` object |
| poll or vote | `poll` / `poll_vote` | poll object |
| order or payment flow | interactive type | order/payment object |

::: info Compatibility
`link` and `id` preserve the existing contract. `base64` is a ViperConnect
extension. Never send more than one source for the same media object.
:::

## Send view-once media (Zapo)

Set `image.view_once`, `video.view_once` or `audio.view_once` to the boolean
`true`. This ViperConnect extension maps to Zapo's official `viewOnce` send
option. Omitted/false keeps normal media. Strings/numbers and unsupported
types (text, document, sticker) return HTTP 400 before enqueueing. Do not use
the webhook field `message_type` as an outgoing request flag.

```json
{
  "messaging_product": "whatsapp",
  "to": "5511999999999",
  "type": "image",
  "image": { "link": "https://example.com/image.jpg", "view_once": true }
}
```

The flag survives video preparation and Base64 input. Audio `ptt` remains an
independent option. Normal media source rules and size limits apply. Enabled
outgoing echoes carry `message_type: "view_once"` in `messages` or
`message_echoes`, preserving the ID and media type. This does not make integration
storage URLs single-access. See [Zapo send options](https://zapo.to/en/guides/sending-messages#send-options-reference).

## Contact cards

Brazilian mobile numbers inside shared cards use the same canonical phone
resolver as message recipients: session cache first, then WhatsApp if needed.
When the confirmed identity uses an eight-digit local number, the vCard phone
and `wa_id` follow that form; the ninth digit is never removed by assumption.
Unavailable or unconfirmed lookups preserve the original card. Landlines and
foreign numbers remain unchanged. This applies to single and multiple cards,
without changing the envelope recipient `to`.

Use `type: "contacts"` and `contacts: [...]` in the public API, even for a single
card. The Zapo adapter sends one card as `contactMessage`, and two or more as
`contactsArrayMessage` in one message, preserving their order. Each card keeps
its display name and vCard data, including the phone's `wa_id`. Empty lists and
cards without a phone are rejected. No application payload change is required.
See the [Zapo raw-send contract](https://zapo.to/en/guides/raw-sends#contacts).

## Text and link previews

ViperConnect automatically renders a preview box for the first valid public URL
or domain. Existing `http://` and `https://` URLs are preserved; a bare domain
such as `example.com/page` is normalized to `https://example.com/page`. Email
addresses, IPs, `localhost`, filenames and malformed domains do not enable a
preview. The page and its Open Graph image must be publicly reachable. Do not
set `preview_url`.
Email addresses remain unchanged, including dotted local parts, subdomains and
suffixes such as `.com.br`: no part of an email receives `https://`.
When the same message also contains a separate website, its preview remains
available without additional configuration or permissions.
**Pix copy and paste:** messages containing the BR Code header `000201` followed
by the identifier `0014br.gov.bcb.pix` remain byte-for-byte unchanged and have
previews disabled, even when another website is present. Protection does not
depend on the bank, provider or payment domain and explicitly disables Zapo's
preview: it neither adds `https://` nor visits URLs inside the code. Truncated
codes and invalid CRC values are protected too; this does not validate a payment,
recipient or checksum, or repair the Pix code. Standalone Pix keys are not BR Code
payloads; email keys remain covered by the email protection described above.
Format reference: [BCB Pix Initiation Standards Manual](https://www.bcb.gov.br/content/estabilidadefinanceira/pix/Regulamento_Pix/II_ManualdePadroesparaIniciacaodoPix.pdf).
Domain suffixes are checked against a local copy of the
[official IANA list](https://data.iana.org/TLD/tlds-alpha-by-domain.txt)
(snapshot `2026110500`), without per-message DNS/HTTP validation.
`carlos.vv`, `cert.pfx` and reserved suffixes such as `.local`/`.test` remain
plain text without adding `https://`. `oi.com` remains recognized regardless
of domain ownership. This checks the suffix, not whether the site exists:
a username that also looks like a valid public domain remains ambiguous.
Previously blocked file extensions still do not trigger previews. New TLDs
require a code snapshot update; the list is never downloaded at runtime.
Links from `youtube.com`, including Shorts, and `youtu.be` automatically use
YouTube's official `oEmbed` response for title and thumbnail metadata without
downloading the complete page. If that lookup fails, the generic preview path
is still used.

```json
{
  "messaging_product": "whatsapp",
  "to": "15557654321",
  "type": "text",
  "text": {
    "body": "Learn more: github.com/ViperTecCorporation/ViperConnect"
  }
}
```

## Media by URL

The existing `link` contract remains unchanged:

```json
{
  "messaging_product": "whatsapp",
  "to": "15557654321",
  "type": "image",
  "image": {
    "link": "https://cdn.example.com/photo.jpg",
    "caption": "Optional caption"
  }
}
```

## Direct Base64 media

As a ViperConnect extension, `image`, `video`, `audio`, `document` and
`sticker` accept raw Base64 or a Data URI. Use exactly one source: `link`, `id`
or `base64`.

```json
{
  "messaging_product": "whatsapp",
  "to": "15557654321",
  "type": "image",
  "image": {
    "base64": "/9j/4AAQSkZJRgABAQ...",
    "mime_type": "image/jpeg",
    "filename": "photo.jpg",
    "caption": "Optional caption"
  }
}
```

```json
{
  "messaging_product": "whatsapp",
  "to": "15557654321",
  "type": "document",
  "document": {
    "base64": "data:application/pdf;base64,JVBERi0xLjQK...",
    "filename": "contract.pdf"
  }
}
```

ViperConnect validates and stores the bytes before publishing the job. Base64
content is not copied into RabbitMQ, logs or webhooks. Videos continue through
the dedicated preparation worker. The default decoded limit is 32 MiB
(`UNOAPI_MEDIA_BASE64_MAX_BYTES`) and the message-route JSON limit defaults to
`48mb` (`UNOAPI_MESSAGES_JSON_LIMIT`).

Legacy PDFs generated by Oracle Reports can open on mobile while appearing as
unavailable in WhatsApp Web. The worker detects only that producer signature
and normalizes the PDF with `qpdf` before uploading it to WhatsApp. This applies
to both `link` and `base64`; the original storage object is never changed.
Ordinary PDFs bypass conversion, while encrypted, digitally signed or form PDFs
are preserved without modification.

## Addressing

The destination may be a phone number, LID, group ID or cached username. When
available, send all known identity fields:

```json
{
  "to": "15557654321",
  "user_id": "12345678901234@lid",
  "username": "maria",
  "type": "text",
  "text": { "body": "Hello" }
}
```

The canonical LID takes precedence, followed by the local identity cache and a
network lookup. Polls, reactions, interactive buttons, lists, carousels,
payments, order details and order status updates are available in the
[interactive API reference](/en/api-reference).

## Payment orders with a PDF header

Detailed `order_details/review_and_pay` orders can use a PDF document instead
of an image in the header:

```json
{
  "type": "document",
  "document": {
    "link": "https://cdn.example.com/boleto-1033239253.pdf",
    "filename": "boleto-1033239253.pdf",
    "mime_type": "application/pdf"
  }
}
```

This is the `interactive.header` object, not a complete request. See the
[complete boleto + PIX + PDF payload](/guide/messages#pedido-com-boleto-pix-e-pdf-no-header).
Replace the example destination, URL, payment placeholders and charge reference
before sending. The worker must be able to download the PDF bytes directly;
signed URLs must remain valid until download. Local file paths are not URLs.

The `order` object is required when the header contains media. Do not add this
header to a simplified order without `order`. Delivery and display on a phone
were confirmed through Zapo on September 19, 2026 for this payment flow. This
does not establish document support for every interactive type or equivalent
support in other providers. Sending the PDF separately remains optional.

## Payments and payment confirmation

Use the official simplified `order_details/review_and_pay` flow for a standalone
dynamic PIX charge. Always provide and persist your own `reference_id` if the
payment will be updated later. It must be unique for the charge, contain no more
than 60 characters, and use only ASCII letters, numbers, `_`, `-` or `.`.

```json
{
  "messaging_product": "whatsapp",
  "to": "15557654321",
  "type": "interactive",
  "interactive": {
    "type": "order_details",
    "body": { "text": "Pay BRL 60.00 via PIX" },
    "action": {
      "name": "review_and_pay",
      "parameters": {
        "reference_id": "pix-charge-20260826-001",
        "type": "digital-goods",
        "payment_type": "br",
        "payment_settings": [
          {
            "type": "pix_dynamic_code",
            "pix_dynamic_code": {
              "code": "YOUR_FULL_PIX_COPY_AND_PASTE_CODE",
              "merchant_name": "Your Company",
              "key": "YOUR_KEY_OR_EVP",
              "key_type": "EVP"
            }
          }
        ],
        "currency": "BRL",
        "total_amount": { "value": 6000, "offset": 100 }
      }
    }
  }
}
```

WhatsApp does not verify settlement with the bank. After your bank, gateway or
PSP confirms the payment, send `order_status/review_order` with the same
`reference_id`. Wait until the original message reaches `sent` or `delivered`
before sending the update.

```json
{
  "messaging_product": "whatsapp",
  "to": "15557654321",
  "type": "interactive",
  "interactive": {
    "type": "order_status",
    "body": { "text": "Payment confirmed." },
    "action": {
      "name": "review_order",
      "parameters": {
        "reference_id": "pix-charge-20260826-001",
        "order": {
          "status": "processing",
          "description": "Payment confirmed. Order in progress."
        },
        "payment": {
          "status": "captured",
          "timestamp": 1785125734
        }
      }
    }
  }
}
```

`captured` marks the payment as confirmed. Send another update with
`order.status: completed` when fulfillment finishes. The `order` object may be
omitted when only the payment status changes, but `reference_id` and
`payment.status` remain required. Use the real Unix timestamp in seconds from
your PSP instead of copying the example value.
