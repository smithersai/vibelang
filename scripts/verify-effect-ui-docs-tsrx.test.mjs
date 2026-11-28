import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const docsDataPath = join(root, "site/src/data/effect-ui-docs.ts")
const docsComponentPath = join(root, "site/src/components/EffectUiDocsCompare.tsx")
const docsPagePath = join(root, "site/src/pages/effect-ui-docs.mdx")

function findCompilerBin() {
  const candidates = [
    join(root, "typescript/built/local/tsc"),
    join(root, "typescript/tsc/built/local/tsgo"),
    join(root, "typescript/tsc/built/local/vibelang"),
    join(root, "packages/compiler/bin/vibelang"),
  ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return null
}

function extractChapters(source) {
  const chapters = []
  const idRe = /\n  \{\n    id:\s*"([^"]+)"/g
  let m
  while ((m = idRe.exec(source))) {
    chapters.push(m[1])
  }
  return chapters
}

test("Effect UI docs comparison dataset covers all 10 official chapters with TSRX + TS parity", () => {
  assert.ok(existsSync(docsDataPath), "site/src/data/effect-ui-docs.ts must exist")
  assert.ok(existsSync(docsComponentPath), "site/src/components/EffectUiDocsCompare.tsx must exist")
  assert.ok(existsSync(docsPagePath), "site/src/pages/effect-ui-docs.mdx must exist")

  const source = readFileSync(docsDataPath, "utf8")
  const chapters = extractChapters(source)
  assert.equal(chapters.length, 10, `expected 10 rewritten official chapters, found ${chapters.length}`)

  // Ensure every chapter has both tsCode and vibeCode and key TSRX forms are exercised.
  const tsCount = (source.match(/tsCode:\s*`/g) || []).length
  const vibeCount = (source.match(/vibeCode:\s*`/g) || []).length
  assert.equal(tsCount, 10, "every chapter must have tsCode")
  assert.equal(vibeCount, 10, "every chapter must have vibeCode")
  assert.ok(source.includes("@{"), "rewritten docs must use TSRX @{ ... } containers")
  assert.ok(source.includes("@if"), "rewritten docs must showcase TSRX @if")
  assert.ok(source.includes("@for"), "rewritten docs must showcase TSRX @for")
  assert.ok(source.includes("@switch"), "rewritten docs must showcase TSRX @switch")
  assert.ok(source.includes("<dialog.trigger>"), "rewritten docs must showcase <dialog.trigger> tag safety")
  assert.ok(source.includes("keepAlive"), "rewritten docs must showcase h.keepAlive literal key safety")
  assert.ok(source.includes("OpenTui"), "rewritten docs must showcase OpenTui host vocabulary")
})

