// node --test scripts/release/plan.test.mjs
// What a run of the "Release and Deploy" workflow decides, without npm, a network or a runner.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import * as module from "./plan.mjs"

const { deployTip, plan } = module
const script = fileURLToPath(new URL("./plan.mjs", import.meta.url))
const source = readFileSync(script, "utf8")
const workflow = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8")
const job = name => {
  const start = workflow.indexOf(`\n  ${name}:\n`)
  const next = workflow.slice(start + 1).search(/\n  [a-z-]+:\n/)
  assert.ok(start >= 0, name)
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next)
}
const settled = { version: "0.0.13", published: "0.0.13", snapshot: "0.0.13", event: "push", force: false }

/**
 * The serialized deploy job over one main branch. `main` lists commits oldest
 * first as { id, version }. `runs` lists the runs that execute, in execution
 * order, as { sha, tip }: the commit that triggered the run and main's tip when
 * its deploy job starts. A run GitHub cancelled while pending is not listed.
 * Returns what vibelang.sh serves after each run.
 */
function deploys(main, runs, published = "0.0.13") {
  const at = id => main.find(commit => commit.id === id)
  let live
  return runs.map(({ sha, tip }) => {
    const decision = plan({ ...settled, version: at(sha).version, published })
    assert.equal(decision.should_publish, false, sha)
    // The deploy job checks out the branch tip and confirms it before uploading.
    if (decision.should_deploy_site) {
      deployTip({ tip: at(tip).version, published, planned: sha, deploying: tip })
      live = tip
    }
    return live
  })
}

test("a source-only push deploys the site: the push decides, not its files", () => {
  // plan() takes no file list, so a compiler-only landing and a docs landing are the same input.
  assert.deepEqual(plan(settled), { should_publish: false, should_deploy_site: true, reason: "every push to main deploys" })
  const main = [{ id: "docs", version: "0.0.13" }, { id: "compiler-only", version: "0.0.13" }]
  assert.deepEqual(deploys(main, [{ sha: "compiler-only", tip: "compiler-only" }]), ["compiler-only"])
})

test("a docs-only push deploys the site without publishing", () => {
  const result = plan(settled)
  assert.equal(result.should_publish, false)
  assert.equal(result.should_deploy_site, true)
  const main = [{ id: "source", version: "0.0.13" }, { id: "docs-only", version: "0.0.13" }]
  assert.deepEqual(deploys(main, [{ sha: "docs-only", tip: "docs-only" }]), ["docs-only"])
})

test("the decision reads no path list, commit range or git", () => {
  assert.deepEqual(Object.keys(module).sort(), ["deployTip", "plan"])
  assert.ok(!/child_process|spawn|siteInputs|\bBEFORE\b/.test(source))
  assert.ok(!/git (diff|fetch|cat-file|log|rev-parse)|HEAD~1|github\.event\.before|fetch-depth: 2/.test(job("plan")))
})

test("several pushes deploy the newest main, whichever of their runs survive the queue", () => {
  const main = ["a", "b", "c", "d"].map(id => ({ id, version: "0.0.13" }))
  // All four run in order.
  assert.deepEqual(deploys(main, [{ sha: "a", tip: "a" }, { sha: "b", tip: "b" }, { sha: "c", tip: "c" }, { sha: "d", tip: "d" }]), ["a", "b", "c", "d"])
  // b and c were pending and replaced by d: d's run carries their pages.
  assert.deepEqual(deploys(main, [{ sha: "a", tip: "a" }, { sha: "d", tip: "d" }]), ["a", "d"])
  // a's run was still queued while b, c and d landed: it deploys d, not a.
  assert.deepEqual(deploys(main, [{ sha: "a", tip: "d" }]), ["d"])
})

