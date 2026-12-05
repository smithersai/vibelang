import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

// Nightly Go compiler fuzz campaign for smithersai/vibelang (#471 / #476).
// Moves hand-rolled crontab fuzzing (typescript/tsc/internal/vibelangfuzz/nightly.sh)
// onto durable Smithers Cloud scheduled jobs.

const prepareFuzzEnv = [
  "(cd experiments && bun install --frozen-lockfile)",
  "(cd packages/runtime && bun install --frozen-lockfile && bun run build)",
  "ts7_version=$(node -p 'JSON.parse(fs.readFileSync(process.argv[1], \"utf8\")).devDependencies.typescript' packages/ts-mapper/package.json 2>/dev/null || node -e 'const fs=process.getBuiltinModule(\"node:fs\"); console.log(JSON.parse(fs.readFileSync(\"packages/ts-mapper/package.json\", \"utf8\")).devDependencies.typescript)')",
  "npm install --prefix \"packages/ts-mapper/test/.cache/typescript-$ts7_version\" --no-audit --no-fund --silent \"typescript@$ts7_version\""
].join(" && ")

const fuzzPreflight = CiJob.make("fuzz-preflight", {
  steps: [
    {
      name: "check-gofmt-fuzz",
      run: "out=$(gofmt -l typescript/tsc/internal/vibelangfuzz); test -z \"$out\" || { echo \"Unformatted fuzz files:\"; echo \"$out\"; exit 1; }"
    },
    {
      name: "check-fuzz-scripts",
      run: "test -f typescript/tsc/internal/vibelangfuzz/campaign.sh && go version"
    }
  ]
})

const fuzzSeeds = CiJob.make("fuzz-seeds", {
  needs: ["fuzz-preflight"],
  steps: [
    { name: "prepare-env", run: prepareFuzzEnv, timeoutSeconds: 600 },
    {
      name: "run-all-seeds",
      run: "EFFECT_NODE_MODULES=\"$PWD/experiments/node_modules\" VIBELANG_FUZZ_REQUIRE=1 VIBELANG_FUZZ_SEEDS=all VIBELANG_FUZZ_HANG=120s sh -c 'cd typescript/tsc && go test -count=1 -timeout 45m ./internal/vibelangfuzz/'",
      timeoutSeconds: 2700
    }
  ]
})

const fuzzCampaign = CiJob.make("fuzz-campaign", {
  needs: ["fuzz-seeds"],
  steps: [
    { name: "prepare-env", run: prepareFuzzEnv, timeoutSeconds: 600 },
    {
      name: "run-campaign",
      run: "mkdir -p .cache/nightly-fuzz && EFFECT_NODE_MODULES=\"$PWD/experiments/node_modules\" VIBELANG_FUZZ_HANG=120s CAMPAIGN_OUT=\"$PWD/.cache/nightly-fuzz\" CAMPAIGN_PARALLEL=\"${NIGHTLY_PARALLEL:-4}\" sh typescript/tsc/internal/vibelangfuzz/campaign.sh \"${NIGHTLY_TARGET_TIME:-15s}\"",
      timeoutSeconds: 3600
    },
    {
      name: "race-smoke",
      run: "EFFECT_NODE_MODULES=\"$PWD/experiments/node_modules\" CGO_ENABLED=1 VIBELANG_FUZZ_REQUIRE=1 sh -c 'cd typescript/tsc && go test -race -short -count=1 ./internal/vibelangfuzz/...'",
      timeoutSeconds: 1800
    }
  ]
})

export default Flow.make("nightly-fuzz", {
  description: "Run the nightly Go compiler fuzz seed corpus, bounded fuzz campaign, and race check on Smithers Cloud (#471, #476).",
  capabilities: ["sandbox:job"],
  modelInvocable: true,
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({
    fuzzPreflight: CiJob.Result,
    fuzzSeeds: CiJob.Result,
    fuzzCampaign: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      fuzzPreflight: fuzzPreflight.call(run),
      fuzzSeeds: fuzzSeeds.call(run),
      fuzzCampaign: fuzzCampaign.call(run)
    })
})
