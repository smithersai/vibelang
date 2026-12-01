package bunemit

import (
	"strings"
	"testing"
)

// TestWorkerCopiesOnlyReachableHelpers checks that the Worker module declares
// the plain helpers its kernels call and no others: a helper that reads main
// module state, like record, would not resolve in the Worker.
func TestWorkerCopiesOnlyReachableHelpers(t *testing.T) {
	out := emitPool(t, `
const events: string[] = []
function record(event: string): void { events.push(event) }
function mix(a: number, i: number): number { return (a * 33 + i) | 0 }
function step(a: number, i: number): number { return mix(a, i) }
effect function chunk(n: number, work: number): number {
  let acc = n
  for (let i = 0; i < work; i++) { acc = step(acc, i) }
  return acc
}
effect function main(): number[] {
  record("start")
  const r = try.all [chunk(1, 10), chunk(2, 20)]
  return [r[0], r[1]]
}
console.log((await runPromise(main())).join(","))
`)
	if out.WorkerTS == "" {
		t.Fatal("expected try.all of a Sendable kernel to emit a Worker module")
	}
	for _, want := range []string{"function step(", "function mix("} {
		if !strings.Contains(out.WorkerTS, want) {
			t.Errorf("Worker module missing reachable helper %q", want)
		}
	}
	if strings.Contains(out.WorkerTS, "function record(") {
		t.Errorf("Worker module copies unreachable helper record, which reads main-module state:\n%s", out.WorkerTS)
	}
}
