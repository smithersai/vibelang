package vibelangfuzz

import (
	"fmt"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

// P0 fuzz (review of mig-opencode a06c4f8b): a callback passed to a `try`
// that is not the global Promise value's own never inherits a native callback
// exemption. A value merely typed with the native signature
// (`Pick<PromiseConstructor, "try">`, `PromiseConstructor`, an interface that
// extends it, a member typed `PromiseConstructor["try"]`, a parameter, a
// property named Promise) can run the callback before any Promise exists, so
// a call known to throw inside it is still plain code that throws: EK0401.

const promiseTryReceiverTarget = "FuzzPromiseTryReceiver"

const promiseTryReceiverQuote = "A function nested in that literal is its own plain code."

func assertPromiseTryReceiverRules(t testing.TB) {
	if chapter := SpecText("003-failures.md"); !containsText(chapter, promiseTryReceiverQuote) {
		t.Fatalf("throw rule changed: %q", promiseTryReceiverQuote)
	}
}

func containsText(text, part string) bool {
	for i := 0; i+len(part) <= len(text); i++ {
		if text[i:i+len(part)] == part {
			return true
		}
	}
	return false
}

// promiseTryReceiver is one way to hold a `try` that has the native
// signature without being the global Promise value.
type promiseTryReceiver struct {
	name    string
	declare string // hostile.d.ts
	param   string // an extra parameter of the function under test
	expr    string
}

var promiseTryReceivers = []promiseTryReceiver{
	{name: "pick", declare: "declare const fake: Pick<PromiseConstructor, \"try\">", expr: "fake"},
	{name: "constructor-type", declare: "declare const fake: PromiseConstructor", expr: "fake"},
	{name: "typeof-promise", declare: "declare const fake: typeof Promise", expr: "fake"},
	{name: "extends", declare: "interface Mine extends PromiseConstructor {}\ndeclare const fake: Mine", expr: "fake"},
	{name: "member", declare: "declare const fake: { try: PromiseConstructor[\"try\"] }", expr: "fake"},
	{name: "parameter", param: "fake: Pick<PromiseConstructor, \"try\">, ", expr: "fake"},
	{name: "property-named-promise", declare: "declare const box: { readonly Promise: PromiseConstructor }", expr: "box.Promise"},
	{name: "intersection", declare: "declare const fake: PromiseConstructor & { readonly mine: true }", expr: "fake"},
}

var promiseTryThrowing = []string{"JSON.stringify(value)", "JSON.parse(text)"}

var promiseTryCallbacks = []string{
	"() => %s",
	"() => { %s }",
	"() => { return %s }",
	"function () { return %s }",
	"(() => %s)",
}

var promiseTryCalls = []string{"%s.try(%s)", "%s[\"try\"](%s)", "(%s).try(%s)"}

func promiseTryReceiverSource(receiver, throwing, callback, call uint8) (promiseTryReceiver, string) {
	r := promiseTryReceivers[int(receiver)%len(promiseTryReceivers)]
	risky := promiseTryThrowing[int(throwing)%len(promiseTryThrowing)]
	cb := fmt.Sprintf(promiseTryCallbacks[int(callback)%len(promiseTryCallbacks)], risky)
	invoke := fmt.Sprintf(promiseTryCalls[int(call)%len(promiseTryCalls)], r.expr, cb)
	return r, "export function main(" + r.param + "value: object, text: string) {\n  return " + invoke + "\n}\n"
}

func checkPromiseTryReceiver(t *testing.T, w *Workspace, receiver, throwing, callback, call uint8) {
	t.Helper()
	r, source := promiseTryReceiverSource(receiver, throwing, callback, call)
	key := fmt.Sprintf("%s/%d/%d/%d", r.name, int(throwing)%len(promiseTryThrowing), int(callback)%len(promiseTryCallbacks), int(call)%len(promiseTryCalls))
	project := Project{
		Files: map[string]string{
			"main.vibe":    source,
			"hostile.d.ts": "export {}\ndeclare global {\n" + r.declare + "\n}\n",
			"package.json": "{\"type\":\"module\"}",
		},
		Config: "{\"compilerOptions\":{\"target\":\"ESNext\",\"lib\":[\"esnext\"],\"module\":\"NodeNext\",\"strict\":true,\"skipLibCheck\":true,\"types\":[],\"noEmit\":true},\"files\":[\"main.vibe\",\"hostile.d.ts\"]}",
	}
	result, err := w.Compile(t.Context(), project)
	if err != nil {
		t.Fatal(err)
	}
	defer result.Remove()
	var got []int
	for _, d := range result.Diagnostics {
		if d.Category() != diagnostics.CategoryError {
			continue
		}
		got = append(got, int(d.Code()))
		if !IsEK(d) || int(d.Code()) != 401 {
			Gap(t, promiseTryReceiverTarget, key, "%q: unexpected %s\n%s\n%s", promiseTryReceiverQuote, describe(d), r.declare, source)
		}
	}
	if len(got) != 1 {
		Gap(t, promiseTryReceiverTarget, key, "got %v, want one EK0401: a try that is not the global Promise's admits no throw\n%s\n%s", got, r.declare, source)
	}
}

func TestPromiseTryReceiver(t *testing.T) {
	assertPromiseTryReceiverRules(t)
	w := NewWorkspace(t)
	for receiver := range promiseTryReceivers {
		for throwing := range promiseTryThrowing {
			choice := uint8(receiver + throwing)
			t.Run(fmt.Sprintf("%s/%d", promiseTryReceivers[receiver].name, throwing), func(t *testing.T) {
				checkPromiseTryReceiver(t, w, uint8(receiver), uint8(throwing), choice, choice)
			})
		}
	}
}

func FuzzPromiseTryReceiver(f *testing.F) {
	startShortBudget(f)
	assertPromiseTryReceiverRules(f)
	for receiver := range promiseTryReceivers {
		f.Add(uint8(receiver), uint8(receiver), uint8(receiver), uint8(receiver))
	}
	f.Add(uint8(0), uint8(1), uint8(3), uint8(1))
	f.Add(uint8(6), uint8(0), uint8(1), uint8(2))
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, receiver, throwing, callback, call uint8) {
		checkPromiseTryReceiver(t, w, receiver, throwing, callback, call)
	})
}
