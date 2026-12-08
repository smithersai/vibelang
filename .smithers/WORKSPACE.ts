import { Smithers as S } from "@smthrs/targets"

// Repository build tools are installed under .smithers/.
export const runtime = S.Runtime.Node({ version: ">=26.4.0" })

export const Workspace = S.Workspace("vibelang", {
  repository: "git+https://github.com/smithersai/vibelang.git",
  cache: S.Cache({
    directory: ".flows",
    // Shared Smithers Cloud object store (https://build.smithers.sh).
    // Split read/write credentials enforce the cache trust model:
    // - Non-maintainers and unreviewed PRs may read shared cache hits freely
    //   and run untrusted builds locally or in untrusted sandboxes, but the
    //   server refuses PUT/DELETE with the read token (HTTP 403) so untrusted
    //   results can never poison trunk cache keys or skip gates.
    // - Only trusted maintainer/controlled-sandbox post-merge jobs on `main`
    //   hold SMITHERS_CACHE_WRITE_TOKEN (via the main-only `cache-publish` env).
    remote: S.RemoteCache.make({
      endpoint: "https://build.smithers.sh",
      read: S.Secret("SMITHERS_CACHE_READ_TOKEN"),
      write: S.Secret("SMITHERS_CACHE_WRITE_TOKEN")
    })
  }),
  runtime,
  packageManager: S.PackageManager.Pnpm({ version: "11.25.0", runtime }),
  nodeModules: S.Npm.NodeModules({ packageJson: S.file("//.smithers/package.json") }),
  host: S.Host({ bins: ["node", "bun", "jj", "npm", "pnpm"] }),
  discovery: {prune:[".cache",".uphill","node_modules",".jj",".flows","dist",".vscode-test","target"]}
})
