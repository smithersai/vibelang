import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Fiber, FileSystem, Layer, PlatformError, Stream } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { LanguageModel } from "effect/ai"
import { Test } from "vibelang-runtime/experimental"
import * as fixtureLock from "../dist/experimental/internal/fixtureLock.js"

// VIP-71: the lock `Test.record` holds on a fixture is owned by a process.
// It is never broken for its age, only when its holder has exited, and a
// lock path the recorder did not write is reported and left untouched.

const echo = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: (options) => Effect.sync(() => [{ type: "text" as const, text: `seen ${options.prompt.content.length}` }]),
  streamText: () => Stream.die("unused")
}))
const scratch = () => mkdtempSync(join(tmpdir(), "vibelang-fixture-lock-"))
const recordOnce = (path: string, prompt: string, fs: Layer.Layer<FileSystem.FileSystem> = NodeFileSystem.layer) =>
  Effect.runPromiseExit(Effect.provide(LanguageModel.generateText({ prompt }), Test.record(path, { live: echo }).pipe(Layer.provide(fs))))
const prompts = (path: string) =>
  (JSON.parse(readFileSync(path, "utf8")) as { calls: Array<{ request: unknown }> }).calls.map((call) => JSON.stringify(call.request))
const age = (path: string) => {
  const old = new Date(Date.now() - 120_000)
  utimesSync(path, old, old)
}
const deadPid = async () => {
  const child = Bun.spawn(["true"])
  await child.exited
  return child.pid
}

test("VIP-71: an old directory at the lock path that the recorder did not make is left whole", async () => {
  const directory = scratch()
  const fixture = join(directory, "calls.json")
  const lock = `${fixture}.lock`
  mkdirSync(lock)
  writeFileSync(join(lock, "notes.txt"), "keep me")
  age(lock)
  const exit = await recordOnce(fixture, "first prompt")
  expect(Exit.isFailure(exit)).toBe(true)
  expect(String(exit)).toContain("is not a lock this recorder wrote")
  expect(readFileSync(join(lock, "notes.txt"), "utf8")).toBe("keep me")
  expect(existsSync(fixture)).toBe(false)
})

test("VIP-71: a file of another format at the lock path is reported and left as it is", async () => {
  const fixture = join(scratch(), "calls.json")
  writeFileSync(`${fixture}.lock`, "someone else's lock")
  const exit = await recordOnce(fixture, "first prompt")
  expect(String(exit)).toContain("is not a lock this recorder wrote")
  expect(readFileSync(`${fixture}.lock`, "utf8")).toBe("someone else's lock")
})

test("VIP-71: a lock whose holder process exited is broken, however young", async () => {
  const fixture = join(scratch(), "calls.json")
  writeFileSync(`${fixture}.lock`, JSON.stringify({ vibelangFixtureLock: 1, pid: await deadPid(), token: "gone" }))
  const exit = await recordOnce(fixture, "first prompt")
  expect(Exit.isSuccess(exit) || String(exit)).toBe(true)
  expect(prompts(fixture)).toHaveLength(1)
  expect(readdirSync(join(fixture, "..")).sort()).toEqual(["calls.json"])
})

test("VIP-71: a lock whose holder process lives is waited for, however old, and released when it exits", async () => {
  const fixture = join(scratch(), "calls.json")
  const holder = Bun.spawn(["sleep", "60"])
  writeFileSync(`${fixture}.lock`, JSON.stringify({ vibelangFixtureLock: 1, pid: holder.pid, token: "alive" }))
  age(`${fixture}.lock`)
  const fiber = Effect.runFork(Effect.provide(LanguageModel.generateText({ prompt: "waiting" }), Test.record(fixture, { live: echo }).pipe(Layer.provide(NodeFileSystem.layer))))
  await Bun.sleep(300)
  expect(fiber.pollUnsafe()).toBeUndefined()
  expect(existsSync(fixture)).toBe(false)
  holder.kill()
  await holder.exited
  const exit = await Effect.runPromise(Fiber.await(fiber))
  expect(Exit.isSuccess(exit) || String(exit)).toBe(true)
  expect(prompts(fixture)).toHaveLength(1)
}, 15_000)

