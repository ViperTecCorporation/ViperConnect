// Derived cache only: never queue delivery, blacklist decisions or canonical
// message writes here. Bound retained work when storage is unavailable.
export class WebhookContactCacheQueue {
  private active = false
  private readonly waiting: Array<() => Promise<void>> = []
  constructor(private readonly capacity = 16) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error('invalid_contact_cache_capacity')
  }

  enqueue(task: () => Promise<void>): boolean {
    if (this.waiting.length + Number(this.active) >= this.capacity) return false
    this.waiting.push(task)
    this.drain()
    return true
  }

  private drain(): void {
    if (this.active) return
    const task = this.waiting.shift()
    if (!task) return
    this.active = true
    // Cache failure must not fail an already accepted webhook or trigger replay.
    void Promise.resolve().then(task).catch(() => undefined).then(() => {
      this.active = false
      this.drain()
    })
  }
}

export const webhookContactCacheQueue = new WebhookContactCacheQueue()
