import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const guide = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8")

test("migration instructions distinguish the current compiler from the archived converter", () => {
  const migration = guide("user/migrate-flow.md")
  assert.ok(migration.includes("src/setup/existing-project.md"))
  assert.ok(migration.includes("maintenance/0.0.x/.smithers/flows/migrate"))
  assert.ok(!migration.includes("](../../.smithers/flows/migrate/"))
})

test("case timing instructions use the compiler checkout that contains the harness", () => {
  const timing = guide("maintainers/compiler-case-performance.md")
  assert.ok(timing.includes("maintenance/0.0.x/typescript/VIBELANG.md#build-and-test"))
  assert.ok(!timing.includes("](../../typescript/VIBELANG.md"))
})
