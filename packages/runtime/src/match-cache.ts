import "./version.js"
// Cache operations use captured intrinsics: changing Map.prototype in a guard
// must not make an internal cache operation call user code (VIP-7).
const PropertyCacheMap = Map
const mapHas = Function.prototype.call.bind(Map.prototype.has) as <K, V>(map: Map<K, V>, key: K) => boolean
const mapGet = Function.prototype.call.bind(Map.prototype.get) as <K, V>(map: Map<K, V>, key: K) => V | undefined
const mapSet = Function.prototype.call.bind(Map.prototype.set) as <K, V>(map: Map<K, V>, key: K, value: V) => Map<K, V>
const propertyKeyString = String

const mapClear = Function.prototype.call.bind(Map.prototype.clear) as <K, V>(map: Map<K, V>) => void
const mapValues = Function.prototype.call.bind(Map.prototype.values) as <K, V>(map: Map<K, V>) => MapIterator<V>
const reflectApply = Reflect.apply
const emptyArgs: readonly [] = Object.freeze([])

// Private property observations and Iterator Records for VIP-7's match cache.
// Prefer known iterable union members, as TypeScript's iterable guard does.
// An open subject with no known iterable member yields unknown elements.
type IterableSubject<S> = [S] extends [Iterable<unknown>] ? S
  : [Extract<S, Iterable<unknown>>] extends [never] ? S
  : Extract<S, Iterable<unknown>>
type ItemOf<S> = S extends Iterable<infer T> ? T : unknown
type Item<S> = 0 extends 1 & S ? S : ItemOf<IterableSubject<S>>
type ItemAt<S, I extends number> = S extends ReadonlyArray<unknown> ? S[I] : ItemOf<S>
// A rest binding copies the unconsumed tuple positions into a mutable tuple.
type TupleRest<S extends readonly unknown[], I extends number, Count extends unknown[]=[]>
 = Count["length"] extends I ? [...S]
 : S extends readonly [unknown, ...infer Tail] ? TupleRest<Tail,I,[...Count,unknown]>
 : number extends S["length"] ? S[number][]
 : S extends readonly [unknown?, ...infer Tail] ? TupleRest<Tail,I,[...Count,unknown]>
 : []
type IsTuple<S extends readonly unknown[]> = S extends unknown
  ? number extends S["length"]
    ? "0" extends keyof S ? true
      : S extends readonly [...unknown[], unknown] ? true : false
    : true
  : never
type Rest<S,I extends number> = 0 extends 1 & S ? S
 : number extends I ? Item<S>[]
 : [IterableSubject<S>] extends [readonly unknown[]]
   ? false extends IsTuple<IterableSubject<S>> ? Item<S>[]
     : I extends unknown ? TupleRest<IterableSubject<S>,I> : never
   : Item<S>[]

interface RecordState {
  iterator: object
  next: unknown
  values: unknown[]
  done: boolean
}
interface SlowState {
  records: Map<unknown, RecordState | false> | undefined
  presence: Map<object, Map<PropertyKey, boolean>> | undefined
  values: Map<object, Map<PropertyKey, unknown>> | undefined
  failed: boolean
  failure: unknown
}
const object = (value: unknown): value is object =>
  value !== null && (typeof value === "object" || typeof value === "function")

function pullEntry(entry: RecordState, index: number): boolean {
  while (!entry.done && entry.values.length <= index) {
    try {
      const result = reflectApply(entry.next as Function, entry.iterator, emptyArgs)
      if (!object(result)) throw new TypeError("Iterator result is not an object")
      if ((result as IteratorResult<unknown>).done) entry.done = true
      else entry.values.push((result as IteratorResult<unknown>).value)
    } catch (error) {
      // IteratorStepValue marks a failed iterator done; FinishMatch skips it.
      entry.done = true
      throw error
    }
  }
  return index < entry.values.length
}

class MatchCacheImpl {
  // Fast inline single-subject, two-key slots avoid per-call Map allocations
  // for ordinary discriminated-union object patterns while preserving VIP-7's
  // observable-once semantics for every subject, getter, Proxy, and symbol key.
  // Overflow subjects, extra keys, iterables, and thrown errors lazily allocate
  // `#slow`, keeping the common fast path small and `finish()` a single check.
  #obj: object | undefined = undefined
  #hk0: PropertyKey | undefined = undefined
  #hv0 = false
  #hk1: PropertyKey | undefined = undefined
  #hv1 = false
  #gk0: PropertyKey | undefined = undefined
  #gv0: unknown = undefined
  #gk1: PropertyKey | undefined = undefined
  #gv1: unknown = undefined
  #slow: SlowState | undefined = undefined