test("All rewritten Effect UI docs TSRX chapters parse cleanly with zero syntax diagnostics", (t) => {
  const bin = findCompilerBin()
  if (!bin) {
    t.skip("vibelang compiler binary not built in this checkout")
    return
  }

  const source = readFileSync(docsDataPath, "utf8")
  const blockRe = /\n  \{\n    id:\s*"([^"]+)"[\s\S]*?\n    vibeCode:\s*`([\s\S]*?)`\s*,?\n  \}/g
  const dir = mkdtempSync(join(tmpdir(), "vip76-docs-parse-"))
  try {
    let checked = 0
    let match
    while ((match = blockRe.exec(source))) {
      const [, id, rawCode] = match
      const code = rawCode.replace(/\\`/g, "`").replace(/\\\$\{/g, "${")
      const file = join(dir, `${id}.vibex`)
      writeFileSync(file, code)
      const res = spawnSync(bin, ["--noEmit", "--jsx", "preserve", file], {
        encoding: "utf8",
      })
      const output = `${res.stdout}\n${res.stderr}`
      // Check specifically for syntax errors (TS1xxx) and VIP-76 parser errors (EK76xx).
      const syntaxErrors = output
        .split("\n")
        .filter((line) => /error (TS1\d{3}|EK76\d{2}):/.test(line))
      assert.deepEqual(
        syntaxErrors,
        [],
        `Chapter ${id} had syntax/TSRX errors:\n${syntaxErrors.join("\n")}`
      )
      checked++
    }
    assert.equal(checked, 10, `expected to parse all 10 chapters, parsed ${checked}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Real @effect/ui + @effect/ui-kit TSRX .vibex component typechecks identically under strict + exactOptionalPropertyTypes", (t) => {
  const bin = findCompilerBin()
  const exampleDir = join(root, "examples/effect-ui-uploads")
  if (!bin || !existsSync(join(exampleDir, "node_modules/@effect/ui"))) {
    t.skip("requires built vibelang compiler and installed examples/effect-ui-uploads/node_modules/@effect/ui")
    return
  }

  const dir = mkdtempSync(join(exampleDir, ".vip76-real-check-"))
  try {
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "Bundler",
            lib: ["ES2022", "DOM", "DOM.Iterable"],
            strict: true,
            exactOptionalPropertyTypes: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ["./*.vibex"],
        },
        null,
        2
      )
    )

    // 1. Valid real @effect/ui + @effect/ui-kit TSRX component
    writeFileSync(
      join(dir, "valid.vibex"),
      `import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Dialog } from "@effect/ui-kit"
import { Schema } from "effect"

schema Item {
  readonly id: string
  readonly label: string
}

schema Model {
  readonly open: boolean
  readonly items: ReadonlyArray<Item>
}

const Msg = UiSchema.TaggedEnum({
  Toggle: {},
  Select: { id: Schema.String }
})

export const RealTsrxApp = Html.component({
  name: "RealTsrxApp",
  model: Model,
  message: Msg
}).make({
  init: () => ({ open: false, items: [{ id: "1", label: "Alpha" }] }),
  update: {
    Toggle: ($) => $.evolve({ open: !$.model.open }),
    Select: ($) => $.model
  },
  view: (h, model) => @{
    const count = String(model.items.length)
    <main class="shell">
      <h1>Items ({count})</h1>
      <button on:click={Msg.Toggle()}>Toggle</button>
      @if (model.open) {
        <ul>
          @for (const item of model.items; key item.id) {
            <li on:click={Msg.Select({ id: item.id })}>{item.label}</li>
          } @empty {
            <li>Empty</li>
          }
        </ul>
      }
      <Dialog
        key="confirm"
        props={{ open: model.open }}
        onEmit={{
          RequestedOpen: () => Msg.Toggle(),
          RequestedClose: () => Msg.Toggle(),
          Settled: () => undefined
        }}
        view={(dialog) => (
          <dialog.trigger>
            <button type="button">Open</button>
          </dialog.trigger>
        )}
      />
    </main>
  }
})
`
    )

    const okRes = spawnSync(bin, ["-p", join(dir, "tsconfig.json"), "--noEmit"], {
      encoding: "utf8",
    })
    assert.equal(okRes.status, 0, `valid.vibex failed:\n${okRes.stdout}\n${okRes.stderr}`)

    // 2. Negative check: <dialog.trigger><div /></dialog.trigger> must be rejected!
    writeFileSync(
      join(dir, "bad_trigger.vibex"),
      `import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Dialog } from "@effect/ui-kit"
import { Schema } from "effect"

const Msg = UiSchema.TaggedEnum({ Toggle: {} })

export const BadDialog = Html.component({
  name: "BadDialog",
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Msg
}).make({
  init: () => ({ open: false }),
  update: { Toggle: ($) => $.model },
  view: (h, model) => @{
    <Dialog
      key="confirm"
      props={{ open: model.open }}
      onEmit={{
        RequestedOpen: () => Msg.Toggle(),
        RequestedClose: () => Msg.Toggle(),
        Settled: () => undefined
      }}
      view={(dialog) => (
        <dialog.trigger>
          <div>Not a button</div>
        </dialog.trigger>
      )}
    />
  }
})
`
    )
    const badRes = spawnSync(bin, ["-p", join(dir, "tsconfig.json"), "--noEmit"], {
      encoding: "utf8",
    })
    assert.notEqual(badRes.status, 0, "bad_trigger.vibex MUST fail typechecking")
    assert.match(
      `${badRes.stdout}\n${badRes.stderr}`,
      /TS(2345|2379|2769)/,
      `expected type error for <dialog.trigger><div/></dialog.trigger>, got:\n${badRes.stdout}\n${badRes.stderr}`
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
