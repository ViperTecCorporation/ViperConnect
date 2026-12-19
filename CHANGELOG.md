# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog and follows SemVer when applicable.

## [Unreleased]

## [4.0.53] - 2026-12-19

- Accept validated optional `automation` metadata on authenticated message sends. Preserve it through queued sends, retries, video preparation and delivery completion/recovery; bind immutable metadata to session-scoped Uno/provider IDs in Redis or SQLite, including session migration/backup scope. Strip it before the WhatsApp provider and include it only in ViperChat `message_echoes[]`, preserving partner correlation IDs. No new setting, credential, environment variable, service or deployment.
- Upgrade Zapo to 1.14.0 and official Redis/SQLite stores to 1.5.0. Preserve the new account-type field through storage and native migration; validate the additive SQLite schema migration and audited legacy backup pairs. Keep SDK Web version precedence, recovery and security defaults unchanged.
- Review and validate both CJS/ESM transport-generation and inbound-liveness patches against pristine 1.14.0. Keep custom VoIP plugin 1.0.0-viper.7 and integrated VoIP 0.1.76 (`f7b12960dc3dd4b745caf0fe81296aebdfa13679`) unchanged. New upstream coex enrollment, scheduled messages and newsletter media APIs are not exposed by this release.
- Validate synthetic ten-session SDK/adapter messaging, Redis/SQLite automation persistence, HTTP-to-echo correlation, backup compatibility and the complete regression suite. Publication does not deploy production or establish real-account interoperability.

## [4.0.52] - 2026-12-15

- Fix registration of existing Mobile Primary sessions whose legacy empty webhook list was serialized as an object. Preserve `webhooks: []` in configuration Lua writers across provisioning, migration, connection state, backup and removal without weakening ownership/CAS guards.
- Preserve recipient input, editor nodes, focus, full text selection and per-conversation drafts during live message updates and mobile back navigation. Clear private editor state on session changes and permission revocation.
- Add administrator-only permanent deletion of an offline, unlinked SQLite session through explicit phone/storage identity/generation confirmation, durable progress and ownership fences. Active sessions, Primary devices, backups and concurrent storage tasks remain protected; S3 backups/media are not removed.
- Explain contact and webhook errors with stable machine-readable codes instead of generic failures. Update PT/EN documentation, OpenAPI and Postman, including synthetic registration and real cjson regression evidence.
- Keep Zapo 1.13.0, stores 1.4.0 and immutable integrated VoIP 0.1.76 (`f7b12960dc3dd4b745caf0fe81296aebdfa13679`) unchanged. Carrier SIP/PSTN routing is a future plan, not an implemented capability. Publishing does not update production or operate customer sessions.

## [4.0.51] - 2026-12-13

- Integrate the reversible production hostpatch: retain initial transport retries without returning an offline client as ready, bound SQLite maintenance candidates with keyset progress, and share bounded RPC read admission across storage/group picture paths.
- Hydrate group caches in small yielding batches with lifecycle cancellation. Audit group metadata IQ 403 with real SDK pre/post-publication regression cases; preserve uncertain provider errors rather than infer a failed send from the error text alone.
- Align omitted/empty SQLite worker identity with the existing `server_1` routing default. Keep explicit worker mismatches, invalid names, ownership/generation and persistent-volume checks fail-closed; never infer or rename a stored owner during upgrade.
- Add bounded Redis health correlation fields for local event-loop/CPU delay without changing ping cadence, warning threshold, SDK/PQ settings or connection retries.
- Refuse stale/misattributed VoIP build contexts and require the integrated VoIP 0.1.76 revision, pinned stores and all corrected modules in the final image. Keep Zapo 1.13.0/stores 1.4.0 and VoIP source `f7b12960dc3dd4b745caf0fe81296aebdfa13679` unchanged.
- Document delayed media retention versus send queues, upgrade compatibility, tests and hostpath retirement. Publishing does not deploy production or replay/remove queued messages.

