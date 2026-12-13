# Installation

> **Operational safety notice (2026-12-12):** versions 4.0.48 and 4.0.49 were
> withdrawn after session instability. Version 4.0.49 also blocked sends.
> The operator returned to image 4.0.47. Do not install 4.0.48/4.0.49 from
> caches or old digests; aliases attached to the 4.0.49 images were removed.
> Technical descriptions below are historical, not production approval.
> A successor needs an isolated regression and real connection/send validation.

Choose the deployment path that matches how you operate the platform.

| Scenario | Recommendation | Why |
| --- | --- | --- |
| one VPS or staging environment | [Docker Compose](/en/guide/docker-compose) | fewer components to operate |
| distributed cluster | [Docker Swarm](/en/guide/docker-swarm) | placement, overlay and service-level updates |
| no Docker runtime | [Native Linux](/en/guide/install-native-linux) | immutable releases, `systemd` and rollback |
| telephony directly on the host | [Native Linux telephony](/en/guide/install-voip-native-linux) | predictable SIP and media ports |

For a first installation, start with Docker Compose. As soon as HTTPS and the
API are healthy, follow the [quickstart](/en/guide/quickstart); you do not need
to read every deployment guide before testing a text message.

Choose the deployment model that matches your infrastructure. The unified
container image can run the API, broker, Zapo worker, dedicated video worker
and telephony process. Native Linux packages are also available.

## Deployment options

- [Docker Compose](/en/guide/docker-compose): one host, bridge networking and
  host networking for telephony.
- [Docker Swarm](/en/guide/docker-swarm): clustered services, overlay networks
  and explicit host-mode media ports.
- [Native Linux installer](/en/guide/install-native-linux): versioned releases
  managed by systemd.
- [Native Linux telephony](/en/guide/install-voip-native-linux): SIP, RTP and
  WebRTC directly on the host while the API may remain in Docker.

## Recommended minimum

| Resource | Recommendation |
| --- | --- |
| CPU | 2 cores |
| Memory | 4 GB while building locally |
| State database | Valkey 9 or a compatible Redis server |
| Queue | RabbitMQ 4 |
| HTTP port | `9876` |

Do not publish Valkey or RabbitMQ to the internet. Terminate TLS at your edge
proxy and use strong, unique tokens for every installation.

## Web version follows the SDK

The current default is the installed Zapo SDK's `WA_VERSION`: **1.13.0** advertises
`2.3000.1055156383`. Future dependency upgrades follow the SDK default without
another revision pinned in ViperConnect. Web 405 recovery stays enabled; Mobile
Primary retains `deviceInfo.appVersion`.

Optional override on the **Zapo worker** (setting only the web container is insufficient):

```yaml
environment:
  ZAPO_WEB_VERSION: "2.3000.1055156383"
```

