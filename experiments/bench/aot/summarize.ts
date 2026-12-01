// Summarizes the runs that run.sh wrote: <runner>.<i>.txt. Fails when two
// runners disagree on a benchmark's sample or checksum.
const [runsArg, ...runners] = process.argv.slice(2)
const runs = Number(runsArg)
const row = /^(.+?) +ms= \S+ ns\/op= (\S+) (sample= .*)$/
const ns = new Map<string, Map<string, number[]>>()
const results = new Map<string, string>()
const order: string[] = []
for (const runner of runners) {
  for (let i = 1; i <= runs; i++) {
    const text = await Bun.file(`${runner}.${i}.txt`).text()
    for (const line of text.trim().split("\n")) {
      const m = row.exec(line)
      if (!m) throw new Error(`${runner} run ${i}: unexpected line ${JSON.stringify(line)}`)
      const [, name, value, result] = m
      if (!ns.has(name)) {
        ns.set(name, new Map())
        order.push(name)
      }
      const seen = results.get(name)
      if (seen !== undefined && seen !== result) throw new Error(`${name}: ${runner} printed ${result}, expected ${seen}`)
      results.set(name, result)
      const perRunner = ns.get(name)!
      perRunner.set(runner, [...(perRunner.get(runner) ?? []), Number(value)])
    }
  }
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)} ms` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} µs` : `${n.toFixed(1)} ns`)
console.log(`| Benchmark | ${runners.join(" | ")} | aot-bun vs effect-jit | aot-bun vs effect-compiled |`)
console.log(`| --- | ${runners.map(() => "---:").join(" | ")} | ---: | ---: |`)
for (const name of order) {
  const m = new Map([...ns.get(name)!].map(([r, xs]) => [r, median(xs)]))
  const speed = (base: string) => `${(m.get(base)! / m.get("aot-bun")!).toFixed(1)}x`
  console.log(`| ${name} | ${runners.map((r) => fmt(m.get(r)!)).join(" | ")} | ${speed("effect-jit")} | ${speed("effect-compiled")} |`)
}
console.log(`\nAll runners printed identical samples and checksums for ${order.length} benchmarks.`)
