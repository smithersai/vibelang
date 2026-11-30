#!/usr/bin/env node
// Decides what the "Release and Deploy" workflow does for one run on main:
//
//   node scripts/release/plan.mjs               the plan job
//   node scripts/release/plan.mjs --deploy-tip  the deploy-site job, after it checks out main
//
// The plan reads VERSION (the compiler manifest), PUBLISHED (npm latest),
// SNAPSHOT (docs/tools/release-publication-snapshot.json), EVENT_NAME, REF
// (github.ref) and FORCE_SITE_DEPLOY, and appends should_publish and
// should_deploy_site to $GITHUB_OUTPUT.
//
// A run publishes only when its candidate is ahead of npm latest in semver
// order. A re-run of an older commit carries a version behind npm latest; it
// publishes nothing, even when that version was never published.
//
// Every push to main that does not publish deploys the site, and so does every
// dispatch on main. No path list and no commit range decide it: a list misses
// files the build reads, and a range misses the commits of a queued run that a
// later push replaced. A dispatch deploys with or without force_site_deploy,
// because it joins the same queue and may have replaced a pending push run. A
// run on any other ref never deploys the site without a publish.
//
// The runs are serialized, and their order is not guaranteed. So the
// deploy-site job checks out main's tip when it starts, not the commit that
// triggered it, and --deploy-tip confirms that tip still carries the published
// version. Whichever run goes last deploys the newest main.
import { appendFileSync, readFileSync, realpathSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const isVersion = text => /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(text)
const main = "refs/heads/main"

/**
 * Semver precedence of two versions isVersion accepts.
 * @param {string} left
 * @param {string} right
 * @returns {number} negative when left is older, 0 when equal in precedence, positive when newer
 */
export function compareVersions(left, right) {
  const parse = text => {
    const dash = text.indexOf("-")
    return { core: (dash < 0 ? text : text.slice(0, dash)).split(".").map(Number), pre: dash < 0 ? [] : text.slice(dash + 1).split(".") }
  }
  const a = parse(left), b = parse(right)
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i]
  // A release is newer than any of its prereleases.
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i]
    if (x === y) continue
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y)
    if (xn && yn) {
      if (Number(x) === Number(y)) continue
      return Number(x) - Number(y)
    }
    // A numeric identifier is older than an alphanumeric one; those compare in ASCII order.
    if (xn !== yn) return xn ? -1 : 1
    return x < y ? -1 : 1
  }
  return a.pre.length - b.pre.length
}

/**
 * @param {{ version: string, published: string, snapshot: string, event: string, ref: string, force: boolean }} input
 *   `published` is npm latest, empty when the registry gave no answer. `ref` is
 *   github.ref. `force` only words the reason: a dispatch on main deploys either way.
 * @returns {{ should_publish: boolean, should_deploy_site: boolean, reason: string }}
 * @throws {Error} when either version is unreadable. A registry that did not
 *   answer says nothing about what is published, so the run stops and neither
 *   publishes nor deploys.
 */
export function plan({ version, published, snapshot, event, ref, force }) {
  if (!isVersion(version)) throw new Error(`the compiler manifest version is unreadable: "${version}"`)
  if (!isVersion(published)) throw new Error(`npm did not answer with the published vibelang version (got "${published}"). Nothing is published or deployed; rerun when the registry answers.`)
  const order = compareVersions(version, published)
  if (order > 0) return { should_publish: true, should_deploy_site: true, reason: `candidate ${version} is ahead of npm latest ${published}` }
  const stay = reason => ({ should_publish: false, should_deploy_site: false, reason })
  const deploy = reason => ({ should_publish: false, should_deploy_site: true, reason })
  // The deploy-site job checks out the tip of the run's ref, so only main may reach it.
  if (ref !== main) return stay(`${ref || "an unknown ref"} is not main, and only main deploys the site without a publish`)
  if (event !== "push" && event !== "workflow_dispatch") return stay(`event ${event}`)
  // An older commit run again. Its version is never published, and the site is main's tip, which --deploy-tip confirms.
  if (order < 0) return deploy(`candidate ${version} is behind npm latest ${published} and is not published; main's tip deploys`)
  if (snapshot !== published) return deploy("publication snapshot is pending")
  if (event === "push") return deploy("every push to main deploys")
  return deploy(force ? "forced" : "every dispatch on main deploys: it may have replaced a pending push run")
}

/**
 * Whether the deploy-site job may deploy the main it checked out.
 * @param {{ tip: string, published: string, planned: string, deploying: string, ref: string }} input
 *   `tip` is the checked-out compiler manifest version; `planned` and
 *   `deploying` are the commit that triggered the run and the one checked out;
 *   `ref` is github.ref, the ref the job checked out.
 * @returns {string} what is deployed
 * @throws {Error} when the run is not on main, or the checked-out main carries
 *   a version npm does not serve: the site would describe an unpublished release.
 */
export function deployTip({ tip, published, planned, deploying, ref }) {
  if (ref !== main) throw new Error(`this run checked out ${ref || "an unknown ref"}, and only main's tip deploys the site`)
  if (!isVersion(published)) throw new Error(`the plan carried no published version (got "${published}")`)
  if (tip !== published) throw new Error(`main now carries candidate ${tip}, and npm serves ${published}. The push that landed ${tip} has its own run, which publishes and deploys. If none is queued, dispatch this workflow.`)
  if (!deploying) return `deploying main's tip for VibeLang ${published}; this run was triggered by ${planned || "an unknown commit"}`
  return deploying === planned
    ? `deploying ${deploying}, the commit that triggered this run`
    : `deploying ${deploying}, main's tip; ${planned || "the triggering commit"} is superseded and is contained in it`
}

// Compare real paths: run through a symlinked checkout, a plain comparison would skip the plan.
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const env = process.env
  try {
    if (process.argv[2] === "--deploy-tip") {
      const tip = JSON.parse(readFileSync("packages/compiler/package.json", "utf8")).version
      console.log(`Deploy: ${deployTip({ tip, published: env.PUBLISHED ?? "", planned: env.PLANNED ?? "", deploying: env.DEPLOYING ?? "", ref: env.REF ?? "" })}`)
    } else {
      const result = plan({
        version: env.VERSION ?? "", published: env.PUBLISHED ?? "", snapshot: env.SNAPSHOT ?? "",
        event: env.EVENT_NAME ?? "", ref: env.REF ?? "", force: env.FORCE_SITE_DEPLOY === "true"
      })
      if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `should_publish=${result.should_publish}\nshould_deploy_site=${result.should_deploy_site}\n`)
      console.log(`Plan: candidate=${env.VERSION} published=${env.PUBLISHED} snapshot=${env.SNAPSHOT || "none"} should_publish=${result.should_publish} should_deploy_site=${result.should_deploy_site} (${result.reason})`)
    }
  } catch (error) {
    console.error(`release plan: ${error.message}`)
    process.exit(1)
  }
}
