// The 30 reference pairs of benchmark-30/v1 and the arithmetic over their token
// counts. count.mjs and docs/tools/reference-tokens.test.mjs both measure through
// this module, each with its own install of the pinned tokenizer.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { BENCHMARK_VERSION, CATEGORIES, TASKS } from "../../../../.smithers/evals/agent-evals/benchmark-30/index.mjs"

export const TOKENIZER = { package: "js-tiktoken", version: "1.0.21", encoding: "o200k_base" }

// Every file a pair's text comes from, as repository paths.
export const SOURCES = [
  ".smithers/evals/agent-evals/benchmark-30/index.mjs",
  ".smithers/evals/agent-evals/benchmark-30/categories/01-typed-errors.mjs",
  ".smithers/evals/agent-evals/benchmark-30/categories/02-services-layers.mjs",
  ".smithers/evals/agent-evals/benchmark-30/categories/03-structured-concurrency.mjs",
  ".smithers/evals/agent-evals/benchmark-30/categories/04-resources-streams.mjs",
  ".smithers/evals/agent-evals/benchmark-30/categories/05-platform-boundaries.mjs",
  ".smithers/evals/agent-evals/benchmark-30/categories/06-effect-ui.mjs",
]

const repository = new URL("../../../../", import.meta.url)

// tokenizer returns the counting function of the pinned tokenizer installed
// for the module at `from`. It refuses any other version.
export function tokenizer(from) {
  const require = createRequire(from)
  const manifest = join(dirname(require.resolve(TOKENIZER.package)), "../package.json")
  const version = JSON.parse(readFileSync(manifest, "utf8")).version
  if (version !== TOKENIZER.version) {
    throw new Error(`reference-tokens: found ${TOKENIZER.package} ${version}; the counts are pinned to ${TOKENIZER.version}`)
  }
  const encoder = require(TOKENIZER.package).getEncoding(TOKENIZER.encoding)
  // Exact text, nothing stripped. Special-token strings count as ordinary text.
  return (text) => encoder.encode(text, [], []).length
}

// measure counts both programs of every reference pair. `count` maps text to tokens.
export function measure(count) {
  const pairs = TASKS.map((task) => ({
    id: task.id,
    category: task.category,
    effect: count(task.effectTs),
    vibe: count(task.vibe),
  }))
  const sum = (list, side) => list.reduce((total, pair) => total + pair[side], 0)
  const characters = (side) => TASKS.reduce((total, task) => total + task[side].length, 0)
  return {
    benchmark: BENCHMARK_VERSION,
    tokenizer: TOKENIZER,
    sources: SOURCES.map((path) => ({
      path,
      sha256: createHash("sha256").update(readFileSync(new URL(path, repository))).digest("hex"),
    })),
    pairs,
    categories: CATEGORIES.map(({ id, label }) => {
      const members = pairs.filter((pair) => pair.category === id)
      return { id, label, pairs: members.length, effect: sum(members, "effect"), vibe: sum(members, "vibe") }
    }),
    total: {
      pairs: pairs.length,
      effect: sum(pairs, "effect"),
      vibe: sum(pairs, "vibe"),
      effectCharacters: characters("effectTs"),
      vibeCharacters: characters("vibe"),
    },
  }
}

const number = (value) => value.toLocaleString("en-US")
const saving = (effect, vibe) => 100 * (1 - vibe / effect)
const percent = (value) => `${value.toFixed(1)}%`

export const tableHeader = [
  "| Category | Reference pairs | Effect TypeScript | VibeLang | Saved |",
  "| --- | ---: | ---: | ---: | ---: |",
]

// The docs table rows for a results file: one per category, then the total.
export const tableRows = (results) => [
  ...results.categories.map(
    (row) => `| ${row.label} | ${row.pairs} | ${number(row.effect)} | ${number(row.vibe)} | ${percent(saving(row.effect, row.vibe))} |`,
  ),
  `| **All ${results.total.pairs} reference pairs** | **${results.total.pairs}** | **${number(results.total.effect)}** | **${number(results.total.vibe)}** | **${percent(saving(results.total.effect, results.total.vibe))}** |`,
]

// The sentences the docs page states about a results file.
export function statements(results) {
  const { total, pairs } = results
  const savings = pairs.map((pair) => saving(pair.effect, pair.vibe)).sort((a, b) => a - b)
  const middle = savings.length / 2
  const median = savings.length % 2 ? savings[Math.floor(middle)] : (savings[middle - 1] + savings[middle]) / 2
  const shorter = pairs.filter((pair) => pair.vibe < pair.effect).length
  const longer = pairs.filter((pair) => pair.vibe > pair.effect).length
  const sizes = pairs.map((pair) => pair.effect)
  return [
    `Across the ${total.pairs} reference pairs, the VibeLang programs take ${number(total.vibe)} tokens and the Effect TypeScript programs take ${number(total.effect)}: ${percent(saving(total.effect, total.vibe))} fewer in total.`,
    shorter === total.pairs
      ? `VibeLang is shorter in all ${total.pairs} reference pairs.`
      : `VibeLang is shorter in ${shorter} of ${total.pairs} reference pairs and longer in ${longer}.`,
    `The saving in one reference pair runs from ${percent(savings[0])} to ${percent(savings.at(-1))}, with a median of ${percent(median)}.`,
    `In characters, the totals are ${number(total.vibeCharacters)} and ${number(total.effectCharacters)}: ${percent(saving(total.effectCharacters, total.vibeCharacters))} fewer.`,
    `The Effect TypeScript programs run from ${number(Math.min(...sizes))} to ${number(Math.max(...sizes))} tokens each.`,
  ]
}
