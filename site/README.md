# VibeLang documentation site

The site at [vibelang.sh](https://vibelang.sh) is built with [Vocs](https://vocs.dev). The home page source is `src/index.mdx`. The user guides come from `../docs/user`, and `sidebar.ts` comes from its `inventory.md`. Run the commands below from `site/`; `npm run deploy` deploys the site from here.

## Update the pages

```bash
node scripts/sync-user-docs.mjs ../docs/user
```

The script replaces every page in `src/pages` except `_root.css`, `proposals.mdx`, `spec/`, and `vips/`. It copies `src/index.mdx` to `src/pages/index.mdx`, rewrites `sidebar.ts`, and converts the Markdown that MDX rejects. Each page keeps its source path: `docs/user/src/error-management/014-expected-errors.md` becomes `/error-management/014-expected-errors`. Edit the source docs, not the generated pages, and run the script again. Production builds sync both sets of pages automatically after measuring kernel facts. `vibe.tmLanguage.json` is the grammar from the language repository's `editors/vscode/syntaxes/VibeLang.tmLanguage.json`; it highlights `vibe` code blocks.

## Add a video

Put `name.mp4` (H.264 and AAC, `-movflags +faststart`) and its poster `name.jpg` in `public/videos/`, then put `![One-line caption](/videos/name.mp4)` on its own line in the page's source Markdown. The sync writes an HTML5 player with controls, metadata-only preloading and no autoplay; the Markdown copies for agents drop the line. The home page, `src/index.mdx`, holds the player markup directly.

## Update the specification

```bash
node scripts/sync-spec-docs.mjs ../docs --facts <facts.json>
node scripts/sync-user-docs.mjs ../docs/user
```

The specification importer validates the Specification inventory and writes eight chapters and two appendices, plus the introduction at `src/pages/spec/index.mdx`, and `spec-sidebar.ts`. Its shared Markdown converter escapes MDX syntax while preserving code. Proposed blocks become info callouts; Not designed yet blocks become warning callouts. Bare fragments resolve to their owning chapter, with missing or ambiguous targets rejected. A link to another file in the language repository keeps only its text, so the importer needs a full checkout to confirm that the file exists.

The facts JSON must supply `testCount`, `testFiles`, and `kernelLines` as nonnegative integers (or integer strings), taken from a real language repository test run. Example facts are for build verification only and must be replaced before publishing. Unknown or missing placeholders fail before pages are written. Syncing user docs after the spec exists changes specification links to local routes and preserves the spec pages and its independent sidebar. Without the spec, user sync retains its existing external links.

## Development

```bash
npm ci
npm run dev
```

The local site is available at `http://localhost:5173`.

## Production build

```bash
npm run build
npm run preview
```

Vocs checks internal links during the production build, and a dead link fails it. docs/tools/check-site.ts then validates built page and heading targets and self-contained images. Generated output is written to `dist/`. The prebuild hook runs the kernel law suite, or reuses the receipt of a passing run with the same inputs (`docs/tools/kernel-facts.ts`), and syncs both doc sets. The postbuild hook writes Markdown copies and llms.txt to dist/public using docs/tools/markdown.ts, normalizes Vocs build metadata to repo-relative paths, and runs the unchanged publication leak scan over dist/. Synthetic playground paths and IPs use public examples. The postbuild also adds the overview and VIP pages to llms.txt with their Markdown copies. Run npm run test:llms after building.

### Browser contrast check

After installing dependencies, install Chromium once and test the built site:

```sh
npx playwright install chromium
npm run build
npm run test:contrast
```

The check serves `dist/public` on a temporary loopback port and routes Vocs' public base URL to that build. It loads the home page, Welcome and the cheat sheet in light and dark themes, requires zero axe color-contrast violations with no exceptions, and measures the copy button's text, icon, keyboard focus, clipboard success/error feedback, and interaction states. It also measures the site's hero text and gradient, the alpha banner, and every code text color against its rendered background, including inactive tabs. Banner and code text require at least 4.5:1 in both themes. The install panel is also checked from 320px through desktop widths, on both sides of each responsive breakpoint, in both themes. The built home page must keep npm and Bun commands visible, selectable and within the viewport. The cheat sheet is also audited after scrolling to its first code block, when the outline's Return to top control appears. `docs/tools` tests build the site and run this check during release validation; Chromium is required, and a missing browser fails with Playwright's install instructions.

Set `CONTRAST_ARTIFACTS` to save 1366px home and first-code-block cheat sheet screenshots in each theme, plus `contrast.json` with all measured colors, failures and axe findings. `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` selects an existing Chromium.

The selected outline link is also audited at 1376px and 1440px in both themes, where wide layouts use the accent color.

`scripts/wordmark-ink.test.mjs` screenshots the home wordmark from 390px to 1440px, in the site font stack and its `sans-serif` fallback, and requires the gradient to cover every pixel of glyph ink. Set `WORDMARK_ARTIFACTS` to a directory to keep the screenshots.

### Temporary Vocs search accessibility patch

[`#1`](https://github.com/smithersai/vibelang/issues/1) tracks the search combobox's missing active-result relationship. npm has no native `patchedDependencies` mechanism here. The checked-in patch targets Vocs 2.8.5's `Search.tsx`; npm's `postinstall`, `prebuild` and `predev` hooks apply it with exact version/source checks and zero patch fuzz. The script recompiles only that module because Vocs loads its shipped `dist` JavaScript. It preserves the upstream [MIT license](https://github.com/wevm/vocs/blob/main/LICENSE), package and normal Vocs commands. Node, the existing TypeScript dependency, and the standard `patch` utility are required.

The hook is idempotent and refuses borrowed/symlinked Vocs files or unreviewed source/compiled changes. A workspace borrowing another checkout's dependencies needs its own Vocs directory before running these hooks; shared dependencies must stay unchanged. `node --test scripts/patch-vocs-search.test.mjs` checks these guards. With an existing Playwright installation, run `BASE_URL=http://localhost:4173 PLAYWRIGHT_MODULE=./node_modules/playwright/index.mjs node scripts/verify-search-accessibility.mjs` against the built preview. It checks selection linkage, changed and empty results, responsive instances, dismissal, recent results, and navigation. Omit `BASE_URL` to reproduce against production.

Remove the patch and lifecycle hooks when an [upstream Vocs Search](https://github.com/wevm/vocs/blob/main/src/react/internal/Search.tsx) release provides unique result/listbox IDs and `aria-activedescendant`, then update the pinned version and run the keyboard/browser regressions. Published 2.10.3 still lacked this relationship when checked on 2026-10-18.

## Social card

`public/social-card.svg` is the outlined source for the 1200×630 social card, using the mark from `public/logo-light.svg`. From `site/`, run `npm run social-card` to reproduce `public/social-card.png` with the pinned renderer and no system fonts. Keep the PNG under 300 KB. The built-site check requires social image URLs and their metadata on every HTML page.

## Deploy

Before planning or deploying, check the real Alchemy CLI imports, construct the
stack without credentials, and type-check it:

```sh
npm run test:infrastructure
npm run typecheck
```

These checks run during docs validation and the deployment dry run. The import
check does not evaluate the stack or contact Cloudflare.


From the repository root, build and run every publication check:

```sh
sh scripts/deploy-docs.sh --dry-run
sh scripts/deploy-docs.sh
```

The second command deploys vibelang.sh through npm run deploy in site/.
alchemy.run.ts serves dist/public as a static-assets Worker and keeps state
in Cloudflare. Both deployment and planning require CLOUDFLARE_ACCOUNT_ID
and CLOUDFLARE_API_TOKEN with Workers Scripts Edit, domain/zone routing access,
and Account Secrets Store Edit. Cloudflare manages the state-store credentials.

Deploy the retired-domain redirect Worker separately from the repository root:

```sh
bunx wrangler@4.151.1 deploy --config docs/redirect/wrangler.jsonc
```

It needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN with Workers Scripts
Edit and access to the configured domains. Every configured retired domain
returns a 301 to https://vibelang.sh at the same path and query. A final .html
is removed, and /index.html maps to /. No redirect is deployed by the site pipeline.


### Temporary Vocs LLM build cache patch

`npm ci` also applies the [Vocs 2.8.5 LLM build cache patch](patches/vocs-2.8.5-llms-build-cache.patch). Vocs calls its Markdown/LLM export hook for each bundler environment. The patch computes that content once for a resolved production build and writes every output again for each environment, including after an output directory is emptied. It preserves `llms-full.txt`, `llms.txt` and the per-page `assets/md/` files; VibeLang's postbuild Markdown generator replaces only the release-notes section in `llms-full.txt` with notes for the selected release, using the same snapshot as the per-page Markdown. It links to earlier versions on the release-notes page, which preserves complete published history. Every other Vocs section, including VIPs and the home page, stays intact.

Watch builds bypass the cache, a new resolved build clears it, and a failed generation can be retried. The installer checks the pinned version and reviewed source/runtime hashes, recompiles the runtime and source map from the patched source, and refuses borrowed dependencies. Run `node --test scripts/patch-vocs-llms.test.mjs` after installing the site's dependencies. Review the pin, patch and hashes together when upgrading Vocs.

### Temporary Vocs outline markup patch

The pinned Vocs outline renders a decorative position marker directly inside its list. The install, development and build hooks change it to an aria-hidden presentational list item and recompile that module. The patch checks the reviewed source and runtime hashes, refuses borrowed dependencies and keeps the upstream MIT license in the package. Remove it when a Vocs upgrade supplies valid list markup. The browser regression checks list semantics and heading navigation in both themes.

### Temporary Vocs navigation label patch

The navigation patch names the top menu and documentation sidebar, and the outline patch names the page outline. Its browser regression checks distinct navigation landmarks in both themes. The same source/runtime integrity and dependency ownership checks apply. Run `npm ci` after changing a patch so the reviewed upstream files are restored before patching.

The ESLint and Vitest recordings are reproduced with `node scripts/record-ecosystem.mjs`. Their fixtures and command receipts are in `videos/ecosystem`.

The pinned Vocs route filter runs with `node scripts/patch-vocs-routes.mjs` during installation, development and production preparation. It excludes `.d.ts` modules from built-in and project page discovery, including middleware discovery. Source and compiled modules are checked together before either is changed; an unknown version or modified artifact stops preparation. A generated fixture checks that declaration neighbours neither create routes nor shadow real pages.

### Temporary Vocs page landmark patch

The layout patch places the header, home link and release notice in named landmarks. The browser regression checks all page content belongs to a landmark, and that dismissing the release notice still persists after reload, at mobile and desktop widths in both themes. The same reviewed source/runtime checks and dependency ownership rules apply.

### Temporary Vocs missing-page landmark patch

The missing-page patch gives the error content a main landmark. Its browser regression checks phone and desktop widths in both themes, then follows the home link. The install, development and build hooks use the same reviewed source/runtime hashes and dependency ownership checks as the outline patch. Run `npm ci` to restore upstream files after changing a patch.

### Temporary Vocs table keyboard patch

The MDX table wrapper has `tabIndex={0}` and a visible focus outline, so keyboard users can reach overflowing columns with the arrow keys. The browser regression checks Tab, Shift+Tab and horizontal scrolling at phone widths, plus focus on desktop, in both themes. The install, development and build hooks apply the same pinned-version, source/runtime hash and dependency ownership checks as the other Vocs patches.
