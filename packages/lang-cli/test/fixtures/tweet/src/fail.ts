// Host helpers that must throw or touch process globals, kept in TypeScript (a .vibe file may do neither at top level).

/** Throws an Error: the boom cases call it from a language-file host line to prove the source-map chain. */
export function failHere(message: string): never {
  throw new Error(message)
}

/**
 * With VIBE_LANG_FRAME_PROBE=1, installs a custom Error.prepareStackTrace that prints every frame's file, line and
 * column to stderr, then loads one more module so the compiler's frame mapper wraps the custom formatter.
 */
export async function installFrameProbe(): Promise<void> {
  if (process.env.VIBE_LANG_FRAME_PROBE !== "1") return
  Error.prepareStackTrace = (error: Error, frames: NodeJS.CallSite[]) => {
    process.stderr.write(`frame-probe: ${frames.map((frame) => `${frame.getFileName()}:${frame.getLineNumber()}:${frame.getColumnNumber()}`).join(" | ")}\n`)
    return `${error}\n${frames.map((frame) => `    at ${frame}`).join("\n")}`
  }
  await import("./ProbeTick.vibe")
}
