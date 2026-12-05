package aotcheck

import "testing"

// unloweredForms holds one minimal program per form the supported-subset
// table lists as a diagnostic, with the code it must produce and a fragment
// of the diagnostic that shows it points at that form.
var unloweredForms = []struct {
	name, src, code, fragment string
}{
	{
		name: "effect arrow in object literal", code: CodeSyntax, fragment: "emit: effect (input: number)",
		src: `const handlers = {
  emit: effect (input: number) => { return input + 1 }
}
effect function main(): number {
  return try handlers.emit(1)
}
console.log(runSync(main()))
`,
	},
	{
		name: "effect method in object literal", code: CodeSyntax, fragment: "effect emit(input: number)",
		src: `const handlers = {
  effect emit(input: number) { return input + 1 }
}
effect function main(): number {
  return try handlers.emit(1)
}
console.log(runSync(main()))
`,
	},
	{
		name: "effect method in class", code: CodeSyntax, fragment: "effect bump(by: number)",
		src: `class Counter {
  n = 1
  effect bump(by: number) { return this.n + by }
}
effect function main(): number {
  return try new Counter().bump(1)
}
console.log(runSync(main()))
`,
	},
	{
		name: "effect function* producer", code: CodeSyntax, fragment: "yield 1",
		src: `effect function* numbers() {
  yield 1
  yield 2
}
effect function main(): number {
  const s = numbers()
  return 1
}
console.log(runSync(main()))
`,
	},
	{
		name: "pipe placeholder", code: CodeSyntax, fragment: "timeout(%, \"1 second\")",
		src: `effect function load(): number { return 1 }
effect function main(): number {
  return try (load() |> timeout(%, "1 second"))
}
console.log(runSync(main()))
`,
	},
	{
		name: "default in catch binding", code: CodeSyntax, fragment: "let { id = try fallback() } = error",
		src: `error Fallback
effect function fallback(): number!Fallback { throw new Fallback() }
effect function read(found?: number) {
  return effect {
    throw { id: found } as { id?: number }
  } catch effect (error) => {
    let { id = try fallback() } = error
    return id
  }
}
effect function main(): number {
  return try (read(7) catch () => -1)
}
console.log(runSync(main()))
`,
	},
}

// TestEachUnloweredFormIsReported runs every form of the unlowered-syntax
// row of the supported-subset table through the checks and requires the
// table's code, on a line that shows the form.
func TestEachUnloweredFormIsReported(t *testing.T) {
	for _, f := range unloweredForms {
		t.Run(f.name, func(t *testing.T) {
			diags := check(t, map[string]string{"/app/main.vibe": f.src}, "/app/main.vibe")
			wantCode(t, diags, f.code, f.fragment)
		})
	}
}
