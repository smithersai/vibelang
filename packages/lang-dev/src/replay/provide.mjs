// The driver layer that replays or records a language's `run.effects` services (design 13.4). Pure.
import { dirname, join, relative, resolve, sep } from "node:path"

/** Where `vibe-lang run` writes the driver of `file`; its imports are relative to this directory. */
export const driverDir = (loaded, file) => dirname(join(loaded.root, ".vibelang", "run", `${relative(loaded.root, resolve(loaded.root, file))}.run.vibe`))
const from = (dir, path, r = relative(dir, path).split(sep).join("/")) => (r.startsWith(".") ? r : `./${r}`)
export const effectsOf = (loaded) => (loaded.language.definition.run?.effects ?? []).map((e) => (typeof e === "string" ? { service: e } : e))

/** The argument of `run.provide(...)`, from the flags, as `vibe-lang run` builds it. */
export function provideArgument(run, flags = {}) {
  const set = Object.entries(run.provideOptions ?? {}).filter(([, o]) => flags[o.flag] !== undefined)
  return set.length ? `{ ${set.map(([k, o]) => `${k}: ${JSON.stringify(o.negate ? !flags[o.flag] : flags[o.flag])}`).join(", ")} }` : "{}"
}

export function replayProvide(loaded, options) {
  const run = loaded.language.definition.run ?? {}, rt = loaded.language.definition.runtime, effects = effectsOf(loaded)
  if (!effects.length) throw new TypeError(`${loaded.language.name} declares no run.effects services to replay`)
  if (options.record && !run.provide) throw new TypeError("recording needs run.provide: the live layer a miss calls")
  const dir = driverDir(loaded, options.file ?? "examples/replay"), fixture = resolve(loaded.root, options.fixture)
  const runtime = rt.dev && loaded.manifest?.name === rt.module ? from(dir, resolve(loaded.root, rt.dev)) : rt.module
  const live = run.provide && `__rpLive(${provideArgument(run, options.flags)})`
  const names = [...(live ? [`${run.provide} as __rpLive`] : []), ...effects.flatMap((e, i) => [`${e.service} as __rp${i}`, ...(e.schema ? [`${e.schema} as __rpSchema${i}`] : [])])]
  const services = effects.map((e, i) => {
    const schema = e.schema ? `schema: __rpSchema${i}` : ""
    return options.record ? `__rpTest.recordService(__rp${i}, { live: ${live}${schema && `, ${schema}`} })` : `__rpTest.replayService(__rp${i}${schema && `, { ${schema} }`})`
  })
  const journal = options.record
    ? `Layer.provide(__rpTest.serviceJournal(${JSON.stringify(fixture)})), Layer.provide(__rpFs.layer)`
    : "Layer.provide(__rpTest.serviceFixture(__rpFixture as unknown as __rpTest.ServiceFixture))"
  const replays = `Layer.mergeAll(${services.join(", ")}).pipe(${journal})`
  return {
    imports: [
      'import { Test as __rpTest } from "vibelang-runtime/experimental"',
      `import { ${names.join(", ")} } from ${JSON.stringify(runtime)}`,
      options.record ? 'import * as __rpFs from "@effect/platform-node/NodeFileSystem"' : `import __rpFixture from ${JSON.stringify(from(dir, fixture))} with { type: "json" }`,
    ],
    // The language's layer provides everything else; the replayed or recorded services, merged last, win.
    layer: live ? `Layer.merge(${live}, ${replays})` : replays,
  }
}