Unset/blank follows the SDK. On native Linux, set the same ENV on the worker
service. Recreate/restart the worker to read an ENV change. A saved Manager
session value takes precedence. To follow the SDK, leave both that field and
ENV blank; upgrading the dependency does not erase existing overrides. With
recovery enabled, a manual version is initial, not an absolute pin. See
[version and reconnection](/en/guide/concepts#whatsapp-version-and-reconnection).

## Version 4.0.50 — unified image

The release checkout integrates **Zapo 1.13.0**, Redis/SQLite stores **1.4.0**,
custom plugin **1.0.0-viper.7** and **VoIP 0.1.76** pinned to
`f7b12960dc3dd4b745caf0fe81296aebdfa13679`. Application/documentation images use
tag `4.0.50`; availability requires successful workflows and manifest checks.
Includes bounded shared RPC, PQ migration/backups, streaming media confirmation
and idempotent WebRTC acceptance. No ViperChat or native app is published.
Keep a prior backup and validate real traffic; image downgrade alone does not
guarantee rollback after PQ use. Publishing does not update production.

Versions 4.0.48/4.0.49 were withdrawn. Version 4.0.50 additionally fixes IQ replies
blocked behind PQ maintenance/status work, preserving limits and Noise origins,
and coalesces 405 recovery and concurrent client initialization. The stall was
reproduced in DEV; it does not establish every earlier production incident.
Validate a single-session canary before wider adoption and remove old code
hostpaths that would hide the packaged components. See
[transport isolation and diagnostics](/en/guide/concepts#transport-isolation-and-diagnostics).

## Version 4.0.46

Integrates **Zapo 1.12.2**, plugin **1.0.0-viper.7** and **VoIP 0.1.74**, pinned
to `3106becc02063c0aa556030540463e1cdbdafb16`. Includes cached contact counts
and SQLite replication for ViperERP, worker-thread backups, audio sticker
reception/webhooks and internal SIP/WebRTC calls, recording and blind transfer.
Sending audio stickers remains future work.

Use `ghcr.io/viperteccorporation/viperconnect:4.0.46` for every stack role and
`ghcr.io/viperteccorporation/viperconnect-docs:4.0.46` for the site. Before
deployment, check workflows and the
[12 code hostpath audit](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.46/docs/release-4.0.46.md).
The new image incorporates those fixes: do not overlay it with the old code.
Preserve SQLite, Redis and VoIP volumes. Publishing does not deploy, install
the service-control agent or provide physical-device acceptance.

The unified 4.0.45 image was blocked by recording validation before publication.
Use 4.0.46: VoIP's optional JSON history backend now publishes complete files
using atomic replacement, so queries cannot read a partial write. The default
SQLite backend does not use this JSON write path.

## Version 4.0.44

Version 4.0.44 starts with WhatsApp Web `2.3000.1054816457`, accepts Manager or
`ZAPO_WEB_VERSION` overrides and enables Zapo's 405 recovery without a competing
reconnect. Mobile Primary retains its previous policy and persisted app version,
without a Web override. SQLite backup readback streams
verification without a second restore file; actual restores still require
`quick_check`. VoIP plugin `.7` improves SRTP device selection and adds bounded
diagnostics, without claiming that every silence case has been resolved.

It integrates Zapo **1.11.0**, plugin **1.0.0-viper.7** and VoIP service **0.1.72**,
pinned to `5c1c3847feaa8f104140a94ffa00175e855a5746`. The separate service retains
the SIP/WebRTC/RTP runtime of 0.1.71; SRTP changes belong to the worker.
Check the [release notes](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.44/docs/release-4.0.44.md)
and [release](https://github.com/ViperTecCorporation/ViperConnect/releases/tag/v4.0.44).
Publication does not deploy or remove hostpaths. Before deployment, check the
workflows and coordinate removal of only incorporated equivalent overlays,
preserving data, backups and rollback.

## Version 4.0.43

Version 4.0.43 hardens SQLite migration, excludes retired instances from current
resource cards and adds filtered/exportable logs and confirmed service restarts
inside card details. Control requires a separate allowlisted agent for Docker
standalone or Linux/systemd; it does not support Swarm or arbitrary commands.
See the [resource manager](/en/guide/resource-metrics).

The default Docker SQLite path is `/home/u/app/session-data`, writable by the
image user. Explicit paths and legacy mounts are retained. Without verified
persistence, new sessions keep using Redis and the panel displays a warning.
Redis remains required. SQLite backups default to enabled when S3 is configured;
set `SESSION_STORAGE_BACKUP_ENABLED=false` to disable the schedule. Global Redis
backup remains a separate opt-in. See [storage and backup](/en/guide/session-storage).

This version retains Zapo **1.11.0** and VoIP **0.1.71**, revision
`b56747dbbc79a10c76e836c631b51cb63934b11c`. Check the
[release notes](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.43/docs/release-4.0.43.md)
and workflows on the
[release](https://github.com/ViperTecCorporation/ViperConnect/releases/tag/v4.0.43).
Publication does not deploy or remove hostpaths. Documentation-only fixes can
rebuild `viperconnect-docs:4.0.43` using **Documentation Docker Image** with
`image_version=4.0.43`, matching `package.json`, without moving the Git tag or
changing the application image.

## Version 4.0.42

Version 4.0.42 brings per-session SQLite, controlled migration, metrics, an
administrative explorer and S3 backup/restore for sessions and the VoIP database.
New sessions use SQLite only with valid persistent storage and worker capability;
otherwise they keep using Redis and the panel shows a configuration warning.
Redis remains required for coordination, authentication and shared configuration.
Existing Redis sessions are not migrated automatically.

The unified-image workflow pins VoIP **0.1.71** to revision
`b56747dbbc79a10c76e836c631b51cb63934b11c`, including native-call recovery.
Reconnection cues also require updated compatible applications. See
[session storage](/en/guide/session-storage),
[VoIP backups](/en/guide/voip-backups) and the
[release notes](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.42/docs/release-4.0.42.md).
Check workflows and artifacts on the
[release](https://github.com/ViperTecCorporation/ViperConnect/releases/tag/v4.0.42)
before deploying. Publication does not deploy to production or remove hostpaths.
Documentation-only corrections can rebuild `viperconnect-docs:4.0.42` through
the manual **Documentation Docker Image** action with `image_version=4.0.42`;
the value must match `package.json`. This does not move the Git tag or the
application image; documentation image labels identify their own revision.

## Version 4.0.41

Version 4.0.41 upgrades Zapo to 1.11.0 and adds per-contact crypto recovery,
forwarding metadata, media caption editing and Mobile Primary companion fixes.
It keeps VoIP service 0.1.69 at the same pinned revision.
The [release notes](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.41/docs/release-4.0.41.md)
describe limitations and the four companion hostpaths to review before upgrading.
Publication does not deploy, migrate data or prove completion on the companion.

## Integrated 4.0.40 validation

`ViperConnect 4.0.40` embeds VoIP service `0.1.69` at a pinned source revision.
The [delivery notes](https://github.com/ViperTecCorporation/ViperConnect/blob/v4.0.40/docs/release-4.0.40-viperchat38.md)
record the contracts, embedded revision and validation boundaries.

The `@roamhq/wrtc` `0.10.0` addon has a known limitation: an isolated test
reproduced `SIGSEGV` during natural process finalization after confirming
bidirectional audio. Publication for validation was authorized with the current
library; this shutdown fault remains unresolved. No relationship was established
with the calls validated using hostpath patches or the mobile-network audio delay.
Publishing an image does not deploy it to an installation.

If validation reveals an impact, a library fork may be evaluated with teardown
and media regressions. No fork or SDK replacement is part of this delivery.
