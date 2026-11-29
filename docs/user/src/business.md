# Business enquiries

Build reliable TypeScript systems, custom business ontology DSLs, and durable workflow pipelines — with the team building VibeLang.

VibeLang solves the hardest tradeoff in language engineering: giving your domain compiler-checked syntax and invariants **without losing TypeScript's shared tooling** (editors, bundlers, linters, formatters, test runners, source maps, and npm packages). Whether you want strategic guidance, hands-on embedded engineering, or to build entirely on your own with our open-source stack, we offer three ways to work with us.

> **Fastest way to start:** **[Book a 30-minute technical scoping call](https://intake.vibelang.sh/book)** (3 quick intake questions, direct calendar slot, no sales gatekeepers) or email **[will@vibelang.sh](mailto:will@vibelang.sh?subject=VibeLang%20Business%20Enquiry)** directly for async enquiries.

## 1. Consulting: business ontologies, DSLs, and workflow pipelines

Work directly with VibeLang's architects to design the right domain model, syntax, compiler diagnostics, and Effect-backed workflow architecture before writing production code.

**Best for:** Engineering leaders, platform teams, and AI-native product teams evaluating where a custom domain superset or durable workflow layer will have the highest ROI.

**What we cover:**

- **Business ontology design:** Turning scattered schemas, authorization rules, PII policies, and entity state machines into a coherent, compiler-checkable domain model ([Vibe a Lang guide](vibelang-features/vibe-a-lang.md)).
- **DSL & compiler architecture:** Deciding what belongs in syntax vs. libraries, avoiding alien-syntax thinking-token penalties ([Benchmarks](vibelang-features/benchmarks.md)), and keeping full TypeScript tooling intact.
- **Durable workflow & agent pipeline design:** Structuring retries, idempotency, human-in-the-loop waits, capability boundaries, and deterministic verification around Effect and VibeLang.
- **Migration & rollout roadmaps:** Incremental, file-by-file adoption plans for existing TypeScript and Effect monorepos.

[Book a consulting scoping call →](https://intake.vibelang.sh/book/consulting)

## 2. Forward deployed engineering

Embed VibeLang engineers directly inside your team to architect, build, test, and ship your business ontology DSLs, custom compiler extensions, and workflow pipelines into production.

**Best for:** Organizations that want a dedicated domain language, ontology compiler, or production Effect/VibeLang workflow platform shipped quickly with zero tooling gaps.

**What we build inside your team:**

- **Custom VibeLang domain supersets:** Contextual grammar extensions, domain type checks (tenant isolation, PII boundaries, legal state transitions, conservation checks, policy enforcement), and ~120 ms compile-time diagnostics tailored to your business rules.
- **End-to-end toolchain integration:** Native LSP editor support (VS Code, Cursor, Neovim, Zed), bundler plugins (Vite, Vitest, webpack, Rolldown, esbuild, Bun, Metro), ESLint/Oxlint/dprint/Prettier integration, and coding-agent hooks (`vibe agents init`, human ↔ machine conversion).
- **Production workflow pipelines:** End-to-end durable execution pipelines, typed service layers, observability, and automated conformance/fuzz test suites matching VibeLang's own compiler rigor.
- **Team enablement & handoff:** Pairing with your engineers, internal documentation, and custom agent skills so your team owns and evolves the platform after launch.

[Book a Forward Deployed Engineering call →](https://intake.vibelang.sh/book/fde)

## 3. Self-serve open source

VibeLang is open source under the **Apache-2.0** license. Every compiler feature, runtime package, editor integration, benchmark suite, and guide is free to use and extend on your own.

**Start building today:**

- **Learn the language:** [Welcome to Vibe](001-onboarding.md), [Cheat sheet](vibelang-features/115-cheat-sheet.md), and [Vibe for Effect users](vibelang-features/114-vibelang-for-effect-users.md).
- **Design your own ontology DSL:** [Vibe a Lang: Building Ontology & Domain DSLs](vibelang-features/vibe-a-lang.md) and the formal [Language Specification](../../design/src/000-intro.md).
- **Optimize human + agent loops:** [Benchmarks: humans and agents](vibelang-features/benchmarks.md), [Human & machine syntax mode](vibelang-features/machine-mode.md), and [Coding agents setup](setup/coding-agents.md).
- **Set up your stack:** [Set up Vibe](setup.md) covers new and existing projects, Vite, Vitest, React, Vue, Svelte, Effect UI, Cloudflare Workers, and all major editors.

## Get in touch

Interested in **Consulting** or **Forward Deployed Engineering**? Reach out directly to Will Cory and the VibeLang team:

- **Book a 30-minute scoping call:** [intake.vibelang.sh/book](https://intake.vibelang.sh/book)
- **Email directly (async):** [will@vibelang.sh](mailto:will@vibelang.sh?subject=VibeLang%20Business%20Enquiry)
- **GitHub:** [@roninjin10](https://github.com/roninjin10) or open a thread in [smithersai/vibelang Discussions](https://github.com/smithersai/vibelang/discussions)

When booking or emailing, three short answers help us make the first call immediately technical:

1. **Team size:** Roughly how many engineers will use the ontology DSL or workflow platform.
2. **Current stack:** Runtime, bundler, monorepo setup, existing Effect usage, and coding-agent tooling.
3. **Target goal:** Whether you want Consulting, Forward Deployed Engineering, or a scoped proof-of-concept — and the domain invariants or pipelines you want enforced first.