  #ensureSlow(): SlowState {
    let slow = this.#slow
    if (slow === undefined) {
      slow = { records: undefined, presence: undefined, values: undefined, failed: false, failure: undefined }
      this.#slow = slow
    }
    return slow
  }

  #record(subject: unknown): RecordState {
    const records = this.#slow?.records
    const entry = records === undefined ? undefined : mapGet(records, subject) as RecordState | false | undefined
    if (!entry) throw new TypeError("Missing match iterator")
    return entry
  }

  #storePresenceSlow(subject: object, name: PropertyKey, value: boolean): boolean {
    const slow = this.#ensureSlow()
    let groups = slow.presence
    if (groups === undefined) {
      groups = new PropertyCacheMap<object, Map<PropertyKey, boolean>>()
      slow.presence = groups
    }
    let cache = mapGet(groups, subject) as Map<PropertyKey, boolean> | undefined
    if (cache === undefined) {
      cache = new PropertyCacheMap<PropertyKey, boolean>()
      mapSet(groups, subject, cache)
    }
    mapSet(cache, name, value)
    return value
  }

  #putHas(subject: object, name: PropertyKey, value: boolean): boolean {
    if (this.#obj === undefined) {
      this.#obj = subject
      this.#hk0 = name
      this.#hv0 = value
      return value
    }
    if (this.#obj === subject) {
      if (this.#hk0 === undefined || this.#hk0 === name) { this.#hk0 = name; this.#hv0 = value; return value }
      if (this.#hk1 === undefined || this.#hk1 === name) { this.#hk1 = name; this.#hv1 = value; return value }
    }
    return this.#storePresenceSlow(subject, name, value)
  }

  #propertyHasSlow(subject: object, key: PropertyKey, name: PropertyKey): boolean {
    const groups = this.#slow?.presence
    const cache = groups === undefined ? undefined : mapGet(groups, subject) as Map<PropertyKey, boolean> | undefined
    if (cache !== undefined && mapHas(cache, name)) return mapGet(cache, name) as boolean
    const value = key in subject
    return this.#storePresenceSlow(subject, name, value)
  }

  #storeValueSlow(subject: object, name: PropertyKey, value: unknown): unknown {
    const slow = this.#ensureSlow()
    let groups = slow.values
    if (groups === undefined) {
      groups = new PropertyCacheMap<object, Map<PropertyKey, unknown>>()
      slow.values = groups
    }
    let cache = mapGet(groups, subject) as Map<PropertyKey, unknown> | undefined
    if (cache === undefined) {
      cache = new PropertyCacheMap<PropertyKey, unknown>()
      mapSet(groups, subject, cache)
    }
    mapSet(cache, name, value)
    return value
  }

  #putGet(subject: object, name: PropertyKey, value: unknown): unknown {
    if (this.#obj === undefined) {
      this.#obj = subject
      this.#gk0 = name
      this.#gv0 = value
      return value
    }
    if (this.#obj === subject) {
      if (this.#gk0 === undefined || this.#gk0 === name) { this.#gk0 = name; this.#gv0 = value; return value }
      if (this.#gk1 === undefined || this.#gk1 === name) { this.#gk1 = name; this.#gv1 = value; return value }
    }
    return this.#storeValueSlow(subject, name, value)
  }

  #getSlow(subject: object, key: PropertyKey, name: PropertyKey): unknown {
    const groups = this.#slow?.values
    const cache = groups === undefined ? undefined : mapGet(groups, subject) as Map<PropertyKey, unknown> | undefined
    if (cache !== undefined && mapHas(cache, name)) return mapGet(cache, name)
    const value = (subject as Record<PropertyKey, unknown>)[key]
    return this.#storeValueSlow(subject, name, value)
  }

  start(): true {
    this.#obj = undefined
    this.#hk0 = undefined
    this.#hk1 = undefined
    this.#gk0 = undefined
    this.#gk1 = undefined
    this.#gv0 = undefined
    this.#gv1 = undefined
    const slow = this.#slow
    if (slow !== undefined) {
      if (slow.presence !== undefined) mapClear(slow.presence)
      if (slow.values !== undefined) mapClear(slow.values)
      if (slow.records !== undefined) mapClear(slow.records)
      slow.failed = false
      slow.failure = undefined
    }
    return true
  }

  propertyHas(subject: object, key: PropertyKey): boolean {
    const name: PropertyKey = typeof key === "string" || typeof key === "symbol" ? key : propertyKeyString(key)
    const obj = this.#obj
    if (obj === subject) {
      if (this.#hk0 === name) return this.#hv0
      if (this.#hk1 === name) return this.#hv1
      if (this.#hk0 === undefined) {
        const value = key in subject
        if (this.#obj === subject && this.#hk0 === undefined) {
          this.#hk0 = name
          this.#hv0 = value
          return value
        }
        return this.#putHas(subject, name, value)
      }
      if (this.#hk1 === undefined) {
        const value = key in subject
        if (this.#obj === subject && this.#hk1 === undefined) {
          this.#hk1 = name
          this.#hv1 = value
          return value
        }
        return this.#putHas(subject, name, value)
      }
    } else if (obj === undefined) {
      const value = key in subject
      if (this.#obj === undefined) {
        this.#obj = subject
        this.#hk0 = name
        this.#hv0 = value
        return value
      }
      return this.#putHas(subject, name, value)
    }
    return this.#propertyHasSlow(subject, key, name)
  }

  get(subject: object, key: PropertyKey): unknown {
    const name: PropertyKey = typeof key === "string" || typeof key === "symbol" ? key : propertyKeyString(key)
    const obj = this.#obj
    if (obj === subject) {
      if (this.#gk0 === name) return this.#gv0
      if (this.#gk1 === name) return this.#gv1
      if (this.#gk0 === undefined) {
        const value = (subject as Record<PropertyKey, unknown>)[key]
        if (this.#obj === subject && this.#gk0 === undefined) {
          this.#gk0 = name
          this.#gv0 = value
          return value
        }
        return this.#putGet(subject, name, value)
      }
      if (this.#gk1 === undefined) {
        const value = (subject as Record<PropertyKey, unknown>)[key]
        if (this.#obj === subject && this.#gk1 === undefined) {
          this.#gk1 = name
          this.#gv1 = value
          return value
        }
        return this.#putGet(subject, name, value)
      }
    } else if (obj === undefined) {
      const value = (subject as Record<PropertyKey, unknown>)[key]
      if (this.#obj === undefined) {
        this.#obj = subject
        this.#gk0 = name
        this.#gv0 = value
        return value
      }
      return this.#putGet(subject, name, value)
    }
    return this.#getSlow(subject, key, name)
  }

  iterable<S>(subject: S): subject is S & Iterable<Item<S>> {
    const slow = this.#ensureSlow()
    let records = slow.records
    if (records !== undefined && mapHas(records, subject)) return mapGet(records, subject) !== false
    if (records === undefined) {
      records = new PropertyCacheMap<unknown, RecordState | false>()
      slow.records = records
    }
    if (subject === null || subject === undefined) { mapSet(records, subject, false); return false }
    const method = (subject as { readonly [Symbol.iterator]?: unknown })[Symbol.iterator]
    if (typeof method !== "function") { mapSet(records, subject, false); return false }
    const iterator = reflectApply(method, subject, emptyArgs)
    if (!object(iterator)) throw new TypeError("Iterator is not an object")
    const next = (iterator as { readonly next?: unknown }).next
    mapSet(records, subject, { iterator, next, values: [], done: false })
    return true
  }

  has(subject: unknown, index: number): boolean { return pullEntry(this.#record(subject), index) }

  at<S, I extends number>(subject: S, index: I): ItemAt<IterableSubject<S>, I> {
    return this.#record(subject).values[index] as ItemAt<IterableSubject<S>, I>
  }

  end(subject: unknown, index: number): boolean { return !pullEntry(this.#record(subject), index) }

  rest<S, I extends number>(subject: S, index: I): Rest<S, I> {
    const entry = this.#record(subject)
    while (pullEntry(entry, entry.values.length)) {}
    return entry.values.slice(index) as Rest<S, I>
  }

  threw(error: unknown): void {
    const slow = this.#ensureSlow()
    slow.failed = true
    slow.failure = error
  }

  finish(): void {
    const slow = this.#slow
    if (slow === undefined) return
    const failed = slow.failed
    const failure = slow.failure
    slow.failed = false
    slow.failure = undefined
    const records = slow.records
    if (records === undefined) {
      if (failed) throw failure
      return
    }
    let errors: unknown[] | undefined = failed ? [failure] : undefined
    for (const entry of mapValues(records) as Iterable<RecordState | false>) {
      if (!entry || entry.done) continue
      entry.done = true
      try {
        const close = (entry.iterator as { readonly return?: unknown }).return
        if (close === undefined || close === null) continue
        const result = reflectApply(close as Function, entry.iterator, emptyArgs)
        if (!object(result)) throw new TypeError("Iterator return result is not an object")
      } catch (error) {
        if (errors === undefined) errors = [error]
        else errors.push(error)
      }
    }
    if (errors !== undefined) {
      if (errors.length > 1) throw new AggregateError(errors)
      throw errors[0]
    }
  }
}

/** Compiler ABI: one instance per match expression or is test. */
export function $matchCache(): {
  start(): true
  propertyHas(subject: object, key: PropertyKey): boolean
  get(subject: object, key: PropertyKey): unknown
  iterable<S>(subject: S): subject is S & Iterable<Item<S>>
  has(subject: unknown, index: number): boolean
  at<S, I extends number>(subject: S, index: I): ItemAt<IterableSubject<S>, I>
  end(subject: unknown, index: number): boolean
  rest<S, I extends number>(subject: S, index: I): Rest<S, I>
  threw(error: unknown): void
  finish(): void
} {
  return new MatchCacheImpl()
}
