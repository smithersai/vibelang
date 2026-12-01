# Agent and Human Syntax Benchmark

This directory stores the committed results (`results.json`) behind [Benchmarks: humans and agents](../../src/vibelang-features/benchmarks.md).

## What is measured

1. **Offline 30-task reference & fault-control baseline (`benchmark-30/v1`):**
   - 30 paired Effect 4 tasks across 6 categories: Typed Errors & Recovery, Services & Layers, Structured Concurrency, Resource Safety & Streams, Platform & Boundary Soundness, and Effect UI Components.
   - 5 syntax representations verified `30/30` end-to-end (150 verified reference solutions total): Effect 4 TypeScript (`effect-ts`), Human VibeLang (`vibe-human`), compact TypeScript-shaped Vibe (`vibe-micro`), indent-delimited Vibe (`vibe-toon`), and S-expression Lisp-Vibe (`vibe-sexpr`), plus `30/30` lossless round-trip verification and `30/30` fault-injection controls (`18` compile-time diagnostics, `12` runtime behavioral checks).
   - Static token footprints measured with OpenAI's `o200k_base` and `cl100k_base` tokenizers (`js-tiktoken 1.0.21`) and gzip byte counts.
2. **Live cached-skill coding-agent trials (`342` total trials):**
   - Models tested with identical task prompts, up to 2 turns (turn 1 generation + turn 2 compiler/test feedback), and warm prompt-cached language guides (Effect 4 TypeScript guide vs. VibeLang skill vs. experimental compact/alien syntax guides):
     - `claude-sonnet-5-5`: 22 tasks × 6 syntaxes (18 standard + 4 multi-feature hard tasks)
     - `claude-haiku-5-5`: 22 tasks × 6 syntaxes
     - `gpt-6.2-sol`: 10 tasks × 6 syntaxes (6 standard + 4 hard tasks)
     - Bidirectional Read + Edit on `claude-sonnet-5-5`: 3 multi-step modification tasks × 6 syntaxes
   - Includes a second-iteration TypeScript-shaped compact variant (`vibe-prime`) that removes the top compiler footguns discovered in round 1 (`try` + `catch` composition and bare `: T` return types on `effect` functions).

## Pinned environment

- **VibeLang compiler:** `0.0.15` (built from checkout)
- **Effect:** `effect@4.1.6`
- **TypeScript baseline:** `typescript@5.9.3` (`strict: true`, `module: NodeNext`)
- **Tokenizer:** `o200k_base` (`js-tiktoken 1.0.21`)
- **Host:** macOS arm64, measured 2026-11-28

## Reproduce

Build the native compiler and runtime from a checkout, then run the offline 30-task suite and syntax study harness:

```sh
sh scripts/build-vibelang.sh
(cd packages/runtime && bun install --frozen-lockfile && bun run build)

# 1. Verify all 30 VibeLang, Effect TS, and fault-control references (90 checks)
node .smithers/evals/agent-evals/benchmark-30/verify.mjs

# 2. Verify all 5 syntax representations across all 30 tasks (150 checks)
node .smithers/evals/agent-evals/benchmark-30/clanker-study/verify-refs.mjs

# 3. Verify VIP-82 native compiler human <-> machine 2-way conversion, byte-identical .d.ts,
#    equivalent JS (same tokens once layout and trailing commas are set aside), expected runtime
#    output, --syntax EK3014 enforcement, and exact token counts. It lists the 5 of 30 tasks whose
#    JavaScript differs in layout under jsLayoutDifferences (see results.json) without failing.
#    Unit tests of its checks: node --test docs/user/benchmarks/agent-syntax/machine-mode-checks.test.mjs
VIBELANG_BINARY=/path/to/vibelang node docs/user/benchmarks/agent-syntax/verify-machine-mode.mjs

# 4. Run live cached-skill agent trials (requires configured model CLI / API access)
node .smithers/evals/agent-evals/benchmark-30/clanker-study/runner.mjs \
  --provider=claude --model=sonnet --langs=effect-ts,vibe-human,vibe-prime
```

## Limits

- Live LLM pass rates, thinking tokens, and wall-clock latency vary across model releases, prompt-cache state, and server load. The committed `results.json` records a single dated snapshot (`2026-11-28`), not a permanent guarantee.
- Both VibeLang and the experimental syntaxes ran with zero fine-tuning (prompt-cached in-context skills only) against TypeScript and Effect patterns heavily represented in model pretraining data.
- `o200k_base` token counts reflect OpenAI's tokenizer; Anthropic and other model tokenizers count differently.
- Category 6 (`effect-ui`) models pure TEA/Elm component architecture offline without browser DOM dependencies.
