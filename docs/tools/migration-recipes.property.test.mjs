// Property test for the shell recipes on the migration pages
// (docs/user/migrations/*.md). The Foldkit page's "Reproduce" block once
// staged its tarballs in fixed paths: `rm -rf /tmp/c` deleted whatever a
// reader kept there, and `/tmp/n/package.json` was overwritten.
//
// Each run takes one `sh` block from a page as the page prints it, generates
// what the reader already has in the temporary directory, the home directory
// and beside the directory they start in (biased to the paths the block
// names), and runs the block in a sandbox: `/tmp`, TMPDIR and HOME are
// sandbox directories, and git, npm and the other tools are stubs. Afterwards
// every file of the reader's is byte for byte as it was, and anything new in
// the temporary or home directory is inside a directory the block got from
// `mktemp -d`.
//
// The first property holds the sandbox itself to that, on generated recipes,
// so the second one means something on a tree with few pages or none.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { marked } from "marked"
import { checkProperty } from "../../scripts/testing/property.mjs"

const require = createRequire(new URL("../../packages/runtime/package.json", import.meta.url))
const fc = require("fast-check")
const env = { ...process.env, FC_SEED: process.env.FC_SEED ?? "20261130" }
const command = "node --test docs/tools/migration-recipes.property.test.mjs"
const pages = fileURLToPath(new URL("../user/migrations/", import.meta.url))

/** Every `sh` block of a Markdown text, as printed. */
export function shellBlocks(markdown) {
  const blocks = []
  marked.walkTokens(marked.lexer(markdown), token => {
    if (token.type === "code" && ["sh", "bash", "shell"].includes((token.lang ?? "").trim())) blocks.push(token.text + "\n")
  })
  return blocks
}

// Tools a recipe may really run; everything else it names must be a stub below.
const real = ["sh", "mkdir", "cp", "mv", "cat", "echo", "printf", "sed", "sort", "cut", "uniq", "grep", "awk", "wc", "diff", "dirname", "basename", "touch", "ln", "true", "false", "test", "[", "env", "tr", "head", "tail", "ls", "pwd", "chmod"]
const find = tool => ["/usr/bin", "/bin"].map(directory => join(directory, tool)).find(existsSync)
const stubs = {
  // A clone is a skeleton with the files the recipes copy, build and pack.
  git: `case " $* " in *" clone "*) ;; *) exit 0;; esac
for last; do :; done
d=\${last##*/}; d=\${d%.git}
mkdir -p "$d/experiments" "$d/packages/runtime" "$d/packages/vite" "$d/packages/unplugin" "$d/packages/compiler/native" "$d/scripts" "$d/typescript/built/local"
echo 'exit 0' > "$d/scripts/build-vibelang.sh"
printf '#!/bin/sh\\nexit 0\\n' > "$d/typescript/built/local/tsc"; chmod +x "$d/typescript/built/local/tsc"
for f in vibelang dprint-plugin-vibelang-linux-x86_64.zip; do echo planted > "$d/packages/compiler/native/$f"; done`,
  // `npm pack --pack-destination <dir>` leaves one tarball there, named for the package directory.
  npm: `while [ $# -gt 0 ]; do [ "$1" = --pack-destination ] && echo tarball > "$2/\${PWD##*/}.tgz"; shift; done`,
  // `tar xzf <archive> -C <dir>` unpacks a package directory.
  tar: `while [ $# -gt 0 ]; do [ "$1" = -C ] && mkdir -p "$2/package" && echo '{"files":[]}' > "$2/package/package.json"; shift; done`,
  // A directory from mktemp is the recipe's own: it is logged, and may be filled and removed.
  mktemp: `d=$(${find("mktemp")} "$@") || exit; echo "$d" >> "$RECIPE_MKTEMP"; echo "$d"`,
  // rm removes only inside the sandbox, whatever the recipe computes.
  rm: `for a; do case $a in -*) continue;; esac
p=$(cd "$(dirname "$a")" 2>/dev/null && pwd -P) || continue
case $p/ in "$RECIPE_SANDBOX"/*) ;; *) echo "rm outside the sandbox: $a" >&2; exit 97;; esac; done
exec ${find("rm")} "$@"`,
  jj: 'exec git "$@"', node: "exit 0", bun: "exit 0", pnpm: "exit 0", npx: "exit 0", go: "exit 0"
}

/** A directory to use as the whole PATH: the real tools above and the stubs. */
function toolbox() {
  const bin = mkdtempSync(join(tmpdir(), "migration-recipes-bin-"))
  for (const tool of real) if (find(tool)) symlinkSync(find(tool), join(bin, tool))
  for (const [tool, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, tool), "#!/bin/sh\n" + body + "\n")
    chmodSync(join(bin, tool), 0o755)
  }
  return bin
}