test("a superseded stale run cannot put an older main back or hide newer docs", () => {
  const main = [{ id: "old", version: "0.0.13" }, { id: "docs", version: "0.0.13" }]
  // Out of order: the docs run goes first, then the run for the older commit.
  assert.deepEqual(deploys(main, [{ sha: "docs", tip: "docs" }, { sha: "old", tip: "docs" }]), ["docs", "docs"])
  // The older run entered the queue last and replaced the pending docs run: it alone runs.
  assert.deepEqual(deploys(main, [{ sha: "old", tip: "docs" }]), ["docs"])
  assert.equal(deployTip({ tip: "0.0.13", published: "0.0.13", planned: "old", deploying: "docs" }),
    "deploying docs, main's tip; old is superseded and is contained in it")
  assert.equal(deployTip({ tip: "0.0.13", published: "0.0.13", planned: "docs", deploying: "docs" }),
    "deploying docs, the commit that triggered this run")
  // A checkout action that reports no commit still deploys the tip it checked out.
  assert.match(deployTip({ tip: "0.0.13", published: "0.0.13", planned: "old", deploying: "" }), /^deploying main's tip for VibeLang 0\.0\.13/)
})

test("a stale run does not deploy a main that moved on to an unpublished candidate", () => {
  const main = [{ id: "docs", version: "0.0.13" }, { id: "bump", version: "0.0.14" }]
  assert.throws(() => deploys(main, [{ sha: "docs", tip: "bump" }]), /main now carries candidate 0\.0\.14, and npm serves 0\.0\.13/)
  assert.throws(() => deployTip({ tip: "0.0.13", published: "", planned: "a", deploying: "a" }), /no published version/)
})

test("an unavailable npm lookup stops the run: no release is inferred and nothing deploys", () => {
  for (const published of ["", "undefined", "npm error code E500", "0.0", "latest"]) {
    for (const change of [{}, { version: "0.0.14" }, { event: "workflow_dispatch", force: true }, { snapshot: "" }]) {
      assert.throws(() => plan({ ...settled, ...change, published }), /npm did not answer with the published vibelang version/, JSON.stringify({ published, change }))
    }
  }
  assert.throws(() => plan({ ...settled, version: "" }), /compiler manifest version is unreadable/)
})

test("publishing follows the candidate version alone, and a pending snapshot or a forced dispatch deploys", () => {
  const cases = [
    [{ version: "0.0.14" }, true, true],
    [{ version: "0.0.14-rc.1" }, true, true],
    [{ version: "0.0.14", event: "workflow_dispatch" }, true, true],
    [{ snapshot: "0.0.12" }, false, true],
    [{ snapshot: "" }, false, true],
    [{ snapshot: "0.0.12", event: "workflow_dispatch" }, false, true],
    [{ event: "push" }, false, true],
    [{ event: "workflow_dispatch", force: true }, false, true],
    [{ event: "workflow_dispatch", force: false }, false, false],
    [{ event: "schedule" }, false, false]
  ]
  for (const [change, publish, deploy] of cases) {
    const result = plan({ ...settled, ...change })
    assert.equal(result.should_publish, publish, JSON.stringify(change))
    assert.equal(result.should_deploy_site, deploy, JSON.stringify(change))
  }
})

test("the command writes both outputs, and writes none and fails when npm gave no version", t => {
  const dir = mkdtempSync(join(tmpdir(), "release-plan-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = (env, args = []) => {
    writeFileSync(join(dir, "out"), "")
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8", cwd: dir,
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: join(dir, "out"), VERSION: "0.0.13", PUBLISHED: "0.0.13", SNAPSHOT: "0.0.13", ...env }
    })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, output: readFileSync(join(dir, "out"), "utf8") }
  }
  const push = run({ EVENT_NAME: "push" })
  assert.equal(push.status, 0, push.stderr)
  assert.equal(push.output, "should_publish=false\nshould_deploy_site=true\n")
  assert.equal(push.stdout, "Plan: candidate=0.0.13 published=0.0.13 snapshot=0.0.13 should_publish=false should_deploy_site=true (every push to main deploys)\n")
  assert.equal(run({ EVENT_NAME: "workflow_dispatch", FORCE_SITE_DEPLOY: "false" }).output, "should_publish=false\nshould_deploy_site=false\n")
  assert.equal(run({ EVENT_NAME: "workflow_dispatch", FORCE_SITE_DEPLOY: "true" }).output, "should_publish=false\nshould_deploy_site=true\n")
  assert.equal(run({ EVENT_NAME: "push", VERSION: "0.0.14" }).output, "should_publish=true\nshould_deploy_site=true\n")
  for (const event of ["push", "workflow_dispatch"]) {
    const down = run({ EVENT_NAME: event, PUBLISHED: "", VERSION: "0.0.14", FORCE_SITE_DEPLOY: "true" })
    assert.equal(down.status, 1)
    assert.equal(down.output, "")
    assert.match(down.stderr, /^release plan: npm did not answer with the published vibelang version/)
  }

  // --deploy-tip reads the manifest of the checkout it runs in.
  mkdirSync(join(dir, "packages/compiler"), { recursive: true })
  const manifest = version => writeFileSync(join(dir, "packages/compiler/package.json"), JSON.stringify({ version }))
  manifest("0.0.13")
  const tip = run({ PLANNED: "old", DEPLOYING: "new" }, ["--deploy-tip"])
  assert.equal(tip.status, 0, tip.stderr)
  assert.equal(tip.stdout, "Deploy: deploying new, main's tip; old is superseded and is contained in it\n")
  assert.equal(tip.output, "")
  manifest("0.0.14")
  const moved = run({ PLANNED: "old", DEPLOYING: "new" }, ["--deploy-tip"])
  assert.equal(moved.status, 1)
  assert.match(moved.stderr, /^release plan: main now carries candidate 0\.0\.14, and npm serves 0\.0\.13/)
  rmSync(join(dir, "packages"), { recursive: true })
  assert.equal(run({}, ["--deploy-tip"]).status, 1)
})

