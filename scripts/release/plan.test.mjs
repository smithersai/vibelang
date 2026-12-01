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

const { compareVersions, deployTip, plan } = module
const main = "refs/heads/main"
const script = fileURLToPath(new URL("./plan.mjs", import.meta.url))
const source = readFileSync(script, "utf8")
const workflow = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8")
const job = name => {
  const start = workflow.indexOf(`\n  ${name}:\n`)
  const next = workflow.slice(start + 1).search(/\n  [a-z-]+:\n/)
  assert.ok(start >= 0, name)
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next)
}
const settled = { version: "0.0.13", published: "0.0.13", snapshot: "0.0.13", event: "push", ref: main, force: false }
const tipOf = { tip: "0.0.13", published: "0.0.13", ref: main }

/**
 * The serialized deploy job over one main branch. `main` lists commits oldest
 * first as { id, version }. `runs` lists the runs that execute, in execution
 * order, as { sha, tip }: the commit that triggered the run and main's tip when
 * its deploy job starts. A run GitHub cancelled while pending is not listed.
 * Returns what vibelang.sh serves after each run.
 */
function deploys(commits, runs, published = "0.0.13") {
  const at = id => commits.find(commit => commit.id === id)
  let live
  return runs.map(({ sha, tip, ...change }) => {
    const decision = plan({ ...settled, ...change, version: at(sha).version, published })
    assert.equal(decision.should_publish, false, sha)
    // The deploy job checks out the branch tip and confirms it before uploading.
    if (decision.should_deploy_site) {
      deployTip({ tip: at(tip).version, published, planned: sha, deploying: tip, ref: change.ref ?? main })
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
  assert.deepEqual(Object.keys(module).sort(), ["compareVersions", "deployTip", "plan"])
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
  assert.equal(deployTip({ ...tipOf, planned: "old", deploying: "docs" }),
    "deploying docs, main's tip; old is superseded and is contained in it")
  assert.equal(deployTip({ ...tipOf, planned: "docs", deploying: "docs" }),
    "deploying docs, the commit that triggered this run")
  // A checkout action that reports no commit still deploys the tip it checked out.
  assert.match(deployTip({ ...tipOf, planned: "old", deploying: "" }), /^deploying main's tip for VibeLang 0\.0\.13/)
})

test("a re-run of an older commit never publishes its lower version, published before or not", () => {
  // npm latest is 0.0.13. 0.0.11 was skipped and never published; 0.0.12 was published.
  for (const version of ["0.0.11", "0.0.12", "0.0.13-rc.1", "0.0.9", "0.0.12-rc.9"]) {
    for (const change of [{}, { event: "workflow_dispatch" }, { event: "workflow_dispatch", force: true }, { snapshot: "" }]) {
      const result = plan({ ...settled, ...change, version })
      assert.equal(result.should_publish, false, JSON.stringify({ version, change }))
      // It may have replaced a pending push run, so main's tip is still delivered.
      assert.equal(result.should_deploy_site, true, JSON.stringify({ version, change }))
    }
  }
  assert.equal(plan({ ...settled, version: "0.0.11" }).reason, "candidate 0.0.11 is behind npm latest 0.0.13 and is not published; main's tip deploys")
  // The re-run deploys main's tip, never the old commit it was triggered by.
  const commits = [{ id: "old", version: "0.0.11" }, { id: "release", version: "0.0.13" }, { id: "docs", version: "0.0.13" }]
  assert.deepEqual(deploys(commits, [{ sha: "docs", tip: "docs" }, { sha: "old", tip: "docs" }]), ["docs", "docs"])
  assert.deepEqual(deploys(commits, [{ sha: "old", tip: "docs" }]), ["docs"])
  // A version ahead of npm latest still publishes, from a push, a dispatch or a re-run.
  for (const version of ["0.0.14", "0.0.14-rc.1", "0.1.0", "1.0.0", "0.0.100"]) {
    for (const event of ["push", "workflow_dispatch"]) assert.equal(plan({ ...settled, version, event }).should_publish, true, version)
  }
  assert.equal(plan({ ...settled, version: "0.0.14", published: "0.0.14-rc.1" }).should_publish, true)
  assert.equal(plan({ ...settled, version: "0.0.14-rc.1", published: "0.0.14" }).should_publish, false)
})

test("versions compare in semver precedence, not as text", () => {
  const ascending = ["0.0.9", "0.0.10", "0.0.13-alpha", "0.0.13-alpha.1", "0.0.13-alpha.beta", "0.0.13-beta", "0.0.13-beta.2", "0.0.13-beta.11", "0.0.13-rc.1", "0.0.13", "0.1.0", "1.0.0", "10.0.0"]
  for (const [i, left] of ascending.entries()) {
    for (const [j, right] of ascending.entries()) {
      assert.equal(Math.sign(compareVersions(left, right)), Math.sign(i - j), `${left} ${right}`)
    }
  }
})

test("a dispatch on main deploys main's tip, so replacing a pending push run loses no pages", () => {
  // The docs push run was pending when a dispatch without force_site_deploy entered the queue and replaced it.
  const commits = [{ id: "old", version: "0.0.13" }, { id: "docs", version: "0.0.13" }]
  for (const force of [false, true]) {
    assert.deepEqual(deploys(commits, [{ sha: "old", tip: "old" }, { sha: "docs", tip: "docs", event: "workflow_dispatch", force }]), ["old", "docs"])
    // The dispatch was started from an older main: it still deploys the tip.
    assert.deepEqual(deploys(commits, [{ sha: "old", tip: "docs", event: "workflow_dispatch", force }]), ["docs"])
  }
  assert.deepEqual(plan({ ...settled, event: "workflow_dispatch" }),
    { should_publish: false, should_deploy_site: true, reason: "every dispatch on main deploys: it may have replaced a pending push run" })
  assert.equal(plan({ ...settled, event: "workflow_dispatch", force: true }).reason, "forced")
})

test("only main deploys the site without a publish: no branch, tag or unknown ref", () => {
  for (const ref of ["refs/heads/vibe", "refs/heads/main-2", "refs/tags/v0.0.13", "refs/pull/677/merge", "main", "", undefined]) {
    for (const change of [{}, { event: "workflow_dispatch" }, { event: "workflow_dispatch", force: true }, { snapshot: "" }, { version: "0.0.12" }]) {
      const result = plan({ ...settled, ...change, ref })
      assert.equal(result.should_publish, false, JSON.stringify({ ref, change }))
      assert.equal(result.should_deploy_site, false, JSON.stringify({ ref, change }))
      assert.match(result.reason, /is not main, and only main deploys the site without a publish$/)
    }
    // The deploy job refuses too, before it builds or uploads.
    assert.throws(() => deployTip({ ...tipOf, ref, planned: "a", deploying: "a" }), /only main's tip deploys the site/)
  }
  // The publish decision is as it was: it follows the version on any ref.
  assert.equal(plan({ ...settled, version: "0.0.14", event: "workflow_dispatch", ref: "refs/heads/vibe" }).should_publish, true)
})

test("a stale run does not deploy a main that moved on to an unpublished candidate", () => {
  const main = [{ id: "docs", version: "0.0.13" }, { id: "bump", version: "0.0.14" }]
  assert.throws(() => deploys(main, [{ sha: "docs", tip: "bump" }]), /main now carries candidate 0\.0\.14, and npm serves 0\.0\.13/)
  assert.throws(() => deployTip({ ...tipOf, published: "", planned: "a", deploying: "a" }), /no published version/)
})

test("an unavailable npm lookup stops the run: no release is inferred and nothing deploys", () => {
  for (const published of ["", "undefined", "npm error code E500", "0.0", "latest"]) {
    for (const change of [{}, { version: "0.0.14" }, { event: "workflow_dispatch", force: true }, { snapshot: "" }]) {
      assert.throws(() => plan({ ...settled, ...change, published }), /npm did not answer with the published vibelang version/, JSON.stringify({ published, change }))
    }
  }
  assert.throws(() => plan({ ...settled, version: "" }), /compiler manifest version is unreadable/)
})

test("publishing follows the candidate version alone, and a pending snapshot, a push or a dispatch deploys", () => {
  const cases = [
    [{ version: "0.0.14" }, true, true],
    [{ version: "0.0.14-rc.1" }, true, true],
    [{ version: "0.0.14", event: "workflow_dispatch" }, true, true],
    [{ snapshot: "0.0.12" }, false, true],
    [{ snapshot: "" }, false, true],
    [{ snapshot: "0.0.12", event: "workflow_dispatch" }, false, true],
    [{ event: "push" }, false, true],
    [{ event: "workflow_dispatch", force: true }, false, true],
    [{ event: "workflow_dispatch", force: false }, false, true],
    [{ event: "schedule", snapshot: "" }, false, false],
    [{ event: "schedule", version: "0.0.12" }, false, false],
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
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: join(dir, "out"), VERSION: "0.0.13", PUBLISHED: "0.0.13", SNAPSHOT: "0.0.13", REF: main, ...env }
    })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, output: readFileSync(join(dir, "out"), "utf8") }
  }
  const push = run({ EVENT_NAME: "push" })
  assert.equal(push.status, 0, push.stderr)
  assert.equal(push.output, "should_publish=false\nshould_deploy_site=true\n")
  assert.equal(push.stdout, "Plan: candidate=0.0.13 published=0.0.13 snapshot=0.0.13 should_publish=false should_deploy_site=true (every push to main deploys)\n")
  assert.equal(run({ EVENT_NAME: "workflow_dispatch", FORCE_SITE_DEPLOY: "false" }).output, "should_publish=false\nshould_deploy_site=true\n")
  assert.equal(run({ EVENT_NAME: "workflow_dispatch", FORCE_SITE_DEPLOY: "true" }).output, "should_publish=false\nshould_deploy_site=true\n")
  assert.equal(run({ EVENT_NAME: "push", VERSION: "0.0.14" }).output, "should_publish=true\nshould_deploy_site=true\n")
  // An older commit run again, and a dispatch from another branch or with no ref.
  const older = run({ EVENT_NAME: "push", VERSION: "0.0.11" })
  assert.equal(older.output, "should_publish=false\nshould_deploy_site=true\n")
  assert.equal(older.stdout, "Plan: candidate=0.0.11 published=0.0.13 snapshot=0.0.13 should_publish=false should_deploy_site=true (candidate 0.0.11 is behind npm latest 0.0.13 and is not published; main's tip deploys)\n")
  for (const REF of ["refs/heads/vibe", "refs/tags/v0.0.13", ""]) {
    assert.equal(run({ EVENT_NAME: "workflow_dispatch", FORCE_SITE_DEPLOY: "true", REF }).output, "should_publish=false\nshould_deploy_site=false\n", REF)
  }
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
  manifest("0.0.13")
  const branch = run({ PLANNED: "new", DEPLOYING: "new", REF: "refs/heads/vibe" }, ["--deploy-tip"])
  assert.equal(branch.status, 1)
  assert.match(branch.stderr, /^release plan: this run checked out refs\/heads\/vibe, and only main's tip deploys the site/)
  rmSync(join(dir, "packages"), { recursive: true })
  assert.equal(run({}, ["--deploy-tip"]).status, 1)
})

test("the workflow plans with this command, serializes its runs and deploys main's tip", () => {
  const planJob = job("plan")
  assert.match(planJob, /VERSION="\$version" PUBLISHED="\$published" SNAPSHOT="\$snapshot" node scripts\/release\/plan\.mjs\n/)
  assert.match(planJob, /EVENT_NAME: \$\{\{ github\.event_name \}\}\n\s+REF: \$\{\{ github\.ref \}\}\n\s+FORCE_SITE_DEPLOY: \$\{\{ inputs\.force_site_deploy \}\}\n\s+run:/)
  // The old manual control is still accepted, and pushes still come from main alone.
  assert.match(workflow, /\non:\n  push:\n    branches:\n      - main\n  workflow_dispatch:\n    inputs:\n      force_site_deploy:\n/)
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
  const confirm = deploy.indexOf("          PUBLISHED: ${{ needs.plan.outputs.published }}\n          PLANNED: ${{ github.sha }}\n          DEPLOYING: ${{ steps.checkout.outputs.commit }}\n          REF: ${{ github.ref }}\n        run: node scripts/release/plan.mjs --deploy-tip\n")
  const upload = deploy.indexOf("sh scripts/release/deploy-site.sh")
  assert.ok(checkout > 0 && checkout < confirm && confirm < upload, `${checkout} ${confirm} ${upload}`)
  assert.equal(deploy.split("actions/checkout@").length, 2)
  assert.ok(confirm < deploy.indexOf("build-playground-wasm.sh"))
})

test("a deploy without a publish creates no release or tag and closes no issue: the release job alone does", () => {
  // A docs-only push, a dispatch and a re-run of an older commit all reach deploy-site, never release.
  for (const change of [{}, { event: "workflow_dispatch" }, { event: "workflow_dispatch", force: true }, { snapshot: "" }, { version: "0.0.11" }]) {
    assert.deepEqual({ ...plan({ ...settled, ...change }), reason: "" }, { should_publish: false, should_deploy_site: true, reason: "" }, JSON.stringify(change))
  }
  const deploy = job("deploy-site")
  // No gh call and no token for one: a release created here would be tagged at github.sha, an older commit on a re-run.
  assert.ok(!/\bgh\s|GH_TOKEN|GITHUB_TOKEN|--target|\bgit tag\b|refs\/tags|\/releases|\/issues/.test(deploy), deploy.match(/.*(\bgh\s|GH_TOKEN|GITHUB_TOKEN|--target|\bgit tag\b|refs\/tags|\/releases|\/issues).*/)?.[0])
  assert.ok(!/finalize release/i.test(deploy))
  // It still uploads and reads back the live site, in that order.
  const upload = deploy.indexOf('run: sh scripts/release/deploy-site.sh "${{ needs.plan.outputs.published }}"\n')
  const verify = deploy.indexOf('run: sh scripts/release/verify-published.sh "${{ needs.plan.outputs.published }}"\n')
  assert.ok(upload > 0 && upload < verify, `${upload} ${verify}`)
  // The publishing path keeps both steps, once each, after its own verification.
  const release = job("release")
  const count = text => workflow.split(text).length - 1
  assert.equal(count("gh release create"), 1)
  assert.equal(count("gh issue close"), 1)
  const verified = release.indexOf('run: sh scripts/release/verify-published.sh "${{ needs.plan.outputs.version }}"\n')
  const created = release.indexOf('gh release create "v$VERSION" \\\n            --target "${{ github.sha }}" \\\n')
  const closed = release.indexOf('gh issue close "$num" --reason completed')
  assert.ok(verified > 0 && verified < created && created < closed, `${verified} ${created} ${closed}`)
})
