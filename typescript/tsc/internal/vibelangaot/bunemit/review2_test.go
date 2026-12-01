package bunemit

import "testing"

// These tests reproduce the second-round Astra findings against the Bun
// backend. Each expected line is what the same program prints under Effect 4.

// reviewArrowParamsSrc: a nested arrow inside an effect function keeps its
// default, rest and optional parameters.
const reviewArrowParamsSrc = `
effect function main(): void {
  const f = (x = 7) => x
  const g = (...xs: number[]) => xs.length
  const h = (a: number, b?: number) => b === undefined ? a : a + b
  console.log(f(), g(1, 2), h(1), h(1, 2))
}
runSync(main())
`

func TestReviewNestedArrowKeepsDefaultAndRestParams(t *testing.T) {
	_, out := runVibe(t, reviewArrowParamsSrc)
	expectOutput(t, out, "7 2 1 3")
}

// reviewAssignOrderSrc: an assignment evaluates its target's receiver, key
// and, for a compound operator, old value before the right-hand effect runs,
// and a logical assignment runs the right-hand effect only when it assigns.
const reviewAssignOrderSrc = `
error E { m: string }
let i = 0
let total = 1
let calls = 0
const a = [0, 0]
const first = { v: 0 }
const holder = { box: first }
effect function next(): number!E { i = 1; return 9 }
effect function addTen(): number!E { total = 100; return 10 }
effect function swap(): number!E { holder.box = { v: -1 }; return 5 }
effect function count(): number!E { calls = calls + 1; return 3 }
effect function main(): void!E {
  a[i] = try next()
  total += try addTen()
  holder.box.v = try swap()
  let some: number | undefined = 4
  some ??= try count()
  let none: number | undefined = undefined
  none ??= try count()
  let zero = 0
  zero ||= try count()
  console.log(a.join(","), total, first.v, holder.box.v, some, none, zero, calls)
}
runSync(main())
`

func TestReviewAssignmentEvaluatesTargetFirst(t *testing.T) {
	_, out := runVibe(t, reviewAssignOrderSrc)
	expectOutput(t, out, "9,0 11 5 -1 4 3 3 2")
}

// reviewErrorFieldOrderSrc: the fields of an unboxed error are evaluated in
// source order, before any register is written.
const reviewErrorFieldOrderSrc = `
error E { before: number, after: number }
let x = 0
function bump(): number { x = x + 1; return x }
effect function boom(): string!E { throw new E({ before: x, after: bump() }) }
effect function main(): string {
  return try (boom() catch (err) => err.before + "/" + err.after)
}
console.log(runSync(main()))
`

func TestReviewUnboxedErrorFieldsKeepSourceOrder(t *testing.T) {
	_, out := runVibe(t, reviewErrorFieldOrderSrc)
	expectOutput(t, out, "0/1")
}

// reviewIsPatternSrc: an `is` pattern with a binding in an `if` condition of
// an effect function, which the supported-subset table lists as compiling.
const reviewIsPatternSrc = `
data Shape {
  Circle { radius: number }
  Dot
}
effect function area(s: Shape): number {
  if (s is { _tag: "Circle", let radius }) return radius
  return 0
}
effect function main(): string {
  const a = try area(Shape.Circle({ radius: 2 }))
  const b = try area(Shape.Dot())
  return a + "/" + b
}
console.log(runSync(main()))
`

func TestReviewIsPatternInIfCompiles(t *testing.T) {
	_, out := runVibe(t, reviewIsPatternSrc)
	expectOutput(t, out, "2/0")
}
