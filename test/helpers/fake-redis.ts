// An in-memory stand-in for the Upstash client, for route and data-layer tests.
// It implements the commands the app's newer modules use, and copies the one
// behaviour of the real client that code must cope with: values are parsed on
// the way out, so a string that looks like a number comes back as a number.

type Entry = { expiresAt?: number; value: unknown }

const NUMERIC_REGEX = /^-?\d+(?:\.\d+)?$/u

const revive = (value: unknown): unknown =>
  typeof value === "string" && NUMERIC_REGEX.test(value) && String(Number(value)) === value ? Number(value) : value

const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T))

export class FakeRedis {
  private clockOffset = 0
  private readonly store = new Map<string, Entry>()

  private now(): number {
    return Date.now() + this.clockOffset
  }

  /** Moves the clock forward, so a test can let a TTL run out. */
  advance(milliseconds: number) {
    this.clockOffset += milliseconds
  }

  private read(key: string): unknown {
    const entry = this.store.get(key)
    if (entry?.expiresAt !== undefined && entry.expiresAt <= this.now()) {
      this.store.delete(key)
      return
    }
    return entry?.value
  }

  private hash(key: string, create = false): Map<string, unknown> | undefined {
    const existing = this.read(key)
    if (existing instanceof Map) {
      return existing as Map<string, unknown>
    }
    if (!create) {
      return
    }
    const created = new Map<string, unknown>()
    this.store.set(key, { value: created })
    return created
  }

  private set_(key: string, create = false): Set<string> | undefined {
    const existing = this.read(key)
    if (existing instanceof Set) {
      return existing as Set<string>
    }
    if (!create) {
      return
    }
    const created = new Set<string>()
    this.store.set(key, { value: created })
    return created
  }

  keys(): string[] {
    return [...this.store.keys()].filter((key) => this.read(key) !== undefined)
  }

  /** Empties the store and puts the clock back. */
  clear() {
    this.store.clear()
    this.clockOffset = 0
  }

  get = <T>(key: string): Promise<T | null> => {
    const value = this.read(key)
    return Promise.resolve(value === undefined ? null : (revive(clone(value)) as T))
  }

  set = (key: string, value: unknown, options: { ex?: number; nx?: boolean } = {}): Promise<"OK" | null> => {
    if (options.nx && this.read(key) !== undefined) {
      return Promise.resolve(null)
    }
    this.store.set(key, {
      expiresAt: options.ex === undefined ? undefined : this.now() + options.ex * 1000,
      value: clone(value),
    })
    return Promise.resolve("OK")
  }

  del = (...keys: string[]): Promise<number> => Promise.resolve(keys.filter((key) => this.store.delete(key)).length)

  incrby = (key: string, amount: number): Promise<number> => {
    const next = Number(this.read(key) ?? 0) + amount
    this.store.set(key, { expiresAt: this.store.get(key)?.expiresAt, value: next })
    return Promise.resolve(next)
  }

  incr = (key: string): Promise<number> => this.incrby(key, 1)

  decrby = (key: string, amount: number): Promise<number> => this.incrby(key, -amount)

  expire = (key: string, seconds: number): Promise<number> => {
    const entry = this.store.get(key)
    if (!entry) {
      return Promise.resolve(0)
    }
    entry.expiresAt = this.now() + seconds * 1000
    return Promise.resolve(1)
  }

  hget = <T>(key: string, field: string): Promise<T | null> => {
    const value = this.hash(key)?.get(field)
    return Promise.resolve(value === undefined ? null : (revive(clone(value)) as T))
  }

  hset = (key: string, fields: Record<string, unknown>): Promise<number> => {
    const hash = this.hash(key, true) as Map<string, unknown>
    for (const [field, value] of Object.entries(fields)) {
      hash.set(field, clone(value))
    }
    return Promise.resolve(Object.keys(fields).length)
  }

  hmset = (key: string, fields: Record<string, unknown>): Promise<"OK"> =>
    this.hset(key, fields).then(() => "OK" as const)

  hsetnx = (key: string, field: string, value: unknown): Promise<number> => {
    const hash = this.hash(key, true) as Map<string, unknown>
    if (hash.has(field)) {
      return Promise.resolve(0)
    }
    hash.set(field, clone(value))
    return Promise.resolve(1)
  }

  hgetall = <T>(key: string): Promise<T | null> => {
    const hash = this.hash(key)
    if (!hash || hash.size === 0) {
      return Promise.resolve(null)
    }
    return Promise.resolve(Object.fromEntries([...hash].map(([field, value]) => [field, revive(clone(value))])) as T)
  }

  sadd = (key: string, ...members: string[]): Promise<number> => {
    const set = this.set_(key, true) as Set<string>
    const before = set.size
    for (const member of members) {
      set.add(String(member))
    }
    return Promise.resolve(set.size - before)
  }

  smembers = <T>(key: string): Promise<T> => Promise.resolve([...(this.set_(key) ?? [])].map(revive) as T)

  sismember = (key: string, member: string): Promise<0 | 1> =>
    Promise.resolve(this.set_(key)?.has(String(member)) ? 1 : 0)

  zadd = (key: string, ...entries: { member: string; score: number }[]): Promise<number> => {
    const existing = this.read(key)
    const sorted = existing instanceof Map ? (existing as Map<string, number>) : new Map<string, number>()
    const before = sorted.size
    for (const { member, score } of entries) {
      sorted.set(member, score)
    }
    this.store.set(key, { value: sorted })
    return Promise.resolve(sorted.size - before)
  }

  /** Members by ascending score; `rev` reverses. Only whole-set ranges (0, -1) are supported. */
  zrange = <T>(key: string, _start: number, _stop: number, options: { rev?: boolean } = {}): Promise<T> => {
    const existing = this.read(key)
    const entries = existing instanceof Map ? [...(existing as Map<string, number>)] : []
    const members = entries.sort((a, b) => a[1] - b[1]).map(([member]) => member)
    return Promise.resolve((options.rev ? members.reverse() : members) as T)
  }

  pipeline = () => {
    const commands: (() => Promise<unknown>)[] = []
    const pipeline = {
      exec: <T>(): Promise<T> => Promise.all(commands.map((command) => command())) as Promise<T>,
      hgetall: <T>(key: string) => {
        commands.push(() => this.hgetall<T>(key))
        return pipeline
      },
    }
    return pipeline
  }
}
