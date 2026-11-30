# Zapo telephony

The unified image includes the VoIP service and the authenticated bridge used
by the Zapo session worker. The bridge remains internal; SIP, WebRTC and media
are exposed by the dedicated telephony process.

## Extension modes

- **Extension**: one traditional endpoint registration with the normal
  per-extension behavior.
- **Trunk**: multiple simultaneous calls are allowed up to the configured
  account and service limits.

The Manager exposes the mode next to the generated extension credentials so an
administrator does not need per-customer code exceptions.

## Calls and transfers between extensions

The internal coordinator included in VoIP 0.1.73/ViperConnect 4.0.45 connects enabled manual extensions
in the same enabled company: **SIP/UDP ↔ WebRTC/Web/native**, as well as
SIP ↔ SIP and WebRTC ↔ WebRTC. No WhatsApp line is required. Automatic Zapo
extensions keep their external routing. Authentication, registration and media
connectivity are still required. SIP/UDP uses mono 8 kHz PCMU/PCMA; WebRTC
keeps ICE/DTLS-SRTP and Opus. The bridge connects mono 48 kHz PCM rather than
forwarding a client's private SDP to its peer. The first valid answer wins
across both gateways; only that pair carries audio.

Blind transfer uses the client's REFER or the administrative endpoint
`POST /admin/voip/console/calls/{callId}/transfer`:

```json
{"targetExtensionId":"1020","requestedByExtensionId":"1001"}
```

Optional `requestedByExtensionId` selects the participant being replaced.
When omitted for an internal call, the answering side (or its replacement)
is transferred. Use the original SIP Call-ID, not the `internal:{callId}`
history record ID. HTTP 200 means initiation, not confirmed answering.
The original pair remains until the target accepts. Failure/rejection/timeout
preserves it; REFER sends final NOTIFY before BYE. This is not attended
transfer, conferencing or internal hold music. Default ringing lasts 30
seconds; native wake uses the existing company setting, clamped to 5–60
seconds, without extending the deadline on REGISTER. Wake/recovery still
require the existing compatible integrations and clients, not registration alone.

Internal recording follows the global **Telephony → Calls and recordings**
settings (`GET/PUT /admin/voip/console/recording/settings`). Disabled means no
file; enabled means one recording of the selected pair across transfers,
with participant history. Format, disk/S3, retention and playback stay the
same. A call without a WhatsApp line does not automatically use line-specific
Chatwoot/AI forwarding. The tap uses 16 kHz PCM, silence for an absent side
and two bounded 500 ms buffers (~64 KB total), excluding codecs, writer and
total call RAM. Recording failure must not tear down voice.

To receive internal recordings in ViperChat, enable the **company-scoped**
webhook integration with artifact delivery set to `webhook`. Recording completion
emits `call.artifacts.updated` with `direction=internal`; ViperChat fetches the
audio through the authenticated record endpoint and keeps it in telephony/history.
It does not create WhatsApp conversations or bubbles for extension numbers.
Legacy line-scoped notes do not replace this configuration for a line-free call.
An updated ViperChat consumer and company authorization are also required.

After the recording is finalized and received, administrators can listen and
download in the central's **Telephony → Calls and recordings** panel and in
ViperChat's **telephony report**, by opening the call artifacts. ViperChat's
report requires an account administrator and fetches the file through an
authenticated endpoint, without exposing a public storage URL. The central
file follows its configured retention; ViperChat stores its received copy in
its own storage. Webhook support does not prove delivery: after updating,
validate a completed internal call, audio in both panels and administrator download.

Bootstrap exposes `router.internalCalls` so restore/restart also blocks internal
calls, including temporary missing registrations. Synthetic and WAV tests
passed; the optional real RTP/Opus probe checked audio but failed during native
addon teardown, also reproduced by the older test. That probe is not fully
approved. Physical SIP/Web/native and NAT/TURN acceptance remains required.
Local code/tests do not mean production deployment/publication; no application
was changed in this delivery.

## SIP/WebRTC compatibility and reconnection

Reconnection handling does not replace SIP/WebRTC with a closed protocol.
ViperChat uses SIP.js in the browser and the native SIP engine in applications
with native capability and enrollment enabled. Registration, incoming/outgoing
calls and audio continue to use protocols negotiated with the PBX.