## [4.0.50] - 2026-12-12

- Make concurrent Zapo bind/send requests share pending initialization before reading the cached client; retain lifecycle/registration fences and propagate initial failures to every waiter.
- Coalesce repeated SDK 405 recovery lookups per instance and fence fetched version setters to the current client and recovery episode. Preserve official Web recovery, per-session/worker/SDK precedence and mobile app versions; reject unsupported recovery hooks explicitly.
- Add ten-session SDK/SQLite/Noise/Signal synthetic connection and messaging checks, Web wire-version/profile isolation and a scoped DEV-only connection canary. These checks do not establish the production flapping cause or authorize release/deployment.
- Fix reproducible IQ starvation when eight SDK 1.13 PQ replenishment notifications or slow status decrypts occupy the inbound handler pool. Correlated IQ result/error responses use a bounded decode/control stage while business handlers, cryptography, ACKs and ownership/generation fences remain intact. Publishing is conditional on the validation report and does not deploy production.

## [4.0.49] - withdrawn 2026-12-12

- Withdrawn after the operator reported continued session flapping, slow connections and blocked sends. The operator returned production to 4.0.47. Git tag and application/documentation GHCR versions (including their aliases) were removed on request; commit history and 4.0.47 were preserved. Do not reinstall 4.0.49 from caches. See `docs/incident-4.0.47-4.0.49-comparison-20261212.md`; the initial cause is not yet isolated.

- Replace withdrawn 4.0.48 with a unified image retaining Zapo 1.13.0, Redis/SQLite stores 1.4.0 and immutable VoIP 0.1.76 (`f7b12960dc3dd4b745caf0fe81296aebdfa13679`). Keep its bounded RPC, media ACK, migration/backup and telephony fixes.
- Fence inbound handlers, decoded frames and receipts to their originating Noise generation; settle queued stale work without replacing the bounded queue or replaying outbound messages. Preserve keepalive, queries and new outbound messages.
- Require 30 seconds of observed continuous uptime before resetting the watchdog's failure episode, and space recovery attempts by at least 60 seconds. Preserve manual-disconnect and ownership fences.
- Add allowlisted, rate-limited transport diagnostics without raw payloads or credentials, plus image guards for both patched SDK module formats.
- Record RPC-only and paired SQL/RPC benchmarks and the red/green transport regression tests. The initial production disconnect trigger remains unconfirmed; synthetic validation does not replace an authorized real-account canary. Publication does not deploy to production.

## [4.0.48] - withdrawn 2026-12-12

- Withdrawn after the operator reported unstable sessions; rollback to 4.0.47 stabilized them. GitHub release/tag and the application GHCR version were removed at the operator's request. Preserve commit history and incident evidence; do not reinstall 4.0.48.

## [4.0.43] - 2026-11-16

- Add administrator-only service restart controls through a separate allowlisted Docker/systemd agent, with explicit confirmation, durable idempotency and bounded safety checks. Docker Swarm is not supported by this agent.
- Add live, filtered service logs and TXT export from resource-card details, with bounded buffers, secret-pattern masking and cancellation when the viewer closes or becomes hidden.
- Exclude retired container instances from current resource totals while retaining their history; preserve the selected period across detail actions on desktop and mobile.
- Default Docker SQLite storage to the image user's writable `/home/u/app/session-data`, retaining explicit paths and existing legacy mounts. New sessions still require verified persistent storage and otherwise use Redis.
- Harden migration ownership, worker-wide serialization, drain/reconnect state and deferred source cleanup after verified backup. Enable automatic SQLite session backups unless explicitly disabled; global Redis backup remains independent opt-in.
- Bound backup byte streams and preserve explicit storage errors. Receipt-update failures no longer fabricate a failed-send webhook for the original message.
- Keep Zapo 1.11.0 and VoIP 0.1.71 pinned to `b56747dbbc79a10c76e836c631b51cb63934b11c`. Update PT/EN guides, OpenAPI and Postman. Publication does not deploy to production or remove hostpaths; known opt-in WebRTC teardown SIGSEGV remains unresolved.