function tree(root, directory = "") {
  const files = new Map()
  if (!existsSync(join(root, directory))) return files
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = directory ? directory + "/" + entry.name : entry.name
    if (entry.isDirectory()) { files.set(path + "/", ""); for (const [inner, content] of tree(root, path)) files.set(inner, content) }
    else files.set(path, entry.isFile() ? readFileSync(join(root, path), "latin1") : "")
  }
  return files
}

const unstubbed = new Set()
const shared = /(?<![\w.$/-])\/tmp(?![\w.-])/g
// An absolute path the sandbox does not stand in for: the block is not run.
const absolute = /(?:^|[\s="'(:])(\/[A-Za-z0-9_.][^\s"')]*)/m

/** The fixed paths a block names under /tmp and the home directory, relative to each. */
export function namedPaths(block) {
  const under = pattern => [...block.matchAll(pattern)].map(match => match[1].replace(/\/+$/, "")).filter(Boolean)
  return { tmp: under(/(?<![\w.$/-])\/tmp\/([\w.\/-]+)/g), home: under(/(?:\$HOME|\$\{HOME\}|~)\/([\w.\/-]+)/g) }
}

/**
 * Runs a block in a new sandbox that already holds the reader's files, and
 * returns what it did that a reader would mind (nothing, for a safe recipe).
 * @param {string} bin a toolbox()
 * @param {string} block the shell text
 * @param {{ where: "tmp" | "home" | "beside", path: string, bytes: string }[]} reader
 */
export function runRecipe(bin, block, reader) {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "migration-recipes-")))
  try {
    const places = { tmp: join(sandbox, "tmp"), home: join(sandbox, "home"), beside: join(sandbox, "work/reader") }
    const start = join(places.beside, "start")
    for (const directory of [...Object.values(places), start]) mkdirSync(directory, { recursive: true })
    for (const { where, path, bytes } of reader) {
      const target = join(places[where], path)
      // Two generated entries can disagree on whether a name is a file; the first one stands.
      try { mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, bytes, { flag: "wx" }) } catch { continue }
    }
    const before = tree(sandbox)
    const mapped = block.replace(shared, places.tmp)
    const literal = absolute.exec(block.replace(shared, "<tmp>"))
    if (literal) return [`names the absolute path ${literal[1]}; stage in a directory from mktemp -d`]
    writeFileSync(join(sandbox, "recipe.sh"), mapped)
    const log = join(sandbox, "mktemp.log")
    const run = spawnSync(find("sh"), ["-u", join(sandbox, "recipe.sh")], {
      cwd: start, encoding: "utf8", timeout: 30_000,
      env: { PATH: bin, HOME: places.home, TMPDIR: places.tmp, RECIPE_MKTEMP: log, RECIPE_SANDBOX: sandbox }
    })
    const problems = []
    // A recipe that stops at a tool without a stub is checked only up to there; say so, without failing.
    const missing = run.stderr.split("\n").find(line => /not found/.test(line))
    if (missing && !unstubbed.has(block)) { unstubbed.add(block); process.stderr.write(`migration recipes: a block runs a tool this test has no stub for, and is checked up to it: ${missing.replace(sandbox, "")}\n`) }
    if (/rm outside the sandbox/.test(run.stderr)) problems.push(run.stderr.trim().split("\n").find(line => line.includes("rm outside the sandbox")))
    const own = [start, ...(existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []), log, join(sandbox, "recipe.sh")]
    const owned = path => own.some(directory => join(sandbox, path) === directory || join(sandbox, path).startsWith(directory + "/"))
    const shown = path => path.replace(/^tmp\//, "/tmp/").replace(/^home\//, "~/").replace(/^work\/reader\//, "../")
    const after = tree(sandbox)
    for (const [path, content] of before) {
      if (owned(path) || after.get(path) === content) continue
      problems.push(`${after.has(path) ? "overwrites" : "removes"} the reader's ${shown(path)}`)
    }
    // Stubs do not build what a recipe later enters, so only the shared places are held to this.
    for (const path of after.keys()) if (/^(?:tmp|home)\//.test(path) && !before.has(path) && !owned(path)) problems.push(`leaves ${shown(path)} outside a mktemp -d directory`)
    return problems
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
}

const bytes = fc.string({ minLength: 1, maxLength: 20 })
/** What a reader already has: files at the paths the block names, or inside them, and at a few ordinary names. */
const readerFiles = block => {
  const named = namedPaths(block)
  const ordinary = ["c", "n", "stage", "notes.txt", "vibelang", "foldkit", "package.json"]
  const at = (where, paths) => fc.record({
    where: fc.constant(where),
    path: fc.tuple(fc.constantFrom(...paths), fc.constantFrom("", "/keep.txt", "/package/package.json")).map(([path, inside]) => path + inside),
    bytes
  })
  return fc.array(fc.oneof(
    { weight: 3, arbitrary: at("tmp", [...named.tmp, ...ordinary]) },
    { weight: 1, arbitrary: at("home", [...named.home, ...ordinary]) },
    { weight: 1, arbitrary: at("beside", ordinary) }
  ), { maxLength: 6 })
}

// A recipe in the shape of the Foldkit one: unpack a tarball into a staging
// directory, repack it, and pack a second package built from scratch.
const staging = fc.constantFrom(
  { expression: "$(mktemp -d)", safe: true }, { expression: "/tmp", safe: false }, { expression: "/tmp/stage", safe: false },
  { expression: "${TMPDIR:-/tmp}", safe: false }, { expression: "$HOME/.stage", safe: false }
)
const recipe = fc.record({ staging, strict: fc.boolean(), clear: fc.boolean(), cleanup: fc.boolean(), name: fc.constantFrom("c", "n", "stage") }).map(
  ({ staging, strict, clear, cleanup, name }) => ({
    safe: staging.safe,
    // A reader's file exactly where the recipe wants its staging directory would stop every write.
    blocks: file => (file.where === "tmp" && file.path === "stage") || (file.where === "home" && file.path === ".stage"),
    block: [
      ...(strict ? ["set -eu"] : []),
      "git clone https://example.invalid/planted/vibelang",
      "mkdir -p out",
      `S=${staging.expression}`,
      "(cd vibelang/packages/compiler && npm pack --pack-destination \"$S\")",
      ...(clear ? [`rm -rf "$S/${name}"`] : []),
      `mkdir -p "$S/${name}/bin"`,
      `tar xzf "$S/compiler.tgz" -C "$S/${name}"`,
      `echo '{"name":"planted"}' > "$S/${name}/package.json"`,
      `(cd "$S/${name}" && npm pack --pack-destination "$OLDPWD/out")`,
      ...(cleanup && staging.safe ? ['rm -rf "$S"'] : [])
    ].join("\n") + "\n"
  })
)

test("the sandbox passes a recipe that stages in mktemp -d and catches one that stages in a fixed path", { timeout: 120_000 }, async () => {
  const bin = toolbox()
  try {
    await checkProperty(fc, {
      name: "RecipeSandboxSeparatesPrivateFromSharedStaging",
      rule: "A recipe that stages under a directory from mktemp -d touches nothing of the reader's; one that stages in /tmp, TMPDIR or the home directory is reported.",
      command, env, numRuns: 200,
      arbitrary: recipe.chain(({ block, safe, blocks }) => readerFiles(block).map(reader => ({ block, safe, reader: reader.filter(file => !blocks(file)) }))),
      check({ block, safe, reader }) {
        const problems = runRecipe(bin, block, reader)
        if (safe) assert.deepEqual(problems, [])
        else assert.notDeepEqual(problems, [], "a fixed staging path is reported:\n" + block)
      }
    })
  } finally {
    rmSync(bin, { recursive: true, force: true })
  }
})

test("the migration pages' shell recipes leave a reader's files alone", { timeout: 120_000 }, async () => {
  const blocks = (existsSync(pages) ? readdirSync(pages).filter(file => file.endsWith(".md")).sort() : [])
    .flatMap(file => shellBlocks(readFileSync(join(pages, file), "utf8")).map((block, index) => ({ page: `docs/user/migrations/${file}`, index, block })))
  process.stderr.write(`migration recipes: ${blocks.length} sh blocks under docs/user/migrations\n`)
  if (blocks.length === 0) return
  const bin = toolbox()
  try {
    await checkProperty(fc, {
      name: "MigrationRecipesKeepReaderFiles",
      rule: "A migration page's sh block removes and overwrites nothing a reader already has in /tmp, TMPDIR, the home directory or beside the start directory, and leaves new files in /tmp, TMPDIR and the home directory only under mktemp -d.",
      command, env, numRuns: Math.max(200, 50 * blocks.length),
      arbitrary: fc.constantFrom(...blocks).chain(chosen => readerFiles(chosen.block).map(reader => ({ ...chosen, reader }))),
      check({ page, index, block, reader }) {
        assert.deepEqual(runRecipe(bin, block, reader), [], `${page}, sh block ${index + 1}`)
      }
    })
  } finally {
    rmSync(bin, { recursive: true, force: true })
  }
})
