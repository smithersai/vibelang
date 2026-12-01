import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, Exit, FileSystem, Layer } from "effect"
import { Test } from "vibelang-runtime/experimental"

// VIP-71: `Test.conformance.host()` certifies a host bundle: the
// `FileSystem`, `Path` and `ChildProcessSpawner` a program runs on.

const scripted = { "echo hello": { stdout: "hello\n" }, "false": { exitCode: 1 } }

const runAll = (subject: Test.HostSubject) =>
  Effect.runPromise(Effect.forEach(Test.conformance.host(), (c) => Effect.map(Effect.exit(c.run(subject)), (exit) => [c.name, exit] as const)))

test("VIP-71: the host suite is named, frozen cases", () => {
  const names = Test.conformance.host().map((c) => c.name)
  expect(names.length).toBeGreaterThanOrEqual(8)
  expect(new Set(names).size).toBe(names.length)
  expect(Object.isFrozen(Test.conformance.host())).toBe(true)
})

test("VIP-71: the real Node host and Test.host both pass the host suite", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vibe-host-conformance-")))
  try {
    for (const subject of [
      { layer: NodeServices.layer, root },
      { layer: Test.host({ commands: scripted }), root: "/work" }
    ]) {
      const results = await runAll(subject)
      expect(results.filter(([, exit]) => Exit.isFailure(exit)).map(([name, exit]) => [name, String(exit)])).toEqual([])
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("VIP-71: a broken host fails the cases it breaks with ConformanceViolation", async () => {
  // A file system that loses what it is told to write.
  const forgetful = Layer.effect(FileSystem.FileSystem)(Effect.map(Effect.service(FileSystem.FileSystem), (fs) => ({
    ...fs,
    writeFileString: () => Effect.void,
    writeFile: () => Effect.void
  }))).pipe(Layer.provide(Test.host({ commands: scripted })))
  const results = await runAll({ layer: Layer.merge(Test.host({ commands: scripted }), forgetful), root: "/work" })
  const failed = results.filter(([, exit]) => Exit.isFailure(exit))
  expect(failed.map(([name]) => name)).toContain("filesystem/round-trip")
  for (const [, exit] of failed) {
    expect(Exit.isFailure(exit) && String(exit)).toContain("ConformanceViolation")
  }
  // The process cases do not depend on the file system and still pass.
  expect(failed.map(([name]) => name)).not.toContain("process/exit-code")
})

test("VIP-71: the host suite never deletes what it did not create, and two runs sharing a root do not collide", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vibe-host-conformance-")))
  try {
    // Caller-owned files at the paths the cases are named after.
    for (const name of Test.conformance.host().map((c) => c.name.replace(/\//g, "-"))) {
      mkdirSync(join(root, name), { recursive: true })
      writeFileSync(join(root, name, "keep.txt"), "mine")
    }
    const subject = { layer: NodeServices.layer, root }
    const [first, second] = await Promise.all([runAll(subject), runAll(subject)])
    for (const results of [first, second]) {
      expect(results.filter(([, exit]) => Exit.isFailure(exit)).map(([name, exit]) => [name, String(exit)])).toEqual([])
    }
    for (const name of Test.conformance.host().map((c) => c.name.replace(/\//g, "-"))) {
      expect(readFileSync(join(root, name, "keep.txt"), "utf8")).toBe("mine")
    }
    // Each run cleans up the directory it made, and only that.
    expect(readdirSync(root).sort()).toEqual(Test.conformance.host().map((c) => c.name.replace(/\//g, "-")).sort())
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