## [4.0.42] - 2026-11-15

- Add per-session SQLite storage, controlled migration, session metrics and protected administrative CRUD; keep Redis required for shared coordination and the existing Redis flow when SQLite is unavailable for new sessions.
- Add session, Redis and VoIP S3 backup/restore with twelve-hour scheduling and seven weekday slots. VoIP packages include configuration and hold audio, not call recordings.
- Preserve correlated Status reply media, reject Pix payloads as preview URLs and revalidate queued webhook bindings.
- Integrate VoIP 0.1.71 pinned to `b56747dbbc79a10c76e836c631b51cb63934b11c`, with authenticated bounded dialog recovery, current-generation ICE/SDP defaults and independent MP3 encoding after lossless PCM splitting for AI. Compatible applications are required for native reconnection cues.
- Add worker/Redis/RabbitMQ/VoIP resource metrics and bounded Redis buffers with private S3 JSON history; preserve provider receipt occurrence timestamps without regressing saved message status.
- Update PT/EN guides and API version metadata. Verify release workflows/artifacts before deploying. Publication does not deploy to production or remove hostpaths. Known opt-in WebRTC teardown SIGSEGV remains unresolved.

## [4.0.41] - 2026-11-02

- Upgrade Zapo from 1.10.0 to 1.11.0 without changing the dedicated VoIP plugin.
- Add confirmed, per-contact crypto recovery in the panel and API, with a five-minute cooldown and no automatic message resend.
- Preserve explicit forwarding metadata in incoming webhooks and support `context.forwarded` on outgoing messages.
- Edit image, video and document captions using the original media descriptors and edit key; reject missing or unsupported originals instead of replacing media with text.
- Use the Redis store's effective namespace for Mobile Primary companion history, including the legacy `unoapi-zapo:` alias; preserve existing keys and data.
- Retry only the exact prekey 406 rejection before publication, recheck session ownership, and correlate native and exported bootstrap receipts without replaying ambiguous sends.
- Update PT/EN guides, OpenAPI, Postman and regression tests. Server submission/receipts do not prove companion import or continued connectivity.
- Keep integrated VoIP 0.1.69 pinned to `71f5d1def7a7ef9663e86888631f5e05b8df28bc`, including its previously documented native WebRTC teardown limitation.
- Publication does not deploy to the VPS. Before upgrading, back up the stack and review/remove only the four incorporated companion-link hostpaths in coordination with the image update.

## [4.0.38] - 2026-10-20

- Add optional `provider_message_id` correlation metadata to Zapo message webhooks, echoes, statuses and supported references without replacing existing public IDs.
- Omit the new metadata from Typebot destinations while preserving other webhook consumers.
- Document the additive contract in PT/EN guides, OpenAPI and Postman. Preserve the integrated VoIP 0.1.67 revision and existing session/media data.
- Publishing the unified image does not deploy to the VPS. Compare existing hostpath overlays before a future upgrade.

## [4.0.37] - 2026-10-14

- Standardize WA Business QR on iPad + SMB_IOS, retaining QR marker e and VoIP relay 3480. Pairing, messages and media validated by the user in local dev.
- Recover stalled Zapo transports without deleting credentials; detect offline state and consecutive query timeouts.
- Fence orphan Mobile Primary deletion and dispatch worker cleanup without overwriting a concurrent registration.
- Integrate VoIP 0.1.67: authenticated SIP REFER across NAT IP changes, including IPv4/IPv6.
- Add bounded, opt-in Business diagnostics; update PT/EN documentation and pin the integrated VoIP revision.
- Deployment is separate: remove the previous REFER hostpath overlay when upgrading the VPS. No production restart is performed by this release.

## [4.0.36] - 2026-10-12

