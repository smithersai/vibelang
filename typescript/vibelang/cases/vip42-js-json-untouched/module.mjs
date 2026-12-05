// @vibe
/** @param {number} n */
export function plainModule(n) {
  if (n < 0) throw new Error("negative")
  return n
}
