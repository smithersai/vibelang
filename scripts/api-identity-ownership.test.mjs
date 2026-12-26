import assert from "node:assert/strict"
import { test } from "node:test"
import { ownsFile } from "./api-identity-ownership.mjs"

test("ownership excludes only dependencies below the selected package", () => {
  const pkg = "C:/work/node_modules/@scope/package"
  assert.ok(ownsFile(pkg, pkg))
  assert.ok(ownsFile(pkg, (pkg + "/lib/index.d.ts").replaceAll("/", "\\")))
  assert.ok(!ownsFile(pkg, pkg + "/node_modules/dep/index.d.ts"))
  assert.ok(!ownsFile(pkg, pkg + "-other/index.d.ts"))
})

test("projected ancestors remain owned without including projected dependencies", () => {
  const root = "/tmp/migrate-api-projection-test"
  const base = root + "/level-0/level-1"
  assert.ok(ownsFile(base, root + "/level-0/shared.d.ts"))
  assert.ok(!ownsFile(base, root + "/level-0/node_modules/dep/index.d.ts"))
})