- Unified VoIP 0.1.66 release with transfer hold audio, line prefixes, inherited dialing codes and OpenRouter support.
- Default relay uses 3478; personal, Business and Mobile Primary use 3480. Zapo 1.10.0.

## [4.0.35] - 2026-10-08

- Restore device approval through an explicit `/exist` check with the existing keys, without requesting another SMS or call.
- Preserve the entered session number (including Brazil's ninth digit) in API, Redis and webhooks while authenticating with WhatsApp's canonical identity. Update backup, restore, deletion and companion routing accordingly.
- Harden large session backup/restore with bounded streaming, key inventory validation and multipart uploads; improve upload progress and error feedback in the panel.
- Pin the validated mobile registration library revision and align image runtime validation; retain registration metadata on refused requests and respect method-specific provider cooldowns.
- Update PT/EN guides, OpenAPI, Postman and frontend assets. Exclude the local IPv6 tunnel and experimental scripts from release artifacts.
- Compatibility: update the destination before restoring new backups with distinct session and canonical numbers. The existing critical mobile-library advisory remains unresolved; pinning is not a security remediation.

## [Unreleased]

- Adiciona destinos centralizados de eventos de sessão no core e painel, seleção
  por servidor/sessões, inclusão futura opcional, HMAC e fila exclusiva de entrega.
- Documenta o contrato v1 de lifecycle, suas rotas e limitações em OpenAPI,
  documentação web PT/EN e `docs/SESSION_WEBHOOKS.md`; corrige unidade de TTL da
  blacklist para segundos e documenta aliases/isolamento de histórico na web.

- Registra motivo, codigo e classificacao de logout nas desconexoes Zapo,
  sem incluir o evento completo ou credenciais e sem alterar a reconexao.
- Aguarda confirmacao do RabbitMQ antes de concluir publicacoes AMQP; preserva
  mensagens sem ACK quando a publicacao de retry falha e corrige validacao de
  bindings curinga dos consumidores com `VALIDATE_ROUTING_KEY=true`.
- Separa o processamento e a entrega de webhooks/transcricoes de historico
  das filas de mensagens novas, com dois consumidores por processo e etapa,
  preservando filtros, payloads e regras de sincronizacao existentes.
- Corrige a blacklist por webhook para reconhecer telefone e LID da mesma sessao
  na inclusao, consulta e remocao, preservando os bloqueios ja persistidos.
- Corrige o bloqueio de grupos por `group_id` e remove o snapshot local de
  blacklist para refletir alteracoes entre replicas sem reinicio.
- Preserva `ttl: 0` explicito no payload e valida TTL em segundos inteiros.

- Feat(JIDMAP API): adicionar endpoints para inspecionar mapeamentos PN↔LID por sessão
  - GET `/:version/:phone/jidmap` — lista pares `pn_for_lid` e `lid_for_pn` (inclui chaves antigas `pn:`/`lid:`)
    - Suporta filtros/paginação: `side=pn_for_lid|lid_for_pn|all`, `q=<substring>`, `limit`, `offset`
  - GET `/:version/:phone/jidmap/:contact` — lookup direto por contato `@lid` ou PN (dígitos ou `@s.whatsapp.net`)
  - Útil para auditar duplicidades PN vs LID (Chatwoot) e depurar aquecimento de cache
- Feat(JIDMAP 1:1): enriquecer PN↔LID fora de grupos
  - listener_baileys: inbound @lid em 1:1 tenta `getPnForLid` quando não há PN válido e persiste mapping
  - data_store_file.loadJid: normaliza @lid → PN para `onWhatsApp` (Baileys v7) e reflete PN↔LID quando resolver
  - socket: handler de `lid-mapping.update` mais robusto (classificação via `isPnUser/isLidUser` + fallback `jidNormalizedUser`)
  - data_store_file.getPnForLid: deriva PN via `jidNormalizedUser` quando o cache local estiver vazio
- Feat(Webhook PN-first): quando preferir PN e não houver cache/contact-info, normaliza @lid → PN via `jidNormalizedUser` (valida E.164) antes de enviar
- Feat(Mentions): substitui `@<digits>` por `@<nome>` mesmo sem `mentionedJid`, consultando `contact-name/contact-info` (grupos e 1:1)
- Fix(Logs 1:1): log “forçando PN …” só aparece quando há PN JID válido; caso contrário mantém LID e registra preferência sem mapping
- Build: elevar heap do Node no build TypeScript (`--max-old-space-size=4096`) para evitar OOM

- Status/Webhook (1:1)
  - recipient_id sempre em número (PN), mesmo quando o evento chega com @lid
  - inclui timestamp em statuses (delivered/read) e normaliza id do status (provider → UNO)
  - filtro anti-regressão/duplicata: evita “sent” depois de “delivered/read” e ignora duplicatas
- Mensagens de grupo via API (cópia no webhook)
  - sempre notifica “new message” de grupos e adiciona `contacts[0].group_id = to`
  - fallback quando o provedor não retorna id (usa `idUno`)
- Recusa de chamadas (call)
  - prioriza PN no webhook (wa_id/from) usando mapeamentos; logs detalhados (CALL event/mapping)
- Fotos de perfil (FS/S3)
  - nome de arquivo sempre por PN (ex.: `5566996269251.jpg`), mapeando LID→PN antes de salvar
  - refresh de cache ao consultar (`PROFILE_PICTURE_FORCE_REFRESH=true`), prefetch no envio
  - busca robusta PN/LID (image→preview) e HeadObject no S3 antes de presign
- Pipeline de saída
  - idempotência (`OUTGOING_IDEMPOTENCY_ENABLED=true`) evita reenvio em retries
  - remove delay do webhook “sent” e não envia se já houver status avançado
- Estabilidade/Logs
  - remove JSON.stringify de objetos WAProto (evita `long.isZero`), loga apenas chaves/tipo
  - deduplicação leve de entrada (`INBOUND_DEDUP_WINDOW_MS`)
  - logs BAILEYS para `messages.update`/`message-receipt.update` e decisões de status (forward/regression/duplicate)

- Fix: prevent recursive overflow when handling `editedMessage` and device-sent updates in `fromBaileysMessageContent` by unwrapping and dropping the `update` field before recursion.
- Feat: default group sends to LID addressing; pre-assert sessions prioritizing LIDs; add robust fallback for libsignal "No sessions" and ack 421 with adaptive waits and addressingMode toggling.
- Feat: 1:1 sends actively learn PN→LID (assertSessions + exists) and use LID internally when available; detailed debug logs for learning path.
- Feat: PN↔LID mapping cache in File and Redis stores with TTL; derive PN from LID via Baileys normalization when missing, and persist mapping both ways.
- Feat: profile pictures use canonical PN for filenames/keys (FS and S3); getters/setters consider PN and LID variants and log fallbacks.
- Docs: update README and environment/architecture docs (PT-BR and EN) to describe LID/PN behavior, group addressing, webhook PN-first policy, and profile picture canonicalization.

## [4.0.31] - 2026-09-10

- Atualiza Zapo para 1.8.2, preservando o vendor VoIP 1.0.0-viper.6.
- Aplica alteracoes exclusivas de webhook sem reconectar a sessao.
- Corrige lifecycle de reconexao, QR e codigo de pareamento com prazos limitados.
- Envia pulso de presenca ao conectar e a cada tres horas, restaurando unavailable
  quando markOnlineOnConnect estiver desativado.
- Mantem estado criptografico e privacidade persistentes no Redis, remove as
  antigas ENVs de TTL e migra chaves existentes com SCAN/PERSIST antes do socket.
- Incorpora motor VoIP 0.1.65, revisao 8fb39da48a7c98ff97f104ea46a46775ac5c3f5e.

## [4.0.30] - 2026-08-28

### Fixed

- Normaliza a saída PCM variável do decoder Zapo em quadros exatos de 960
  amostras antes do bridge VoIP, evitando chamadas mudas quando um pacote
  decodificado produz mais de um quadro.
- Acumula fragmentos curtos sem completar com silêncio, preserva a ordem e
  isola qualquer resto por chamada.
- Separa erros de entrega PCM de erros SRTP para evitar diagnóstico incorreto
  depois que autenticação e decode já foram concluídos.

### Observability and validation

- Inclui `pcmDeliveredFrames`, `pcmDeliveryErrors` e `pcmPendingSamples` em
  `call stats`.
- Validação ao vivo: quatro chamadas com iPhone 16/Galaxy S9e e uma chamada
  para o destinatário que reproduzia a falha, todas bidirecionais e sem erro
  SRTP, Opus ou bridge.
- O caso problemático converteu 474 decodes em 787 quadros válidos; os mesmos
  787 quadros chegaram ao serviço VoIP sem perda.

## 3.0.0-beta-81

- Fix(webhook/status): padroniza `wa_id`/`recipient_id` como PN (somente dígitos) e corrige URL do webhook para terminar com `:phone_number_id` da sessão.
  - Evita ficar travado em “sent” no Chatwoot por inbox errada ou recipient invertido.
  - Ajuste defensivo: se `recipient_id` vier vazio/igual ao canal, força PN do outro lado.
- Fix(conversation.id): reverte `conversation.id` para o JID da conversa (compatibilidade com testes), mantendo PN nos campos críticos.
- Fix(status/duplicate): não persiste status antes de decidir enviar; persiste somente após envio para evitar auto-skip como duplicata.
- Fix(logging/WAMessage): remove JSON.stringify de objetos WAProto em todos os caminhos (send/receive/eventos), logando apenas (jid,id,tipo/status).
  - Mitiga “TypeError: this.isZero is not a function” (Long/WAProto).
- Feat(storage/WAMessage): armazena mensagens como protobuf base64 (WebMessageInfo.encode) no Redis e File Store.
  - `getMessage` decodifica base64; compatível com JSON legado; fallback para JSON mínimo em caso de falha.
- Fix(AMQP bridge): empacota WAMessage como protobuf base64 somente para tipos `message|notify|qrcode|append|history`.
  - Não empacotar `update/receipt/delete/status` (preserva campo `update`); evita “Unknown baileys message type undefined”.
  - Consumer passa mensagens decodificadas (`a.messages`) para o listener (corrige regressão que interrompia envio/recebimento).
- Fix(tests/compat): mantém `profile.picture` em mensagens novas e suprime em updates quando apropriado, para não gerar `picture: undefined` em testes de status.
- Chore: logs de eventos (upsert/update/receipt/delete) resumidos (count+sample) para diagnósticos sem serializar WAProto.

## 3.0.0-beta-57

- Feat(groups): reduce webhook/socket fan-out for group receipts/status
  - New env flags (default true): `GROUP_IGNORE_INDIVIDUAL_RECEIPTS`, `GROUP_ONLY_DELIVERED_STATUS`
  - Ignore `message-receipt.update` per participant in groups; forward only group-level `DELIVERY_ACK` via `messages.update` when enabled
  - Docs: sections added in EN/PT-BR and .env.example updated
- Fix(calls): rejected call notify webhook now returns PN instead of LID
  - Send `key.senderPn` in the synthetic notify event; transformer prioritizes PN for `contacts[0].wa_id` and `messages[0].from`
- Fix(decrypt): forward a structured payload to webhook on decrypt failures (DecryptError)
  - Prevents silent drops and helps clients guide end-users (e.g., open WhatsApp on phone)
- Fix(webhook): lightweight inbound deduplication to avoid duplicates during reconnect/history import
  - New `INBOUND_DEDUP_WINDOW_MS` (default 7000ms); skip same `remoteJid|id` seen within the window
- Chore: bump version to 3.0.0-beta-57

## 3.0.0-beta-58

- Fix(status 1:1): map provider id to UNO id in `message-receipt.update` for correct delivered/read correlation
  - Ensures webhook status updates use the same id returned on send; avoids stuck “delivered” or missing “read” in 1:1
  - Applies id normalization before emitting the webhook (ListenerBaileys)
- Chore: version bump to 3.0.0-beta-58

## 3.0.0-beta-59

- Fix(logging): avoid JSON.stringify on WAProto (WAMessage) objects to prevent `long.isZero` runtime error
  - Sanitize logs in sender/listener to print jid/id/type instead of full WAProto objects
  - Prevents false negatives that caused job retries and duplicate sends
- Feat(outgoing): idempotency guard for job retries
  - New `OUTGOING_IDEMPOTENCY_ENABLED` (default true). Incoming job checks store (key/status) for UNO id and skips resend if already processed
- Chore: bump version to 3.0.0-beta-59

## 3.0.0-beta-60

- Feat(profile): canonicalize profile picture filenames to phone number (PN) and support refresh
  - Always store filenames as `<pn>.jpg` (e.g., `5566996269251.jpg`), mapping LID→PN when needed
  - Add `PROFILE_PICTURE_FORCE_REFRESH` (default true) to refresh cache by fetching from WhatsApp before returning URL
  - Ensure S3/FS `getProfilePictureUrl` resolves LID→PN and returns URL named by PN
- Fix(webhook): include profile picture for updates/receipts using local cache
  - Enrich `contacts[0].profile.picture` on update/receipt payloads when `sendProfilePicture` is enabled

## 3.0.0-beta-61

- Feat(profile): prefetch profile pictures on send and add detailed logs
  - On every outbound send (1:1/group) prefetches profile picture to refresh storage cache proactively
  - Logs: prefetch start/done, lookup, cache hit, fetched-from-WA, persisted local URL, and FS/S3 saves
- Fix(build): imports and listener config access
  - data_store_file: import `ensurePn` and `PROFILE_PICTURE_FORCE_REFRESH`
  - listener_baileys: use runtime `config` instead of `this.config`

## 3.0.0-beta-64

- Fix(profile/1:1): robust fetch of profile pictures
  - Tries PN JID first, then mapped LID JID (image → preview), persists only as `<pn>.jpg`
  - Logs added for prefetch, lookup, fetch and persist; S3 existence check before presign
- Fix(logging): avoid JSON.stringify of WAProto-like content during send to prevent `long.isZero` errors
- Misc: minor build fixes and stability improvements

## 3.0.0-beta-52

- Feat: add Groq-based audio transcription provider (OpenAI-compatible endpoint at `/audio/transcriptions`) with priority order Groq → OpenAI → local Whisper (`audio2textjs`).
- Feat: per-session Groq configuration persisted in Redis and prioritized over env:
  - `groqApiKey`, `groqApiTranscribeModel` (default `whisper-large-v3`), `groqApiBaseUrl` (default `https://api.groq.com/openai/v1`).
- Config: new environment variables wired into config loader:
  - `GROQ_API_KEY`, `GROQ_API_TRANSCRIBE_MODEL`, `GROQ_API_BASE_URL`.
- UI: add Groq fields to the session config modal in `public/index.html` (`Groq API Key`, `Groq Transcribe Model`, `Groq API Base URL`) with i18n (EN/PT-BR).
- Docs: add transcription guides `docs/TRANSCRIPTION_AUDIO.md` (EN) and `docs/pt-BR/TRANSCRICAO_AUDIO.md` (PT-BR); linked new section "Audio Transcription" in `public/docs/index.html`.

---

## 3.0.0-beta-47

- Baseline version referenced by users; subsequent fixes and features listed under Unreleased.

