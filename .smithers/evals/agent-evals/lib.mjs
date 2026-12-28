import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import os from "node:os";
import path from "node:path";

const stripAnsi = (text) => String(text ?? "").replace(/\x1b\[[0-9;]*m/g, "");

export const DIAGNOSTIC_RE = /\.vibe[(:]\d+[,:]\d+\)?:? -? ?(?:error|warning) (?:TS|EK)\d+|LSP errors detected/g;

export function hashValue(value) {
  return createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
}

export function fileDigest(file) {
  return existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : null;
}

export function evalsDir(repo) {
  return process.env.AGENT_EVALS_FIXTURES_DIR
    ? path.resolve(process.env.AGENT_EVALS_FIXTURES_DIR)
    : path.join(repo, "scripts/agent-evals");
}

export function listTasks(repo) {
  const dir = path.join(evalsDir(repo), "tasks");
  return readdirSync(dir)
    .filter((name) => statSync(path.join(dir, name)).isDirectory())
    .sort();
}

export function readTask(repo, name) {
  const file = path.join(evalsDir(repo), "tasks", name, "task.json");
  return JSON.parse(readFileSync(file, "utf8"));
}

/** The native compiler that the published `vibelang` package installs for this host. */
export function publishedCompiler(nodeModules) {
  return path.join(nodeModules, `vibelang-${process.platform}-${process.arch}`, "bin/vibelang");
}

// The samples use 0.0.x syntax, so they run on the 0.0.x packages that
// .smithers/package.json pins. The compiler built from this repository is the
// modular one, which reads that syntax only through a plugin.
export function resolveToolchain(repo) {
  const nodeModules = path.join(repo, ".smithers/node_modules");
  const binary = process.env.VIBELANG_BINARY || process.env.VIBELANG || publishedCompiler(nodeModules);
  const runtimeDir = process.env.VIBELANG_RUNTIME || path.join(nodeModules, "vibelang-runtime");
  const needed = [
    binary,
    path.join(runtimeDir, "dist"),
    ...["vibelang", "vibelang-vite", "effect", "@effect/vitest", "vitest"].map((name) => path.join(nodeModules, name))
  ];
  const missing = needed.filter((file) => !existsSync(file));
  if (missing.length > 0) {
    throw new Error(`agent-evals: missing ${missing.join(", ")} (run \`bun install --frozen-lockfile\` in .smithers)`);
  }
  return { binary, runtimeDir, nodeModules };
}

function linkNodeModules(workdir, toolchain) {
  const nm = path.join(workdir, "node_modules");
  mkdirSync(path.join(nm, ".bin"), { recursive: true });
  for (const entry of readdirSync(toolchain.nodeModules)) {
    if (entry.startsWith(".") || entry === "vibelang-runtime") continue;
    symlinkSync(path.join(toolchain.nodeModules, entry), path.join(nm, entry));
  }
  symlinkSync(toolchain.runtimeDir, path.join(nm, "vibelang-runtime"));
  symlinkSync(path.join(nm, "vibelang/bin/vibelang"), path.join(nm, ".bin/vibelang"));
  symlinkSync(path.join(nm, "vitest/vitest.mjs"), path.join(nm, ".bin/vitest"));
}

export function prepareWorkdir(repo, taskName, mode = "base", parentDir) {
  const toolchain = resolveToolchain(repo);
  const fixtures = evalsDir(repo);
  const spec = readTask(repo, taskName);
  const baseDir = parentDir
    ? (mkdirSync(parentDir, { recursive: true }), parentDir)
    : mkdtempSync(path.join(os.tmpdir(), `vibelang-agent-eval-${taskName}-${mode}-`));

  cpSync(path.join(fixtures, "sample"), baseDir, { recursive: true });
  for (const [from, to] of Object.entries(spec.files ?? {})) {
    const dest = path.join(baseDir, to);
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(path.join(fixtures, "tasks", taskName, from), dest);
  }
  const testDigestBefore = fileDigest(path.join(baseDir, spec.test));

  if (mode === "reference") {
    for (const rel of spec.referenceDelete ?? []) {
      rmSync(path.join(baseDir, rel), { force: true });
    }
    for (const [from, to] of Object.entries(spec.reference ?? {})) {
      const dest = path.join(baseDir, to);
      mkdirSync(path.dirname(dest), { recursive: true });
      copyFileSync(path.join(fixtures, "tasks", taskName, from), dest);
    }
  }

  linkNodeModules(baseDir, toolchain);
  return { dir: baseDir, spec, testDigestBefore, toolchain };
}

export function gradeWorkdir(workdir, spec, testDigestBefore, toolchain, transcript = "") {
  const env = {
    ...process.env,
    VIBELANG_BINARY: toolchain.binary,
    VIBELANG: toolchain.binary,
    VIBELANG_RUNTIME: toolchain.runtimeDir,
    PATH: `${path.join(workdir, "node_modules/.bin")}:${process.env.PATH ?? ""}`
  };

  const compiled = spawnSync(toolchain.binary, ["-p", "tsconfig.test.json", "--noEmit", "--pretty", "false"], {
    cwd: workdir,
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000
  });

  const vitestBin = path.join(workdir, "node_modules/.bin/vitest");
  const tested = spawnSync(process.execPath, [vitestBin, "run", spec.test], {
    cwd: workdir,
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000
  });

  const testsUnchanged = fileDigest(path.join(workdir, spec.test)) === testDigestBefore;
  const compiles = compiled.status === 0;
  const testsPass = tested.status === 0;
  const seen = [...String(transcript).matchAll(DIAGNOSTIC_RE)].map((m) => m[0]);
  const diagnosticCodes = [...new Set(seen.flatMap((t) => t.match(/(?:TS|EK)\d{4}/g) ?? []))].sort();

  return {
    testsUnchanged,
    compiles,
    testsPass,
    pass: testsUnchanged && compiles && testsPass,
    sawDiagnostic: seen.length > 0,
    diagnosticCodes,
    compileOutput: stripAnsi(`${compiled.stdout ?? ""}${compiled.stderr ?? ""}`).slice(-1500),
    testOutput: stripAnsi(`${tested.stdout ?? ""}${tested.stderr ?? ""}`).slice(-1500)
  };
}

function hashTree(dir) {
  const entries = [];
  const walk = (cur) => {
    for (const name of readdirSync(cur).sort()) {
      if (name === "node_modules" || name === "dist" || name.endsWith(".d.vibe.ts")) continue;
      const full = path.join(cur, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else entries.push([path.relative(dir, full), fileDigest(full)]);
    }
  };
  walk(dir);
  return hashValue(entries);
}

export function stepKeyFor(repo, taskName, mode) {
  const fixtures = evalsDir(repo);
  return hashValue({
    version: "agent-evals/v1",
    taskName,
    mode,
    sample: hashTree(path.join(fixtures, "sample")),
    task: hashTree(path.join(fixtures, "tasks", taskName))
  });
}