test("the workflow plans with this command, serializes its runs and deploys main's tip", () => {
  const planJob = job("plan")
  assert.match(planJob, /VERSION="\$version" PUBLISHED="\$published" SNAPSHOT="\$snapshot" node scripts\/release\/plan\.mjs\n/)
  assert.match(planJob, /EVENT_NAME: \$\{\{ github\.event_name \}\}\n\s+FORCE_SITE_DEPLOY: \$\{\{ inputs\.force_site_deploy \}\}\n\s+run:/)
  // A failed lookup reaches plan.mjs as an empty answer, which stops the run.
  assert.ok(planJob.includes(`published="$(npm view vibelang version --prefer-online || echo "")"\n`))
  for (const output of ["version", "published", "should_publish", "should_deploy_site"]) {
    assert.ok(planJob.includes(`${output}: \${{ steps.check.outputs.${output} }}`), output)
  }
  // One run at a time, never cancelled mid-deploy.
  assert.match(workflow, /concurrency:\n  group: release-main\n  cancel-in-progress: false\n/)

  // The release job is as it was: gated on the version alone, built from the triggering commit.
  const release = job("release")
  assert.ok(release.includes("    needs: plan\n    if: needs.plan.outputs.should_publish == 'true'\n"))
  assert.ok(!release.includes("ref:"))
  assert.ok(!release.includes("plan.mjs"))

  const deploy = job("deploy-site")
  assert.ok(deploy.includes("    needs: plan\n    if: needs.plan.outputs.should_publish != 'true' && needs.plan.outputs.should_deploy_site == 'true' && needs.plan.outputs.published != ''\n"))
  // The branch tip is checked out, then confirmed before anything is built or uploaded.
  const checkout = deploy.indexOf("      - id: checkout\n        uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262\n        with:\n          ref: ${{ github.ref }}\n")
  const confirm = deploy.indexOf("          PUBLISHED: ${{ needs.plan.outputs.published }}\n          PLANNED: ${{ github.sha }}\n          DEPLOYING: ${{ steps.checkout.outputs.commit }}\n        run: node scripts/release/plan.mjs --deploy-tip\n")
  const upload = deploy.indexOf("sh scripts/release/deploy-site.sh")
  assert.ok(checkout > 0 && checkout < confirm && confirm < upload, `${checkout} ${confirm} ${upload}`)
  assert.equal(deploy.split("actions/checkout@").length, 2)
  assert.ok(confirm < deploy.indexOf("build-playground-wasm.sh"))
})
