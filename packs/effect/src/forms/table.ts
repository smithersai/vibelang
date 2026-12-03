// The forms table (vibelangmapper forms.go): for each callee the pinned declarations of effect, @effect/* and
// vibelang-runtime export, the forms each parameter position accepts, with aliases, value exports and method
// receivers. It is read lazily from packs/effect/data/forms.json (tools/forms-data.mjs generates it from the Go
// mapper's forms_table.jsonl), the first time a resolver asks, so a file that never needs it never loads it.
import { readFileSync } from "node:fs"

/** The set of forms a parameter position accepts: P (an Effect value), E (an Effect function), F (a plain function). */
export const ClassProgram = 1, ClassEffectFn = 2, ClassPlainFn = 4
export type Class = number

export interface PathStep {
  element: boolean
  property: string
}

export interface Param {
  top: Class
  elem: Class
  props?: ReadonlyMap<string, Class>
  anyProp: Class
}

export interface Signature {
  min: number
  max: number
  rest: boolean
  params: readonly Param[]
  dataFirst: boolean
  dataLast: boolean
  self: boolean
  /** The module whose type the signature returns, when its values have methods. */
  result: string
  /** For an Effect result, the module of its success type. */
  runs: string
}

export interface MethodReceiver {
  receiver: string
  sigs: readonly Signature[]
  self: boolean
}

export const EMPTY_PARAM: Param = { top: 0, elem: 0, anyProp: 0 }

export function parseClass(text: string | undefined): Class {
  let c = 0
  for (const ch of text ?? "") c |= ch === "P" ? ClassProgram : ch === "E" ? ClassEffectFn : ch === "F" ? ClassPlainFn : 0
  return c
}

export const accepts = (s: Signature, argc: number): boolean => argc >= s.min && (s.rest || argc <= s.max)

/** What s's parameter for argument i accepts; a rest parameter answers from its position on. */
export function paramOf(s: Signature, i: number): Param {
  if (s.rest && i >= s.max - 1) i = s.max - 1
  return i >= 0 && i < s.params.length ? s.params[i] : EMPTY_PARAM
}

/** The class at the steps below an argument: the argument, then an element or a property. */
export function classAtPath(p: Param, steps: readonly PathStep[]): Class {
  if (steps.length === 0) return p.top
  if (steps.length === 1) {
    if (steps[0].element) return p.elem
    return p.props?.get(steps[0].property) ?? p.anyProp
  }
  return 0
}

type RawParam = string | { t?: string; e?: string; p?: Record<string, string>; a?: string }
interface RawSignature { n: string; p?: RawParam[]; df?: number; dl?: number; sf?: number; r?: string; ra?: string }
interface RawTable {
  builtins: Record<string, string>
  methodModules: string[]
  sigs: RawSignature[][]
  keys: Record<string, Record<string, number>>
  aliases: Record<string, string>
  values: Record<string, Record<string, string>>
}

function decodeSignature(raw: RawSignature): Signature {
  let n = raw.n
  const rest = n.endsWith("+")
  if (rest) n = n.slice(0, -1)
  const [lo, hi] = n.split("-")
  const params = (raw.p ?? []).map((p): Param => {
    if (typeof p === "string") return { top: parseClass(p), elem: 0, anyProp: 0 }
    const props = p.p ? new Map(Object.entries(p.p).map(([k, v]) => [k, parseClass(v)])) : undefined
    return { top: parseClass(p.t), elem: parseClass(p.e), props, anyProp: parseClass(p.a) }
  })
  return { min: Number(lo), max: Number(hi ?? lo), rest, params, dataFirst: !!raw.df, dataLast: !!raw.dl, self: !!raw.sf,
    result: raw.r ?? "", runs: raw.ra ?? "" }
}

const splitKey = (key: string): [string, string] => {
  const hash = key.indexOf("#")
  return hash < 0 ? [key, ""] : [key.slice(0, hash), key.slice(hash + 1)]
}

export class Table {
  private readonly raw: RawTable
  private readonly decoded = new Map<number, readonly Signature[]>()
  private methods: Map<string, MethodReceiver[]> | undefined

  constructor(raw: RawTable) { this.raw = raw }

  /** The failure class of a shipped JavaScript contract (builtin_contracts_generated.go), or "". */
  builtin(key: string): string { return Object.hasOwn(this.raw.builtins, key) ? this.raw.builtins[key] : "" }

