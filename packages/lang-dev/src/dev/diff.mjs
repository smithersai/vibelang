// A line diff for `fmt` and `test` output: the common prefix and suffix are trimmed, the middle is aligned by its
// longest common subsequence (capped, past which the middle is shown as removed then added), and printed with
// `-`/`+` markers and up to `context` unchanged lines around each change.
export function lineDiff(before, after, options = {}) {
  const a = before.split("\n"), b = after.split("\n"), context = options.context ?? 2
  let head = 0, tail = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail), ops = []
  if (x.length * y.length <= 4_000_000) {
    const lcs = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1))
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    let i = 0, j = 0
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) ops.push([" ", x[i++]]), j++
      else if (i < x.length && (j === y.length || lcs[i + 1][j] >= lcs[i][j + 1])) ops.push(["-", x[i++]])
      else ops.push(["+", y[j++]])
    }
  } else ops.push(...x.map((l) => ["-", l]), ...y.map((l) => ["+", l]))
  const all = [...a.slice(0, head).map((l) => [" ", l]), ...ops, ...a.slice(a.length - tail).map((l) => [" ", l])]
  const show = all.map((op, k) => all.slice(Math.max(0, k - context), k + context + 1).some((o) => o[0] !== " "))
  const lines = []
  all.forEach((op, k) => {
    if (show[k]) lines.push(`${op[0]} ${op[1]}`)
    else if (show[k - 1]) lines.push("  ...")
  })
  return { added: ops.filter((o) => o[0] === "+").length, removed: ops.filter((o) => o[0] === "-").length, text: lines.join("\n") }
}
