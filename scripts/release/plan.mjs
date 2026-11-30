#!/usr/bin/env node
// Decides what the "Release and Deploy" workflow does for one run on main:
//
//   node scripts/release/plan.mjs               the plan job
//   node scripts/release/plan.mjs --deploy-tip  the deploy-site job, after it checks out main
//
// The plan reads VERSION (the compiler manifest), PUBLISHED (npm latest),
// SNAPSHOT (docs/tools/release-publication-snapshot.json), EVENT_NAME and
// FORCE_SITE_DEPLOY, and appends should_publish and should_deploy_site to
// $GITHUB_OUTPUT.
//
// Every push to main at the published version deploys the site. No path list
// and no commit range decide it: a list misses files the build reads, and a
// range misses the commits of a queued run that a later push replaced.
//
// The runs are serialized, and their order is not guaranteed. So the
// deploy-site job checks out main's tip when it starts, not the commit that
// triggered it, and --deploy-tip confirms that tip still carries the published
// version. Whichever run goes last deploys the newest main.
import { appendFileSync, readFileSync, realpathSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const isVersion = text => /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(text)

/**
 * @param {{ version: string, published: string, snapshot: string, event: string, force: boolean }} input
 *   `published` is npm latest, empty when the registry gave no answer.
 * @returns {{ should_publish: boolean, should_deploy_site: boolean, reason: string }}
 * @throws {Error} when either version is unreadable. A registry that did not
 *   answer says nothing about what is published, so the run stops and neither
 *   publishes nor deploys.
 */
export function plan({ version, published, snapshot, event, force }) {
  if (!isVersion(version)) throw new Error(`the compiler manifest version is unreadable: "${version}"`)
  if (!isVersion(published)) throw new Error(`npm did not answer with the published vibelang version (got "${published}"). Nothing is published or deployed; rerun when the registry answers.`)
  if (version !== published) return { should_publish: true, should_deploy_site: true, reason: `candidate ${version} is not npm latest` }
  if (snapshot !== published) return { should_publish: false, should_deploy_site: true, reason: "publication snapshot is pending" }
  if (event === "push") return { should_publish: false, should_deploy_site: true, reason: "every push to main deploys" }
  if (event === "workflow_dispatch") return { should_publish: false, should_deploy_site: force, reason: force ? "forced" : "dispatch without force_site_deploy" }
  return { should_publish: false, should_deploy_site: false, reason: `event ${event}` }
}

/**
 * Whether the deploy-site job may deploy the main it checked out.
 * @param {{ tip: string, published: string, planned: string, deploying: string }} input
 *   `tip` is the checked-out compiler manifest version; `planned` and
 *   `deploying` are the commit that triggered the run and the one checked out.
 * @returns {string} what is deployed
 * @throws {Error} when the checked-out main carries a version npm does not
 *   serve: the site would describe an unpublished release.
 */
export function deployTip({ tip, published, planned, deploying }) {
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
      console.log(`Deploy: ${deployTip({ tip, published: env.PUBLISHED ?? "", planned: env.PLANNED ?? "", deploying: env.DEPLOYING ?? "" })}`)
    } else {
      const result = plan({
        version: env.VERSION ?? "", published: env.PUBLISHED ?? "", snapshot: env.SNAPSHOT ?? "",
        event: env.EVENT_NAME ?? "", force: env.FORCE_SITE_DEPLOY === "true"
      })
      if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `should_publish=${result.should_publish}\nshould_deploy_site=${result.should_deploy_site}\n`)
      console.log(`Plan: candidate=${env.VERSION} published=${env.PUBLISHED} snapshot=${env.SNAPSHOT || "none"} should_publish=${result.should_publish} should_deploy_site=${result.should_deploy_site} (${result.reason})`)
    }
  } catch (error) {
    console.error(`release plan: ${error.message}`)
    process.exit(1)
  }
}
