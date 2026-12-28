import assert from "node:assert/strict"
import { test } from "node:test"
import worker from "./index.js"
import { readFileSync } from "node:fs"

const config = JSON.parse(readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8").replace(/^\/\/.*$/gm, ""))
for (const { pattern: host } of config.routes) {
  test(host + " redirects paths and preserves queries", (t) => {
    const info = t.mock.method(console, "info", () => {})
    for (const [path, expected] of [
      ["/", "/"], ["/index.html", "/"], ["/setup.html", "/setup"],
      ["/spec/index.html", "/spec/index"], ["/spec/103-errors.html?q=a%20b", "/spec/103-errors?q=a%20b"],
      ["/setup", "/setup"], ["/spec/", "/spec/"], ["/a.html/b", "/a.html/b"],
      ["/a%20b.html", "/a%20b"],
    ]) {
      const response = worker.fetch(new Request("https://" + host + path))
      assert.equal(response.status, 301)
      assert.deepEqual(info.mock.calls.at(-1).arguments, [{
        event: "site.redirect", status: 301, rewritten: path !== expected,
      }])
      assert.equal(response.headers.get("location"), "https://vibelang.sh" + expected)
    }
  })
}
test("the retired primary domain is routed", () => {
  assert.ok(config.routes.some(route => route.pattern === "effeck.dev"))
})

test("a logging failure never prevents a redirect", (t) => {
  t.mock.method(console, "info", () => { throw new Error("unavailable") })
  assert.equal(worker.fetch(new Request("https://effeck.dev/example")).status, 301)
})

test("Worker logs omit invocation details and redact queries", () => {
  for (const path of ["./wrangler.jsonc", "../intake/wrangler.jsonc"]) {
    const { observability } = JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8").replace(/^\/\/.*$/gm, ""))
    assert.equal(observability.redact_query_string, true)
    assert.equal(observability.logs.enabled, true)
    assert.equal(observability.logs.invocation_logs, false)
    assert.equal(observability.traces.enabled, false)
  }
})