test("VIP-71: a lock released between a failed creation and its inspection is retried, not reported", async () => {
  const fixture = join(scratch(), "calls.json")
  let refused = 0
  const exists = (path: string) =>
    PlatformError.systemError({ _tag: "AlreadyExists", module: "FileSystem", method: "link", pathOrDescriptor: path })
  // The first attempt at the lock finds it held, and by the time it looks the holder is gone.
  const racing = Layer.effect(FileSystem.FileSystem, Effect.map(Effect.service(FileSystem.FileSystem), (fs) => ({
    ...fs,
    link: (from: string, to: string) => to.endsWith(".lock") && refused++ === 0 ? Effect.fail(exists(to)) : fs.link(from, to),
    makeDirectory: (path: string, options?: FileSystem.MakeDirectoryOptions) =>
      path.endsWith(".lock") && refused++ === 0 ? Effect.fail(exists(path)) : fs.makeDirectory(path, options)
  }))).pipe(Layer.provide(NodeFileSystem.layer))
  const exit = await recordOnce(fixture, "first prompt", racing)
  expect(Exit.isSuccess(exit) || String(exit)).toBe(true)
  expect(refused).toBeGreaterThan(0)
  expect(prompts(fixture)).toHaveLength(1)
})

test("VIP-71: an absolute Windows fixture path keeps its drive and directory", async () => {
  const made: Array<string> = []
  const fake = {
    makeDirectory: (path: string) => Effect.sync(() => void made.push(path)),
    realPath: (path: string) => Effect.succeed(path)
  } as unknown as FileSystem.FileSystem
  const canonical = await Effect.runPromise(fixtureLock.canonicalPath(fake, "C:\\fixtures\\calls.json", true))
  expect(canonical).toBe("C:\\fixtures\\calls.json")
  expect(made).toEqual(["C:\\fixtures"])
  expect(fixtureLock.splitPath("C:\\calls.json", true)).toEqual({ directory: "C:\\", name: "calls.json" })
  expect(fixtureLock.splitPath("D:/a/b.json", true)).toEqual({ directory: "D:/a", name: "b.json" })
  expect(fixtureLock.splitPath("/srv/calls.json", false)).toEqual({ directory: "/srv", name: "calls.json" })
  expect(fixtureLock.splitPath("/calls.json", false)).toEqual({ directory: "/", name: "calls.json" })
  expect(fixtureLock.splitPath("calls.json", false)).toEqual({ directory: ".", name: "calls.json" })
})

test("VIP-71: a leftover lock under a live process ID times out with the lock and its holder named, and is left as it is", async () => {
  const fixture = join(scratch(), "calls.json")
  // Left by a killed recorder whose process ID now belongs to a live process: here, this one.
  const left = JSON.stringify({ vibelangFixtureLock: 1, pid: process.pid, token: "left-behind" })
  writeFileSync(`${fixture}.lock`, left)
  let entered = false
  const started = Date.now()
  const exit = await Effect.runPromiseExit(
    fixtureLock.withFixtureLock(
      await Effect.runPromise(Effect.provide(Effect.service(FileSystem.FileSystem), NodeFileSystem.layer)),
      fixture,
      () => Effect.sync(() => { entered = true }),
      { pid: process.pid, alive: () => true, windows: false, waitMillis: 200 }
    )
  )
  expect(Exit.isFailure(exit)).toBe(true)
  expect(String(exit)).toContain("FixtureLockError")
  expect(String(exit)).toContain(`${fixture}.lock`)
  expect(String(exit)).toContain(`process ${process.pid}`)
  expect(entered).toBe(false)
  expect(Date.now() - started).toBeGreaterThanOrEqual(200)
  expect(Date.now() - started).toBeLessThan(5000)
  expect(readFileSync(`${fixture}.lock`, "utf8")).toBe(left)
})

test("VIP-71: a recorder waiting for a live holder's lock can be interrupted, and leaves the lock and the fixture alone", async () => {
  const fixture = join(scratch(), "calls.json")
  const holder = Bun.spawn(["sleep", "60"])
  try {
    const held = JSON.stringify({ vibelangFixtureLock: 1, pid: holder.pid, token: "alive" })
    writeFileSync(`${fixture}.lock`, held)
    const fiber = Effect.runFork(Effect.provide(LanguageModel.generateText({ prompt: "waiting" }), Test.record(fixture, { live: echo }).pipe(Layer.provide(NodeFileSystem.layer))))
    await Bun.sleep(300)
    expect(fiber.pollUnsafe()).toBeUndefined()
    const interrupted = await Promise.race([
      Effect.runPromise(Fiber.interrupt(fiber)).then(() => "interrupted"),
      Bun.sleep(3000).then(() => "still waiting")
    ])
    expect(interrupted).toBe("interrupted")
    expect(readFileSync(`${fixture}.lock`, "utf8")).toBe(held)
    expect(readdirSync(join(fixture, "..")).sort()).toEqual(["calls.json.lock"])
  } finally {
    holder.kill()
    await holder.exited
  }
}, 15_000)