These clients require SIP over **WSS**, a trusted TLS certificate,
authentication, **ICE/DTLS-SRTP** media and compatible codecs. Configure
STUN/TURN and media ports for the deployment topology. SIP/UDP alone does not
provide this WebRTC path. Asterisk can provide that baseline, but protocol
compatibility is not acceptance of every version or configuration: see the
[official Asterisk WebRTC setup](https://docs.asterisk.org/Configuration/WebRTC/Configuring-Asterisk-for-WebRTC-Clients/).

| Feature | Compatible SIP/WebRTC PBX | Our VoIP + compatible native applications |
| --- | --- | --- |
| Basic registration, calls and audio | Require compatible configuration, authentication, codecs and connectivity | Preserve the base protocols; do not require the recovery contract |
| Recover the same call when switching Wi-Fi/cellular | Not guaranteed; depends on both client and PBX | Retention and authenticated resumption for up to 60 seconds |
| Notify that the peer is reconnecting | Not an automatic consequence of SIP, ICE or REGISTER | Specific INFO for an indicator/cue at the compatible native endpoint |
| Receive with the app suspended or screen locked | Extension registration alone does not enable push | Also requires device enrollment, offers and ViperChat APNs/FCM integration |

### What requires our integration

Resumption uses `X-ViperChat-Recovery`, a private proof per engine instance,
in addition to extension authentication. The service retains the same dialog
for an absolute window of up to 60 seconds; retries do not extend that window.
Explicit BYE and revocation remain immediately terminal. Recovery requires
renegotiation and fresh secure RTP in both directions, not REGISTER alone.

For paired native dialogs, the healthy endpoint receives SIP INFO with
`Content-Type: application/vnd.viperchat.recovery+json` and body
`{"version":1,"reconnecting":true}` or `{"version":1,"reconnecting":false}`.
The updated app generates the
cue locally, without sending it through the microphone/RTP or restarting the
healthy endpoint's ICE. This is not an HTTP webhook or a new configuration option.

A standard Asterisk PBX does not automatically implement this contract.
Adapting it is technically possible, but was neither implemented nor accepted
in this delivery. Without compatible integration, switching networks may end
the call and leave the peer without a cue. Clients without opt-in on our
service retain their previous behavior; they do not get 60-second retention
by default.

**The advanced recovery comparison applies to the Android/iOS native engine.**
Web/PWA keeps SIP.js: displaying “Reconnecting” or restoring registration does
not prove equivalent active-call handling or a native cue in the browser.
Updating only the PBX does not update applications; updating only the app does
not add the contract to a different PBX.

Accept an external PBX only after testing incoming/outgoing calls with two-way
audio, hangup, NAT/TURN, Wi-Fi/cellular and foreground/background answering.
History, webhooks, recordings and push need their own integrations; successful
SIP registration does not enable them. Also see
[network configuration and validation limits](/en/guide/voip-ipv6).

## SIP proxy/SBC with a private RTP relay

By default, a public peer that advertises a private `c=IN IP4` address is
handled as NAT and the signaling source address remains authoritative. Some
SBCs and SIP proxies signal through a public IP while relaying media through a
private address that is routable from the VoIP host.

Allow only their public signaling IPs:

```ini
SIP_RTP_TRUSTED_PRIVATE_SDP_PEERS=203.0.113.20,203.0.113.21
```

This is a peer allowlist, not the ViperConnect public address. It applies to
offers, answers and re-INVITEs. Leave it empty for direct extensions; do not use
wildcards, hostnames or broad networks. It does not create routes or firewall
rules, so forward the complete configured RTP range when NAT is present.

## Recording

Recording is controlled by the recording settings. When disabled, no new call
recording is created. Retention removes expired local or stored recordings
according to `retentionDays`; zero disables automatic removal.

The video worker is unrelated to call audio. It remains a separate process so
large WhatsApp video conversions do not delay normal message queues.

## Routing and concurrency

Configure companies, accounts, line groups, extension groups and extensions in
the Manager. `maxConcurrentCalls` accepts values from 2 to 32. The effective
capacity is still limited by the upstream line and available media resources.

### Manual outbound line selection

Each Zapo line can have an optional `outboundAccessPrefix`. The accepted format
is an asterisk, one to six digits, and another asterisk, for example `*81*`.
Prefixes must be unique within the same company.

Dial normally to keep the advanced routing order, or prepend the configured
prefix from WebRTC, MicroSIP, or another SIP endpoint:

```text
5566996269251       -> automatic selection
*81*5566996269251   -> request the line configured with *81*
```

SIP/UDP and WebRTC gateways preserve the prefix (including `%2A`) until router
validation. Prefixed dial targets are not handled as internal extension calls.
The service strips the prefix before sending the WhatsApp destination. The
prefix does not grant additional permission: the selected line must already be
available through the extension's advanced outbound routing and belong to the
same company. Unknown or unauthorized prefixes are rejected. An explicitly
selected offline or full line fails without silently falling back to another
line. Internal extension calls remain internal when no line prefix is used.

### Outbound country and area codes

Lines have editable `defaultDdi` (country code) and `defaultDdd` (area code).
A complete Brazilian line number such as `5566996269251` suggests `55` and `66`.
Saving empty fields disables their defaults and does not restore the suggestion.
Foreign and incomplete line numbers are not inferred.

Each nonempty extension field overrides the corresponding selected-line field;
empty extension fields inherit. Completion follows line selection and keeps
advanced-routing permissions and capacity checks; internal extension calls are unchanged.
With `55`/`66`, `996269251` becomes `5566996269251`. Local 8/9-digit targets
require both defaults; 10/11-digit targets receive only the country code.
Targets with 12 or more digits and explicit international `+` targets are preserved.
Length rules are Brazilian; other plans should use a complete `+` number.
Carrier prefixes are not removed. Country codes accept 1–3 digits, area codes
2–4 digits, without leading zero; existing line/extension edit permissions apply.

## Post-call AI providers

Under **Companies → Post-call AI**, choose transcription and summary providers
independently: Groq, OpenAI, OpenRouter or custom OpenAI-compatible. Known
providers fill their endpoint; custom URLs stay editable. Existing configurations
without an explicit provider continue using their saved URL.

OpenRouter model selectors load its current public catalog, filtering STT with
`output_modalities=transcription` and summaries by text input/output. Catalog
requests send no key or audio and do not verify account credit/model access.
On failure, the UI reports the error and preserves a saved model without silent
replacement. Other providers retain an editable model ID. Administrator access
is required for configuration and `GET /admin/voip/console/ai/models`.

The **Atualizar catálogo de modelos OpenRouter** button refreshes both lists
without clearing the selected model or a newly entered key. Saved retired
models remain visible and are never silently replaced. As in ViperChat Super
Admin, changed selections are validated server-side: STT requires audio input
and transcription output; summaries require text input/output. An incompatible
selection returns `422 invalid_openrouter_model`; catalog failure while changing
a model returns `502 ai_model_catalog_unavailable`. Both preserve the previous
configuration. Unchanged saved models do not require a catalog fetch when
editing unrelated company settings.
External catalog requests do not hold the voice configuration queue. Concurrent
AI edits return `409 ai_configuration_changed`, requiring the company editor
to be reopened rather than overwriting newer configuration.

Changing endpoint/provider clears an old secret unless a new key is supplied;
blank fields preserve secrets only for the same endpoint. A transcription key
can serve summaries only when both endpoints match. Secrets remain redacted.
OpenRouter receives MP3/WAV as base64 JSON on `/audio/transcriptions`, then text
on `/chat/completions`. Local preparation caps each upload at 20 MiB. Larger
recordings or other formats are split into lossless PCM parts of up to 600 seconds,
then each part is independently encoded as mono 16 kHz/32 kbit/s MP3. This avoids
losing audio at boundaries and leaves the original unchanged. Limits are 1 GiB
per source, 128 parts and 180 seconds for the complete preparation. The worker
requires FFmpeg and temporary disk space: PCM expansion can reach approximately
2.46 GB, plus source and MP3 files, without keeping it all in RAM. Temporary files
are removed after use/errors. Long calls may still exceed upstream time/size
limits; preparation errors are explicit, with no partial success.
Errors use the existing retry queue, without switching providers. Review costs
and data policies: recordings/transcripts are sent to the selected provider.
This does not implement a realtime voice agent or IVR; those remain future work.

Sources: [OpenRouter STT](https://openrouter.ai/docs/guides/overview/multimodal/stt)
and [model catalog](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties).

## Transfer hold audio

Unified release: ViperConnect `4.0.37` includes VoIP `0.1.67`, pinned to
revision `9615a6f78582fb84a9f10647f98744cc41e1befe` in the image workflow.

**Fix integrated in 4.0.37 / VoIP 0.1.67:** when NAT path changes deliver REFER from
a different IP, matching dialog tags alone are insufficient. The server requests
Digest authentication (`401` / `WWW-Authenticate`) for the originating extension.
The client must resend authenticated REFER with the correct Request-URI/realm,
a valid nonce and a non-replayed nonce count before the dialog peer changes.
Disabled sources, another extension's password and invalid tags remain blocked.
Port-only changes on the same IP retain the existing behavior. Subnets and
client-declared Via/Contact do not grant trust. Clients without REFER Digest
support cannot transfer through this path. The fix is incorporated into the
source code. On 2026-10-13 the user validated the real 1001 → 1010 transfer on
the VPS with the temporary hotfix, in the reported IPv6-registered destination
scenario. Tag publication triggers the build, not VPS deployment. Remove the temporary host-path
override when upgrading so it does not shadow the new image's code.

The MP3/WAV uploaded to an extension group plays to the WhatsApp participant
while the transfer destination rings. The enabled source group with audio has
priority, then an enabled destination group in the same company. Configuration
order resolves multiple eligible groups. Source microphone capture is suspended
only during playback; other calls remain unaffected. Playback loops until answer,
all targets reject, the 30-second transfer timeout expires, or the call ends.
SIP CANCEL preserves the original INVITE Request-URI, including port and
parameters, so pending ringing can be cancelled when WhatsApp hangs up.

Uploads use the existing VoIP authorization and company scope. The worker needs
ffmpeg and access to the persisted file. Decode failures log a warning without
silencing the original call; at most 300 seconds of the file are decoded.
This does not add an IVR, realtime voice agent or attended transfer.
After upgrading, validate audible hold playback and hangup cancellation on
the actual phones; automated checks do not replace an end-to-end call test.

## Health validation

Confirm the HTTP health endpoint, the worker bridge, SIP registration, RTP in
both directions, WebSocket upgrade and storage access. Use the
[dual-stack guide](/en/guide/voip-ipv6) when IPv6 is enabled.

The WhatsApp media relay also supports parallel IPv4 and IPv6 endpoints with
explicit `udp4` and `udp6` sockets. Relay family is independent from the SIP/RTP
extension family, so an IPv6 relay can feed an IPv4 extension without NAT64.
Zapo owns the session, public Meow Caller contracts are used as wire references,
and ViperConnect adds the PCM bridge, codec policy, dual-stack handling,
recovery and safe telemetry.

### Peer device identity and media authentication

The worker derives receive SRTP keys for the remote device confirmed by call
signaling. A linked device answering as, for example, `:42@lid` takes priority
over a generic or stale relay participant belonging to the same account. The
specific device from an incoming offer is preserved too. This prevents
`SRTP auth tag verification failed` when the primary handset works but a linked
device does not.

Selection requires the same base identity and domain. It neither guesses device
IDs nor infers PN/LID aliases, and preserves local sending identity, existing
participant aliases, SRTP authentication and replay protection. No new ENV,
credential recovery or app update is required. `voip_diag srtp_key_identity`
logs public identities and indicators, never cryptographic keys.

For silence despite valid SRTP, `voip_diag peer_audio_signaling` records only
the codec/rate advertised at answer time. `voip_diag audio_pipeline` and the final
`mediaDiagnostics` report TX/RX counts, sample counts, amplitude peaks, total
packet size and a bounded codec-header TOC histogram. Periodic logging occurs
on the first and each hundredth frame per direction. No PCM, voice payload,
recording or key is retained; authenticated packets do not prove audible speech.

In the 2026-11-16 control, native WhatsApp Windows failed while the comparison
contact's browser and phone worked. A decoder in the wrong mode can accept
packets and produce silence without errors; TOC, silence and application names
are not safe Opus/MLow detectors. Version 4.0.44 retains the current codec
selection and does not claim this Windows case is fixed. Further diagnostics
and a canary remain pending; executable analysis may help but cannot replace
real-call validation.

The fix belongs to the plugin in the **Zapo worker**, not to the SIP/WebRTC
telephony process. A test hostpath must contain only its CJS/ESM files, be
read-only and include mount rollback instructions. Loading it requires recreating
the worker with no active calls or storage backup/migration, while preserving
volumes, image and unrelated configuration. A Portainer stack update may remove
an overlay not incorporated into the stack definition.

Validate incoming/outgoing calls with two-way audio, primary and linked devices,
and multiple contacts. Synthetic cryptographic checks and Online status do not
prove real audible media.

## ViperChat call events

In Manager, an administrator opens **Telephony → Companies → Edit** and configures
**ViperChat call events** (current UI labels may be Portuguese). The company owns
the destination/token; only its linked extensions contribute events. Internal
extension calls do not need an arbitrary WhatsApp line. Tokens are write-only;
blank preserves the token and explicit removal requires disabling delivery.

Choose `artifactsDelivery: legacy` for existing recording/AI-note compatibility,
or `webhook` for the ViperChat private artifact processor. Webhook mode disables
effective legacy recording and AI-note sending, including queued jobs, without
deleting the old configuration. Never silently fall back to both delivery paths.

The [complete webhook contract](/en/guide/voip-webhooks) documents every company
option, field, event/state, recording/transcript/summary example, authentication,
RabbitMQ setting, retry/HTTP rule, deduplication and recovery/native limitation.
Webhook delivery neither registers a SIP endpoint nor changes the media path.

### Administrative diagnostics and replay

In **Companies → Edit → ViperChat delivery diagnostics**, administrators inspect
counts, state, attempts, next retry and technical errors. The UI does not expose
payloads, phone numbers, audio or credentials. It requests up to 50 recent
deliveries; **Refresh** fetches the current state again.

Replay is only offered for pending/dead events matching the original enabled
destination. An explicit confirmation explains the scope before submission.
The server checks company, event, state and destination again, preserving the
original payload, IDs and attempt count. Delivered events cannot be replayed and
the request cannot redirect data to another company. A UUID `requestId` makes
repeated submissions idempotent. Conflicts return 409 and require investigation,
never automatic scope expansion.
