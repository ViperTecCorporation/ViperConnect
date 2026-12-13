import { SendError } from '../send_error'

export type ZapoConnectRunner = (connect: () => Promise<void>) => Promise<void>
export type ZapoSdkRecoveryFence = {
  isCurrent: () => boolean
  capture: () => () => boolean
}

type RecoverableSdk = {
  runClientTooOldRecover(): Promise<void>
  auth: { setNextConnectVersion(version: string): void; setNextConnectMobileAppVersion(version: string): void }
}

/** Per-instance guard for the audited SDK recovery hook; never patch the prototype. */
function guardVersionRecovery(client: object, fence: ZapoSdkRecoveryFence) {
  const sdk = client as RecoverableSdk
  if (typeof sdk.runClientTooOldRecover !== 'function'
    || typeof sdk.auth?.setNextConnectVersion !== 'function'
    || typeof sdk.auth?.setNextConnectMobileAppVersion !== 'function') {
    throw new SendError(500, 'zapo_sdk_recovery_unsupported_runtime')
  }
  const recover = sdk.runClientTooOldRecover.bind(sdk)
  let pending: Promise<void> | undefined
  let currentAttempt: (() => boolean) | undefined
  for (const method of ['setNextConnectVersion', 'setNextConnectMobileAppVersion'] as const) {
    const set = sdk.auth[method].bind(sdk.auth)
    sdk.auth[method] = version => {
      if (currentAttempt && !currentAttempt()) throw new SendError(409, 'zapo_operation_cancelled')
      set(version)
    }
  }
  sdk.runClientTooOldRecover = () => {
    if (pending) return pending
    if (!fence.isCurrent()) return Promise.resolve()
    // The SDK listener runs first. Let the application accept the close and
    // establish its recovery episode before capturing its immutable identity.
    const attempt = Promise.resolve().then(async () => {
      const episodeCurrent = fence.capture()
      currentAttempt = () => fence.isCurrent() && episodeCurrent()
      try { if (currentAttempt()) await recover() }
      finally { currentAttempt = undefined }
    })
    // SDK invokes this hook with `void`; its native method reports failures.
    // Keep settlement handled even if an unsupported hook throws unexpectedly.
    pending = attempt.then(() => { pending = undefined }, () => { pending = undefined })
    return pending
  }
}

/** SDK recovery calls the public connect method too. Never restore the unguarded method on disposal. */
export function guardZapoSdkConnect<T extends { connect(): Promise<void> }>(client: T, run: ZapoConnectRunner, fence?: ZapoSdkRecoveryFence): T {
  if (fence) guardVersionRecovery(client, fence)
  const connect = client.connect.bind(client)
  client.connect = () => run(connect)
  return client
}

/** A bounded handoff, not a second reconnect loop or a version resolver. */
export class ZapoSdkRecovery {
  private episode?: {
    ready: Promise<void>; markReady: () => void
    done: Promise<void>; finish: () => void
    attempted: boolean; timer: NodeJS.Timeout
  }
  private disposed = false

  constructor(private readonly expired: () => void, private readonly timeoutMs = 45_000) {}

  get active() { return !!this.episode }

  /** An old fetch must not borrow the authorization of a later 405 episode. */
  fence() {
    const episode = this.episode
    return () => !!episode && !this.disposed && this.episode === episode
  }

  begin() {
    if (this.disposed || this.episode) return false
    let markReady!: () => void, finish!: () => void
    const ready = new Promise<void>(resolve => { markReady = resolve })
    const done = new Promise<void>(resolve => { finish = resolve })
    const timer = setTimeout(() => { this.complete(); this.expired() }, this.timeoutMs)
    timer.unref?.()
    this.episode = { ready, markReady, done, finish, attempted: false, timer }
    return true
  }

  ready() { this.episode?.markReady() }
  wait() { return this.episode?.done ?? Promise.resolve() }

  /** At most one SDK reconnect per episode; late fetches cannot revive a cancelled instance. */
  async claim() {
    const episode = this.episode
    if (!episode || episode.attempted) throw new SendError(409, 'zapo_sdk_recovery_not_pending')
    episode.attempted = true
    await episode.ready
    if (this.disposed || this.episode !== episode) throw new SendError(409, 'zapo_operation_cancelled')
  }

  complete() {
    const episode = this.episode
    this.episode = undefined
    if (!episode) return
    clearTimeout(episode.timer)
    episode.markReady()
    episode.finish()
  }

  cancel() { this.disposed = true; this.complete() }
}
