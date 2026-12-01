package vibelangfuzz

import (
	"strings"
	"testing"
)

// The mig-opencode Promise.try exemption: only a call written on the global
// Promise value, as Promise or globalThis.Promise, admits throws in its
// callback. Any other receiver that carries the native try signature, through
// a structural type, a value typed typeof globalThis, a parameter, an alias or
// a shadowing local, may run the callback before any Promise exists.
const promiseTryReceiverQuote = "`Promise.try` calls its callback at once and rejects with what it throws"

var promiseTryReceivers = []struct {
	name, decl, receiver string
	native               bool
}{
	{"bare", "", "Promise", true},
	{"parenthesized", "", "(Promise)", true},
	{"global-this", "", "globalThis.Promise", true},
	{"pick", "", "fake", false},
	{"host-const", "", "host.Promise", false},
	{"host-parameter", "given: typeof globalThis, ", "given.Promise", false},
	{"shadow-parameter", "Promise: PromiseConstructor, ", "Promise", false},
	{"constructor-parameter", "ctor: PromiseConstructor, ", "ctor", false},
	{"alias", "", "alias", false},
	{"holder", "", "holder.Promise", false},
	{"asserted", "", "(fake as PromiseConstructor)", false},
}

var promiseTryAccesses = []struct{ name, text string }{{"dot", ".try"}, {"index", "[\"try\"]"}}

// Each signature source selects where the native try is declared: the
// standard library alone, a script declaration file merged into the global
// PromiseConstructor (bun-types), or declare global in a module file.
var promiseTrySignatures = []struct{ name, lib, file, text string }{
	{"lib", "esnext", "", ""},
	{"script", "es2022", "globals.d.ts", "interface PromiseConstructor {\n  try<T, A extends any[] = []>(fn: (...args: A) => T | PromiseLike<T>, ...args: A): Promise<T>\n}\n"},
	{"augment", "es2022", "augment.d.ts", "export {}\ndeclare global {\n  interface PromiseConstructor {\n    try<T>(fn: () => T | PromiseLike<T>): Promise<T>\n  }\n}\n"},
}

func promiseTryReceiverNames() []string {
	var names []string
	for _, receiver := range promiseTryReceivers {
		for _, access := range promiseTryAccesses {
			for _, signature := range promiseTrySignatures {
				names = append(names, receiver.name+"/"+access.name+"/"+signature.name)
			}
		}
	}
	return names
}

func promiseTryReceiverProject(i int) (Project, bool) {
	perReceiver := len(promiseTryAccesses) * len(promiseTrySignatures)
	receiver := promiseTryReceivers[i/perReceiver]
	access := promiseTryAccesses[(i/len(promiseTrySignatures))%len(promiseTryAccesses)]
	signature := promiseTrySignatures[i%len(promiseTrySignatures)]
	ambient := "declare const fake: Pick<PromiseConstructor, \"try\">\ndeclare const host: typeof globalThis\n"
	files := map[string]string{"ambient.d.ts": ambient}
	included := []string{"\"main.vibe\"", "\"ambient.d.ts\""}
	if signature.file != "" {
		files[signature.file] = signature.text
		included = append(included, "\""+signature.file+"\"")
	}
	files["main.vibe"] = "const alias = Promise\nconst holder = { Promise }\n" +
		"export function send(" + receiver.decl + "value: object) {\n  return " +
		receiver.receiver + access.text + "(() => JSON.stringify(value))\n}\n"
	config := "{\n  \"compilerOptions\": {\n    \"target\": \"es2022\",\n    \"lib\": [\"" + signature.lib + "\", \"dom\"],\n" +
		"    \"module\": \"NodeNext\",\n    \"moduleResolution\": \"NodeNext\",\n    \"strict\": true,\n    \"types\": [],\n" +
		"    \"skipLibCheck\": true,\n    \"noEmit\": true\n  },\n  \"files\": [" + strings.Join(included, ", ") + "]\n}"
	return Project{Files: files, Config: config}, receiver.native
}

func TestPromiseTryReceiverQuoted(t *testing.T) {
	r4Quoted(t, "003-failures.md", promiseTryReceiverQuote, "`globalThis.Promise.try`")
}

func FuzzPromiseTryReceiver(f *testing.F) {
	startShortBudget(f)
	r4Quoted(f, "003-failures.md", promiseTryReceiverQuote)
	names := promiseTryReceiverNames()
	r4Seeds(f, names)
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, data []byte) {
		i := r4Pick(data, names)
		project, native := promiseTryReceiverProject(i)
		r, err := w.Compile(t.Context(), project)
		if err != nil {
			t.Fatal(err)
		}
		defer r.Remove()
		errs := r4Errors(r.Diagnostics)
		got := false
		for _, code := range errs {
			if code != "EK0401" {
				t.Fatalf("%s: unexpected %v\n%s", names[i], errs, Archive(project.Files))
			}
			got = true
		}
		if got == native {
			Gap(t, "FuzzPromiseTryReceiver", "receiver:"+names[i], "003-failures: %s; %s: got %v, want EK0401=%t\n%s", promiseTryReceiverQuote, names[i], errs, !native, Archive(project.Files))
		}
	})
}