  private entry(key: string): readonly Signature[] | undefined {
    const [module, path] = splitKey(key)
    const group = Object.hasOwn(this.raw.keys, module) ? this.raw.keys[module] : undefined
    if (!group || !Object.hasOwn(group, path)) return undefined
    const index = group[path]
    let sigs = this.decoded.get(index)
    if (!sigs) { sigs = this.raw.sigs[index].map(decodeSignature); this.decoded.set(index, sigs) }
    return sigs
  }

  /** The canonical key and signatures for callee, following aliases. */
  lookup(callee: string): { key: string; sigs: readonly Signature[] } | undefined {
    let key = callee
    for (let i = 0; i < 8; i++) {
      const sigs = this.entry(key)
      if (sigs) return { key, sigs }
      const next = this.resolveAlias(key)
      if (next === undefined || next === key) return undefined
      key = next
    }
    return undefined
  }

  /** The canonical key for callee after aliases, whether or not the table has an entry. */
  canonical(callee: string): string {
    let key = callee
    for (let i = 0; i < 8; i++) {
      const next = this.resolveAlias(key)
      if (next === undefined || next === key) return key
      key = next
    }
    return key
  }

  /** Rewrites the longest prefix of key that names an alias: module#a.b.c, module#a.b, module#a, then module. */
  private resolveAlias(key: string): string | undefined {
    const hash = key.indexOf("#")
    if (hash < 0) return undefined
    const module = key.slice(0, hash), path = key.slice(hash + 1)
    const parts = path === "" ? [] : path.split(".")
    for (let i = parts.length; i >= 0; i--) {
      const name = i > 0 ? module + "#" + parts.slice(0, i).join(".") : module
      if (!Object.hasOwn(this.raw.aliases, name)) continue
      const target = this.raw.aliases[name]
      const rest = parts.slice(i).join(".")
      if (!target.includes("#")) return target + "#" + rest
      return rest === "" ? target : target + "." + rest
    }
    return undefined
  }

  /** The module of the type of the value export callee names, after aliases, or "". */
  valueModule(callee: string): string {
    const get = (key: string): string | undefined => {
      const [module, path] = splitKey(key)
      const group = Object.hasOwn(this.raw.values, module) ? this.raw.values[module] : undefined
      return group && Object.hasOwn(group, path) ? group[path] : undefined
    }
    return get(callee) ?? get(this.canonical(callee)) ?? ""
  }

  /** The receivers that have a method name: own methods (method:R#name) and D152's self-first functions. */
  methodReceivers(name: string): readonly MethodReceiver[] {
    if (!this.methods) {
      const methods = new Map<string, MethodReceiver[]>()
      const add = (method: string, r: MethodReceiver): void => { methods.set(method, [...methods.get(method) ?? [], r]) }
      const own = new Set<string>()
      for (const [module, group] of Object.entries(this.raw.keys)) {
        if (!module.startsWith("method:")) continue
        for (const method of Object.keys(group)) {
          const receiver = module.slice("method:".length)
          own.add(receiver + "#" + method)
          add(method, { receiver, sigs: this.entry(module + "#" + method)!, self: false })
        }
      }
      const modules = new Set(this.raw.methodModules)
      for (const [module, group] of Object.entries(this.raw.keys)) {
        if (!modules.has(module)) continue
        for (const method of Object.keys(group)) {
          if (method.includes(".") || own.has(module + "#" + method)) continue
          const self = this.entry(module + "#" + method)!.filter(s => s.self)
          if (self.length) add(method, { receiver: module, sigs: self, self: true })
        }
      }
      for (const list of methods.values()) list.sort((a, b) => a.receiver < b.receiver ? -1 : a.receiver > b.receiver ? 1 : 0)
      this.methods = methods
    }
    return this.methods.get(name) ?? []
  }
}

let table: Table | undefined
let loads = 0

/** The forms table, read on first use. */
export function formsTable(): Table {
  if (!table) {
    loads++
    table = new Table(JSON.parse(readFileSync(new URL("../../data/forms.json", import.meta.url), "utf8")) as RawTable)
  }
  return table
}

/** How many times the data file was read (tests check it is lazy and read once). */
export const formsTableLoads = (): number => loads
