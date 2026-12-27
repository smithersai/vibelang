import { release } from "./release.mjs"
export { predictions } from "./release.mjs"

export const project = release(process.env.VIBELANG_ARCHIVED_COMPILER, "0.0.16", [
  ["vibelang-runtime", "0.0.16", process.env.VIBELANG_ARCHIVED_RUNTIME],
  ["effect", "4.1.6", process.env.VIBELANG_ARCHIVED_EFFECT]
])
