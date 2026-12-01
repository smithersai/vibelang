package vibelangfmt

import (
	"bytes"
	"flag"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

var update = flag.Bool("update", false, "rewrite the golden files of TestFormatGolden")

// forms holds one source per VibeLang form, written as an author might, so
// a test sees each form's TypeScript form and its round trip.
var forms = map[string]string{
	"async match": `function f() {
  return async match (await Promise.resolve(1)) { when 1: await Promise.resolve(2); default: 0; }
}
const x = (async match (true) { default: 1; })
async match (true) { default: 2; }
`,

	"for-head patterns": `function countdown(src: { n: number }) {
  const seen: (() => number)[] = []
  for (src.n is let n; n > 0; n--) seen.push(() => n)
  for (; src.n is { value: let v }; ) seen.push(() => v)
  for (; ok; src.n is let next) { if (next) break }
  for (const ok = src.n is let first; ok; ) seen.push(() => first)
  for (const x of (src.n is let value) ? values : []) seen.push(() => value)
}
`,
	// VIP-74 and VIP-75.
	"schema data and tagged catch": `export schema data Shape {
  Empty
  Circle { readonly radius: number }
  Rectangle { width: number; height?: number }
}
effect function load(id: string) {
  const user = find(id) catch { when UserNotFound: guest }
  return fetchItem(id) catch {
    when NotFound: "missing";
    when RateLimited(let e): try sleep(e.retryAfter), "retry";
    default: "rest"
  }
}
`,
	// VIP-77.
	"schema brand and where": `export schema NoteId = brand string
export schema TaggedId = brand "app/TaggedId" string
export schema Port = int where 1..65535
export schema Ratio = number where 0..<1
export schema Email = brand string where /^[^@\s]+@[^@\s]+$/
export schema Slug = string where /^[a-z0-9-]+$/ && (s) => s.length <= 64
export schema User {
  readonly id:   brand string
  readonly age: int where 0..150
  readonly bio?: string where (s) => s.length <= 500
}
const brand = 1, where = 2, int = 3
`,
	// VIP-78.
	"api declarations": `export api NotesApi {
  base "/api"

  GET    "/notes"     as list (query: { q?: string; limit?: int }) -> ReadonlyArray<Note>
  GET    "/notes/:id" as get  (path: { id: NoteId })               -> Note ! NoteNotFound @ 404
  DELETE "/notes/:id" (path: { id: NoteId }) -> void @ 204 ! NoteNotFound @ 404 | Gone

  group health {
    GET "/health" -> { readonly ok: boolean }
  }
}
const api = { ping: () => "ok" }
`,
	// VIP-79.
	"defer": `effect function exportReport(path: string) {
  const tmp = try openTempFile(path)
  defer try orDie(tmp.remove())
  defer   cleanup()
  defer { try release(tmp) }
  defer (exit) {
    try logDebug(exit._tag)
  }
  return try writeReport(tmp)
}
function plain(defer: (n: number) => void) { defer(1) }
`,
	"for try": `effect function consume(rows) {
  for try (const row of rows) {
    if (row.skip) continue
    if (row.last) break
    try save(row)
  }
}
`,
	"effect": `effect function load(id: string) {   return try find(id) }
export effect function save(user: User) { try write(user) }
export default effect function () { return 1 }
async function get(url: string) { return await fetch(url) }
class Users {
  effect find(id: string) { return try lookup(id) }
  async load() { return 1 }
}
const tools = { effect five() { return 5 }, effect: 1 }
const each = effect (n: number) => try double(n)
const one = effect n => n
const run = effect {
  try yieldNow()
  return 1
}
const later = Effect.retry(effect { try save(user) }, policy)
`,
	"concurrent head prefixes": `effect function f() {
  for concurrent(try limit()) (const x of try items()) {
    try work(x)
  }
}
`,
	"effect types": `type Find = (id: string) => User!NotFound
type Release = (version: string) => string!!Approval
type Load = () => string!!
function hello(id: string): string!NotFound!Users {
  return getUser(id).name
}
`,
	// alchemy-24: a contract alone in parentheses is a parenthesized type,
	// which a function type's parameter list must not swallow.
	"parenthesized effect types": `error Missing { message: string }
export const validate = effect (ok: boolean): (void!never!never) | (never!Missing!never) => (ok ? try Effect.void : throw new Missing({ message: "bad" }))
type Either = (string!!) | (number!Missing)
type Both = (string!Missing) & (number!!)
type Many = ((string!!))[]
type Pick = (ok: boolean) => (string!!) | (never!Missing)
`,
	"declarations": `/** A missing user. */
export error NotFound { id: string }
error Timeout
error Wrapped<T> {
  cause: T
  mutable attempts: number
}
service Users {
  find(id: string): User!NotFound
  region: string
}
service Approval {
  approve(request: string): boolean!!
}
export service Search: SearchApi {
  static readonly key = "app/Search"
}
service Prefix: string {}
service Format: (value: string) => string!! {}
schema Account {
  id: string
  nickname?: string
  role: "admin" | "member"
}
export schema Code = "root_missing" | "read_failed"
schema Point = { x: number; y?: number }
interface Cart { id: string; mutable items: Array<string>; mutable [key: string]: unknown }
`,
	"data": `/** A parcel on its way (D307). */
export data Delivery {
  Waiting
  /** Handed to the carrier. */
  Sent { tracking: string; carrier?: string }
  Rejected {
    reason: string
    mutable note: string
  }
}
data LoadState<A, E> { Idle; Loaded { value: A }; Failed { error: E } }
data Answer { Yes, No }
function describe(d: Delivery) {
  return match (d) {
    when Delivery.Waiting: "waiting";
    when Delivery.Sent { let tracking }: tracking;
    default: "rejected";
  }
}
`,
	"error classes": `/** The base of a family (D278, D304). */
export abstract error AppError implements Coded {
  _tag: string
  code: string
  mutable attempts: number
  static readonly family = "app"
  constructor(code: string) {
    super({ code: code.trim(), attempts: 0 })
  }
  get label(): string { return this.code }
  override toJSON(): Record<string, unknown> { return { code: this.code } }
}
export error NotFound extends AppError { path: string }
error Timeout extends AppError
error Typed<T extends string> extends AppError implements Coded
schema error FsError { _tag: string; method: string; path?: string }
schema error Missing extends FsError {
  attempts: number
  describe(): string { return this.method }
}
export schema error Plain extends FsError
`,
	"explicit block arguments": `const UsersLive = Layer.effect(Users, effect () => {
  const seen = new Set<string>()
  return { find(id) { return getUser(id) }, region: "eu" }
})
function greetUser(id: string) {
  return withSpan(() => {
    const user = getUser(id)
    return user.name
  }, "greetUser")
}
it.live("finds a user", effect () => {
  assert.strictEqual(getUser("1").name, "Ada")
})
const traced = (id: string) => withSpan(() => { return id }, "traced")
const fresh = Layer.unwrap(effect () => { return Layer.empty })
`,
	"match and is": `function describe(e: NotFound | Timeout) {
  return match (e) {
    when NotFound and { let id }: ` + "`no user ${id}`" + `;
    when Timeout: "retry";
  }
}
function phase(p: string) { return match (p) { when "a": 1; default: 2; } }
function failed(outcome: Exit.Exit<User, NotFound>) {
  if (outcome is Exit.Failure(let cause) && Cause.hasFails(cause)) return Cause.pretty(cause)
  return outcome is Exit.Success
}
function statement(x: number) {
  match (x) {
    when 1: log("one");
    default: log("other");
  }
}
`,
	"typed catch operands": `import { Effect } from "effect"
type Nested = Effect.Effect<Effect.Effect<number, string>, string>
effect function typedHeads(nested: Nested, generic: (<T>() => T) & Nested, n: number) {
  try nested as Effect.Effect<number, string> catch () => 7
  try nested satisfies Effect.Effect<number, string> catch () => 7
  try nested! catch () => 7
  try generic<number> catch () => 7
  return (try nested) as Effect.Effect<number, string> catch () => 7
}
function plainHeads(x: unknown, n: number) {
  const a = x as number catch 0
  const b = x satisfies unknown catch 0
  const c = n++ catch 0
  return a + b + c
}
`,
	"catch and throw": `function nameOrGuest(id: string) {
  return getUser(id).name catch "guest"
}
function nameOrReason(id: string) {
  return getUser(id).name catch (e) => match (e) {
    when NotFound: ` + "`no user ${e.id}`" + `;
  }
}
function find(users: Map<string, User>, id: string) {
  return users.get(id) ?? throw new NotFound({ id })
}
const chained = a() catch b() catch 1
const typed = (x as number) catch 0
`,
	"try clauses": `function describe(id: string) {
  try {
    return getUser(id).name
  } catch (e) {
    return match (e) {
      when NotFound: "missing";
      default: throw e;
    }
  } finally {
    log("done")
  }
}
effect function auto(version: string) {
  provide Approval = { effect approve(_request: string) { return true } } {
    return try release(version)
  }
}
effect function answered(version: string) {
  provide Approval = {
    effect approve(request: string) {
      return request.length > 0
    }
  } {
    return try ensuring(
      release(version) catch effect (e) => match (e) {
        when NotFound: "missing";
        default: throw e;
      },
      log("released")
    )
  }
}
function tracked() {
  try {
    return getUser("1")
  } finally (exit) {
    log(` + "`lookup ${exit._tag}`" + `)
  }
}
function single() {
  try { return read() } catch (e) { return e is Gone ? e.id : "other" }
}
`,
	"blocks and fibers": `function label(id: string) {
  const name = do {
    const user = getUser(id)
    if (user.name.length > 3) user.name
    else "short"
  }
  return name
}
function program() {
  provide UsersLive {
    return Users.find("1")
  }
}
function roll(): number!! {
  provide Logger.layer([]), Random = seeded {
    return Random.nextInt()
  }
}
function guarded() {
  uninterruptible {
    const user = getUser("1")
    restore {
      return { user, orders: getOrders(user.id) }
    }
  }
}
function both() {
  const user = fork getUser("1")
  fork {
    while (true) {
      log("tick")
    }
  }
  return [join user, join [user]]
}
function many() {
  const [user, orders] = await.all [getUser("1"), getOrders("1")]
  const pair = await.allSettled { user: getUser("1") }
  return await.race [user, do { sleep("1 second"); "timeout" }]
}
function logAll(ids: string[]) {
  for concurrent(8) (const id of ids) log(getUser(id).name)
  for concurrent (const id of ids) {
    log(id)
  }
}
`,
	// Older admitted declarations and catch clauses still round-trip. Retired
	// control/select witnesses are retained as rejection tests under VIP-35.
	// Provider blocks use VIP-12's current provide syntax.
	"older admitted forms": `layer UsersLive: Users {
  const directory = Directory()
  find(id) { return directory.get(id) }
  readonly region = "eu"
}
service class Accounts {
  find(id: string): Account!NotFound
}
function f(jobs: Queue.Queue<string>) {
  provide UsersLive {
    run(jobs)
  }
  const fiber = fork read()
  return await fiber
}
function typed(id: string) {
  try {
    return getUser(id).name
  } catch (e: NotFound) {
    return "missing"
  } catch (e: Timeout | Offline) {
    return "slow"
  } catch (e) {
    return "other"
  } finally {
    log("done")
  }
}
`,
	"pipes and hatches": `function piped() {
  return getUser("1") |> retry(%, Schedule.recurs(2)) |> timeout(%, "1 second")
}
function modulo(n: number) { return n |> % % 2 |> (% ? 1 : 0) }
function nullish(a?: number) { return a ?? 1 |> % + 1 }
function hatches(text: string) {
  const id = sync(crypto.randomUUID())
  const parsed = try((text) => JSON.parse(text), (error) => new BadJson({ error }), text)
  return callback<number>((resume) => resume(parsed + id))
}
`,
	// Module declarations (D283): the body is TypeScript, and a module
	// specifier may be the module's name.
	"module declarations": `module text {
  import { Effect } from "effect"
  export function clean(value: string): string { return value.trim() }
  export const later = async (value: string) => await Promise.resolve(value)
  export default class Counter { count = 0 }
}
module config {
  export const level = await Promise.resolve(3)
}
module setup {
  console.log("setup ran")
}
import Counter, { clean } from text
import setup
import * as settings from config
export { clean as tidy } from text
export * from config
function cleaned(value: string): string!! {
  return sync(() => clean(value)) |> % + settings.level
}
`,
	// A file whose TypeScript form has no import or export of its own, so
	// only the module's body may await.
	"a module that awaits": `module config {
  export const level = await Promise.resolve(3)
}
`,
}

// TestEncodingWritesModuleSpecifiersAsStrings checks that the TypeScript form
// of a file with module declarations keeps each declaration's head as written
// and gives every import and export a string specifier, which dprint's
// TypeScript parser requires after from. Before D283 support the formatter
// refused such a file, changing nothing: "no TypeScript form for VibeLang
// syntax kind 100" (a module) or "101" (an identifier specifier).
func TestEncodingWritesModuleSpecifiersAsStrings(t *testing.T) {
	t.Parallel()
	enc, err := encode("x.vibe", forms["module declarations"])
	if err != nil {
		t.Fatal(err)
	}
	for _, head := range []string{"module text {\n", "module config {\n", "module setup {\n"} {
		if !strings.Contains(enc.text, head) {
			t.Fatalf("the TypeScript form lost %q:\n%s", head, enc.text)
		}
	}
	file := parser.ParseSourceFile(typeScriptOptions, enc.text, core.ScriptKindTS)
	specifiers := 0
	for _, statement := range file.Statements.Nodes {
		var specifier *ast.Node
		switch statement.Kind {
		case ast.KindImportDeclaration:
			specifier = statement.AsImportDeclaration().ModuleSpecifier
		case ast.KindExportDeclaration:
			specifier = statement.AsExportDeclaration().ModuleSpecifier
		default:
			continue
		}
		if specifier.Kind != ast.KindStringLiteral {
			t.Fatalf("a %v specifier in the TypeScript form:\n%s", specifier.Kind, enc.text)
		}
		specifiers++
	}
	if specifiers != 5 {
		t.Fatalf("found %d string specifiers, want 5:\n%s", specifiers, enc.text)
	}
	// TypeScript's import = require takes a module specifier too.
	source := "import legacy = require(text)\n"
	enc, err = encode("x.vibe", source)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(enc.text, `require("./`+enc.sentinel+`text")`) {
		t.Fatalf("require kept its identifier:\n%s", enc.text)
	}
	if decoded, err := enc.decode(enc.text); err != nil || decoded != source {
		t.Fatalf("round trip gave %q, %v", decoded, err)
	}
}

// TestEncodingRoundTrips checks that decoding the TypeScript form of each
// form, unformatted, gives back the source exactly.
func TestEncodingRoundTrips(t *testing.T) {
	t.Parallel()
	for name, source := range forms {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			enc, err := encode(name, source)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(enc.text, "!NotFound") || strings.Contains(enc.text, "|>") || strings.Contains(enc.text, " catch \"") {
				t.Fatalf("VibeLang syntax left in the TypeScript form:\n%s", enc.text)
			}
			decoded, err := enc.decode(enc.text)
			if err != nil {
				t.Fatalf("%v\nTypeScript form:\n%s", err, enc.text)
			}
			if decoded != source {
				t.Fatalf("round trip changed the file:\n%s\nTypeScript form:\n%s", decoded, enc.text)
			}
		})
	}
}

// TestFormatRejects checks the files Format refuses rather than change.
func TestFormatRejects(t *testing.T) {
	t.Parallel()
	identity := func(text string) (string, error) { return text, nil }
	cases := []struct{ name, source, message string }{
		{"syntax error", "const x = (\n", "1:"},
		{"newline declaration followed by a retired block", "schema\nUser { id: string }", "2:1"},
		{"comment between a call and its block", "const v = withSpan(\"x\") /* why */ {\n  return 1\n}\n", "expected"},
		{"retired handler before clause-comment formatting", "function f() {\n  try {\n    a()\n  } handle Ask.answer(q) {\n    resume(true)\n  } // next\n  catch (e) {\n    c()\n  }\n}\n", parser.RetiredControlMessage},
		// A module body's own syntax errors, which the .vibe file's tree does
		// not hold (D283), are reported at their place in the .vibe file.
		{"syntax error in a module body", "module text {\n  export const a = (\n}\nimport { a } from text\n", "vibelang format: 2:21: module text: Expression expected"},
		{"VibeLang syntax in a module body", "module text {\n  error Bad { reason: string }\n}\n", "vibelang format: 2:3: module text: Unexpected keyword or identifier"},
		{"module declaration below the top level", "function f() {\n  module inner {\n    export const a = 1\n  }\n}\n", "vibelang format: 2:3: module inner is not at the file's top level"},
		{"nested module declaration without a name", "function f() {\n  module {\n    export const a = 1\n  }\n}\n", "vibelang format: 2:3: a module declaration needs a name"},
		{"module declared twice", "module text {\n  export const a = 1\n}\nmodule text {\n  export const b = 2\n}\n", "vibelang format: 4:1: module text is declared twice"},
		{"last match arm without a separator", "function last(x: \"a\") { return match (x) { when \"a\": 1 } }\n", "vibelang format: 1:55: each match arm ends in ;, the last one included (EK0701)"},
		{"match arm before a line break", "function newline(x: \"a\" | \"b\") { return match (x) {\n  when \"a\": 1\n  when \"b\": 2;\n} }\n", "vibelang format: 2:14: each match arm ends in ;, the last one included (EK0701)"},
		{"comma between match arms", "function comma(x: \"a\" | \"b\") { return match (x) { when \"a\": 1, when \"b\": 2; } }\n", "(EK0701)"},
		{"call signature in a service", "service Format {\n  static readonly key = \"f\";\n  (value: string): string\n}\n", "vibelang format: 3:3: a call signature cannot be a service member (EK0902)"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			_, err := Format("x.vibe", c.source, identity)
			if err == nil || !strings.Contains(err.Error(), c.message) {
				t.Fatalf("got %v, want an error containing %q", err, c.message)
			}
		})
	}
}

// TestFormatRefusesChangedPrograms checks that a formatter that changes the
// program fails the file.
func TestFormatRefusesChangedPrograms(t *testing.T) {
	t.Parallel()
	swapped := func(text string) (string, error) { return strings.Replace(text, "a + b", "a - b", 1), nil }
	if _, err := Format("x.vibe", "const v = withSpan(effect { return a + b }, \"x\")\n", swapped); err == nil || !strings.Contains(err.Error(), "changed the program") {
		t.Fatalf("got %v, want a changed-program error", err)
	}
	// A module body's tree is checked too, though the .vibe file's tree holds
	// none of it.
	if _, err := Format("x.vibe", "module text {\n  export const v = a + b\n}\n", swapped); err == nil || !strings.Contains(err.Error(), "changed the program") {
		t.Fatalf("got %v, want a changed-program error for a module body", err)
	}
	// So is the module an identifier specifier names.
	renamed := func(text string) (string, error) { return strings.Replace(text, "text\"", "texts\"", 1), nil }
	if _, err := Format("x.vibe", "import { clean } from text\n", renamed); err == nil || !strings.Contains(err.Error(), "changed the program") {
		t.Fatalf("got %v, want a changed-program error for a module specifier", err)
	}
}

// TestSameProgram checks what the program comparison ignores and what it
// reports.
func TestSameProgram(t *testing.T) {
	t.Parallel()
	cases := []struct{ name, before, after, message string }{
		{"import order", "import { b } from \"./b\"\nimport { a } from \"a\"\n", "import { a } from \"a\"\nimport { b } from \"./b\"\n", "1:"},
		{"export declaration order", "export { b } from \"./b\"\nexport * from \"./a\"\n", "export * from \"./a\"\nexport { b } from \"./b\"\n", "1:"},
		{"module reference order", "export { a as b } from text\nexport * from config\n", "export * from config\nexport { a as b } from text\n", "1:"},
		{"module body import order", "module text {\n  import { b } from \"./b\"\n  import { a } from \"a\"\n}\n", "module text {\n  import { a } from \"a\"\n  import { b } from \"./b\"\n}\n", "became"},
		{"module body", "module text {\n  export const v = a + b\n}\n", "module text {\n  export const v = a - b\n}\n", "module text: 2:20: operator"},
		{"stream iteration syntax", "for try (const x of xs) {}", "for (const x of xs) {}", "1:1: KindLabeledStatement became KindForOfStatement"},
		{"module body syntax", "module text {\n  export const v = 1\n}\n", "module text {\n  export const v = (\n}\n", "module text: vibelang format: 2:21"},
		{"module reference", "import { a } from text\n", "import { a } from texts\n", "1:19: \"./vibelang-format.vibe.text.js\" became"},
		{"braces around an if's statement", "function f(x: number) {\n  if (x > 1) { return x } else { return 0 }\n  for (const y of [x]) { log(y) }\n}\n", "function f(x: number) {\n  if (x > 1) return x\n  else return 0\n  for (const y of [x]) log(y)\n}\n", ""},
		{"braces that keep an else with its if", "if (a) { if (b) f() } else g()\n", "if (a) if (b) f()\nelse g()\n", "1:1: KindIfStatement has 3 children, then 2"},
		{"braces around a declaration", "if (a) { function f() {} }\n", "if (a) function f() {}\n", "1:8: KindBlock became KindFunctionDeclaration"},
		{"an ASI guard before a parenthesized statement", "function f() {\n  (() => {\n    g()\n  })()\n}\n", "function f() {\n  ;(() => {\n    g()\n  })()\n}\n", ""},
		{"an empty statement that is an if's body", "if (a) ;\nelse g()\n", "if (a) g()\n", "1:1:"},
		// alchemy-26: dprint's ASI guard inside an if's block of one statement.
		{"an ASI guard in an if's block", "export const run = effect (c: boolean) => {\n  if (c) {\n    (try effect { return 1 }) catch effect (e) => 2\n  }\n}\n", "export const run = effect (c: boolean) => {\n  if (c) {\n    ;(try effect { return 1 }) catch effect (e) => 2\n  }\n}\n", ""},
		{"an ASI guard in a loop's block", "for (const x of xs) {\n  (g)(x)\n}\nwhile (a) {\n  [x] = [1]\n}\n", "for (const x of xs) {\n  ;(g)(x)\n}\nwhile (a) {\n  ;[x] = [1]\n}\n", ""},
		{"an ASI guard and braces removed", "if (a) {\n  (g)()\n} else {\n  (h)()\n}\n", "if (a) (g)()\nelse {\n  ;(h)()\n}\n", ""},
		{"an ASI guard that becomes the if's body", "if (a) {\n  (g)()\n}\n", "if (a) ;(g)()\n", "1:1: KindSourceFile has 2 children, then 3"},
		{"exports across a statement", "export * from \"./b\"\nconst x = 1\nexport * from \"./a\"\n", "export * from \"./a\"\nconst x = 1\nexport * from \"./b\"\n", "1:15:"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			err := SameProgram(c.before, c.after)
			if c.message == "" && err != nil || c.message != "" && (err == nil || !strings.Contains(err.Error(), c.message)) {
				t.Fatalf("got %v, want %q", err, c.message)
			}
		})
	}
}

// TestFormatModuleBodyAsTypeScript checks that a module declaration's body
// formats exactly as the same statements in a .ts file, imports preserved,
// indented one level inside the braces.
func TestFormatModuleBodyAsTypeScript(t *testing.T) {
	formatter := dprintFormatter(t)
	body := "import { b } from './b.ts'\nimport { a } from \"a\"\n\n  export function f(x: number) { if (x > 1) { return [a, b] } return [] }\nexport type T = { x: number, y: string }\n"
	alone, err := formatter(body)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(alone, "import { b } from \"./b.ts\"\nimport { a } from \"a\"\n") {
		t.Fatalf("dprint changed the import order of a .ts file:\n%s", alone)
	}
	got, err := Format("x.vibe", "module text {\n"+body+"}\n", formatter)
	if err != nil {
		t.Fatal(err)
	}
	var want strings.Builder
	want.WriteString("module text {\n")
	for line := range strings.Lines(alone) {
		if strings.TrimSpace(line) != "" {
			want.WriteString("  ")
		}
		want.WriteString(line)
	}
	want.WriteString("}\n")
	if got != want.String() {
		t.Fatalf("formatted:\n%s\nwant:\n%s", got, want.String())
	}
}

// TestFormatModuleBodiesAtLineWidth checks that a module body whose line
// ends near the line width, where formatting the body alone and then
// indenting it could disagree, formats the same way twice.
func TestFormatModuleBodiesAtLineWidth(t *testing.T) {
	formatter := dprintFormatter(t)
	for width := 118; width <= 121; width++ {
		call := "export const greeting = (name: string, place: string) => Effect.succeed(`hello ${name} ${place}`, extra, more)"
		call = strings.Replace(call, "extra", "extra"+strings.Repeat("x", width-len(call)), 1)
		object := "export const config = { alpha: 1, beta: \"two\", gamma: [1, 2, 3], delta: { epsilon: true }, zeta: \"\" }"
		object = strings.Replace(object, `zeta: ""`, `zeta: "`+strings.Repeat("y", width-len(object))+`"`, 1)
		for _, line := range []string{call, object} {
			source := "module text {\n  " + line + "\n}\n"
			once, err := Format("x.vibe", source, formatter)
			if err != nil {
				t.Fatal(err)
			}
			twice, err := Format("x.vibe", once, formatter)
			if err != nil {
				t.Fatal(err)
			}
			if once != twice {
				t.Errorf("a %d-character line is not idempotent:\n%s\nthen:\n%s", len(line), once, twice)
			}
		}
	}
}

// TestFormatModuleCases formats the main.vibe of each compiler case that
// declares modules and compiles, and checks that the result is stable.
func TestFormatModuleCases(t *testing.T) {
	formatter := dprintFormatter(t)
	inputs, err := filepath.Glob(filepath.Join("..", "..", "..", "vibelang", "cases", "module-declaration*", "main.vibe"))
	if err != nil || len(inputs) == 0 {
		t.Skipf("no module declaration cases: %v", err)
	}
	for _, input := range inputs {
		t.Run(filepath.Base(filepath.Dir(input)), func(t *testing.T) {
			source, err := os.ReadFile(input)
			if err != nil {
				t.Fatal(err)
			}
			wantRefusal := ""
			switch filepath.Base(filepath.Dir(input)) {
			case "module-declaration-forms.fail":
				wantRefusal = "module text is declared twice"
			case "module-declaration-effect-global-redeclared.fail":
				wantRefusal = "module context is declared twice"
			}
			hostCalls := 0
			once, err := Format(input, string(source), func(text string) (string, error) {
				hostCalls++
				return formatter(text)
			})
			if wantRefusal != "" {
				if err == nil || !strings.Contains(err.Error(), wantRefusal) || hostCalls != 0 || once != "" {
					t.Fatalf("expected %q before calling the host, got calls=%d, output=%q, error=%v", wantRefusal, hostCalls, once, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			twice, err := Format(input, once, formatter)
			if err != nil {
				t.Fatal(err)
			}
			if once != twice {
				t.Fatalf("not idempotent:\n%s\nthen:\n%s", once, twice)
			}
		})
	}
}

// dprintFormatter formats TypeScript with the dprint named by VIBELANG_DPRINT
// and testdata/dprint.json, the Smithers repository's TypeScript style. The
// tests that need it skip without it.
func dprintFormatter(t *testing.T) TypeScriptFormatter {
	return dprintFormatterForFile(t, "file.ts")
}

func dprintFormatterForFile(t *testing.T, fileName string) TypeScriptFormatter {
	t.Helper()
	binary := os.Getenv("VIBELANG_DPRINT")
	if binary == "" {
		if os.Getenv("VIBELANG_FORMAT_REQUIRE_DPRINT") == "1" {
			t.Fatal("VIBELANG_DPRINT is required for the formatter regression run")
		}
		t.Skip("set VIBELANG_DPRINT to a dprint binary to run the formatter tests")
	}
	config, err := filepath.Abs(filepath.Join("testdata", "dprint.json"))
	if err != nil {
		t.Fatal(err)
	}
	return func(text string) (string, error) {
		command := exec.Command(binary, "fmt", "--config", config, "--stdin", fileName)
		command.Stdin = strings.NewReader(text)
		var stdout, stderr bytes.Buffer
		command.Stdout, command.Stderr = &stdout, &stderr
		if err := command.Run(); err != nil {
			return "", &formatterError{err: err, stderr: stderr.String()}
		}
		return stdout.String(), nil
	}
}

type formatterError struct {
	err    error
	stderr string
}

func (e *formatterError) Error() string { return e.err.Error() + ": " + e.stderr }

// TestFormatGolden formats each testdata/format/*.vibe file, compares the
// result with its .golden file, and checks that formatting the result again
// changes nothing.
// Refresh locally with go test -run ^TestFormatGolden$ -update, then rerun
// without -update. A refresh fails deliberately.
func TestFormatGolden(t *testing.T) {
	if *update && os.Getenv("CI") != "" {
		t.Fatal("-update is disabled under CI")
	}
	formatter := dprintFormatter(t)
	inputs, err := filepath.Glob(filepath.Join("testdata", "format", "*.vibe"))
	if err != nil || len(inputs) == 0 {
		t.Fatalf("no golden inputs: %v", err)
	}
	for _, input := range inputs {
		t.Run(filepath.Base(input), func(t *testing.T) {
			source, err := os.ReadFile(input)
			if err != nil {
				t.Fatal(err)
			}
			got, err := Format(input, string(source), formatter)
			if err != nil {
				t.Fatal(err)
			}
			golden := strings.TrimSuffix(input, ".vibe") + ".golden"
			if *update {
				if err := os.WriteFile(golden, []byte(got), 0o644); err != nil {
					t.Fatal(err)
				}
				t.Fatal("golden rewritten; rerun without -update")
			}
			want, err := os.ReadFile(golden)
			if err != nil {
				t.Fatalf("%v (run with -update to write it)", err)
			}
			if got != string(want) {
				t.Fatalf("formatted:\n%s\nwant:\n%s", got, want)
			}
			again, err := Format(golden, got, formatter)
			if err != nil {
				t.Fatal(err)
			}
			if again != got {
				t.Fatalf("formatting is not idempotent; the second pass gives:\n%s", again)
			}
		})
	}
}

// TestFormatForms formats every form and checks that the result is stable
// and the same program.
// Chapter 007 / formatter grammar inventory: docs/design/src/007-tooling.md#2d44d791057abb78
func TestFormatForms(t *testing.T) {
	formatter := dprintFormatter(t)
	for name, source := range forms {
		t.Run(name, func(t *testing.T) {
			once, err := Format(name, source, formatter)
			if err != nil {
				t.Fatal(err)
			}
			twice, err := Format(name, once, formatter)
			if err != nil {
				t.Fatal(err)
			}
			if once != twice {
				t.Fatalf("not idempotent:\n%s\nthen:\n%s", once, twice)
			}
		})
	}
}

var vibeBlock = regexp.MustCompile("(?s)(> )?```vibe[^\n]*\n(.*?)```")

// TestFormatDocsCorpus checks each VibeLang fence in the user docs for syntax,
// and checks that formatting succeeds, keeps the program, and is stable.
func TestFormatDocsCorpus(t *testing.T) {
	formatter := dprintFormatter(t)
	docs := filepath.Join("..", "..", "..", "..", "docs", "user", "src")
	var pages []string
	err := filepath.WalkDir(docs, func(path string, entry os.DirEntry, err error) error {
		if err == nil && !entry.IsDir() && strings.HasSuffix(path, ".md") {
			pages = append(pages, path)
		}
		return err
	})
	if err != nil {
		t.Skipf("no user docs: %v", err)
	}
	formatted := 0
	for _, page := range pages {
		text, err := os.ReadFile(page)
		if err != nil {
			t.Fatal(err)
		}
		for i, match := range vibeBlock.FindAllStringSubmatch(string(text), -1) {
			source := match[2]
			if match[1] != "" {
				lines := strings.Split(source, "\n")
				for i, line := range lines {
					if line == ">" {
						lines[i] = ""
					} else {
						lines[i] = strings.TrimPrefix(line, "> ")
					}
				}
				source = strings.Join(lines, "\n")
			}
			name := filepath.Base(page) + "#" + strconv.Itoa(i)
			once, parsed, err := formatDocsBlock(name, source, formatter)
			if !parsed {
				t.Errorf("%s: parser rejected docs block\n%s", name, source)
				continue
			}
			if err != nil {
				t.Errorf("%s: %v\n%s", name, err, source)
				continue
			}
			twice, err := Format(name, once, formatter)
			if err != nil {
				t.Errorf("%s: second pass: %v\n%s", name, err, once)
				continue
			}
			if once != twice {
				t.Errorf("%s: not idempotent:\n%s\nthen:\n%s", name, once, twice)
			}
			formatted++
		}
	}
	t.Logf("formatted %d docs blocks from %d pages", formatted, len(pages))
	if formatted < 500 {
		t.Errorf("formatted only %d docs blocks", formatted)
	}
}

func formatDocsBlock(name, source string, formatter TypeScriptFormatter) (string, bool, error) {
	file := parser.ParseSourceFile(sourceOptions(name), source, core.ScriptKindTS)
	if len(file.Diagnostics()) != 0 {
		return "", false, nil
	}
	formatted, err := Format(name, source, formatter)
	return formatted, true, err
}

func TestFormatDocsBlockReportsEncoderRefusal(t *testing.T) {
	source := "const text = " + strconv.Quote(strings.Join(sentinels, " "))
	_, parsed, err := formatDocsBlock("example.vibe", source, func(text string) (string, error) { return text, nil })
	if !parsed || err == nil || !strings.Contains(err.Error(), "every placeholder prefix") {
		t.Fatalf("valid source must surface the encoder refusal, got parsed=%v, err=%v", parsed, err)
	}
}

// TestFormatModuleBodiesTheHostLeavesUnchanged checks that a module whose
// body the TypeScript formatter returns as it is, as a dprint host without a
// TypeScript plugin answers, formats to itself every time.
func TestFormatModuleBodiesTheHostLeavesUnchanged(t *testing.T) {
	unchanged := func(text string) (string, error) { return text, nil }
	for _, source := range []string{
		"module disk {\n  export const read = (path: string): string => path\n}\n",
		"module disk {\n  import { readFileSync } from \"node:fs\"\n\n  export const read = (path: string): string => readFileSync(path, \"utf8\")\n}\n\nimport { read } from disk\n\nexport const text = read(\"a\")\n",
	} {
		got, err := Format("x.vibe", source, unchanged)
		if err != nil {
			t.Fatal(err)
		}
		if got != source {
			t.Errorf("formatted:\n%s\nwant:\n%s", got, source)
		}
	}
}

// Windows formatters may return CRLF while protected VibeLang text retains LF.
func TestWindowsLineEndings(t *testing.T) {
	for name, input := range forms {
		t.Run(name, func(t *testing.T) {
			source := strings.ReplaceAll(input, "\n", "\r\n")
			got, err := Format("windows.vibe", source, func(text string) (string, error) {
				return text, nil
			})
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(strings.ReplaceAll(got, "\r\n", ""), "\n") {
				t.Fatalf("mixed line endings: %q", got)
			}
		})
	}
}

func TestWindowsSingleLineModule(t *testing.T) {
	source := "module text { export const n = 1 }\r\n"
	got, err := Format("windows.vibe", source, func(text string) (string, error) { return text, nil })
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.ReplaceAll(got, "\r\n", ""), "\n") {
		t.Fatalf("mixed line endings: %q", got)
	}
}

// The host formatter sees the source's print width, including the operator.
// A longer relational keyword would make otherwise fitting lines wrap early.
func TestEncodingIsProjectionWidth(t *testing.T) {
	source := "const matched = subject is let value\n"
	enc, err := encode("width.vibe", source)
	if err != nil {
		t.Fatal(err)
	}
	if len(enc.text) != len(source) {
		t.Fatalf("the is projection changes the print width: %d became %d\n%s", len(source), len(enc.text), enc.text)
	}
}

func TestFormatKeepsIsWithItsSubject(t *testing.T) {
	for _, source := range []string{
		"for (; subject is { value: let n };) use(n)\n",
		"for (; subject /* subject */ is { value: let n };) use(n)\n",
		"for (; subject is {\n  value: let n\n};) use(n)\n",
		"for (; subject\u00a0is { value: let n };) use(n)\n",
	} {
		for _, newline := range []string{"\n", "\r\n", "\u2028", "\u2029"} {
			// Model the host formatter's wrap before a relational operator.
			wrap := func(text string) (string, error) {
				return strings.ReplaceAll(text, " >= ", newline+"      >= "), nil
			}
			once, err := Format("is-line.vibe", source, wrap)
			if err != nil {
				t.Fatalf("%v\nsource: %s", err, source)
			}
			twice, err := Format("is-line.vibe", once, wrap)
			if err != nil || once != twice {
				t.Fatalf("unstable pattern indentation: %v\n%s\n%s", err, once, twice)
			}
			if hasComment(source) && !strings.Contains(once, "/* subject */") {
				t.Fatal("lost subject comment")
			}
		}
	}
}

// VIP-39 slice 9: the host formats the projection as TSX. JSX text and
// strings are not VibeLang syntax; expressions in containers are.
func TestFormatVibex(t *testing.T) {
	inputs := map[string]string{
		"element":                "const el = <p>{x |> f(%)}</p>\n",
		"keyword-props":          "const el = <Show when={x} is=\"a\" match={1} try={2} effect={3} fork provide=\"y\"/>\n",
		"constrained-arrow":      "const id = <T extends User!Missing>(x: T) => x\n",
		"effect-return":          "const f = (): JSX.Element!! => <div/>\n",
		"effect-type-assertion":  "const el = <p>{x as A!!}</p>\n",
		"effect-type-child":      "const el = <Comp<A!!>>text</Comp>\n",
		"jsx-operands":           "effect function f() { const child = fork <b/>; const x = join <b/>; return try <b/> }\n",
		"error-before-jsx":       "error Timeout\n<App/>\n",
		"generic-catch":          "const el = <p>{x catch <E,>(e: E) => 1}</p>\n",
		"relational-pattern":     "const el = match (s) { when < limits[/b/.source]: <A/>; default: <B/>; }\n",
		"effect-type-assignment": "const el = <p>{do { const p: A!!=src; p }}</p>\n",
		"regex-comparison":       "const el = <p>{a < /re/.source.length}</p>\n",
		"self-closing":           "const el = <Box value={tryIt()}/>\n",
		"fragment":               "const el = <><b/><i/></>\n",
		"assertion":              "const el = <p>{x as T}</p>\n",
		"generic-arrow":          "const id = <T,>(x: T) => x\nconst el = <p>{id(1)}</p>\n",
		"effect-generic-arrow":   "const id = effect <T,>(x: T) => x\n",
		"component-type":         "const el = <Box<string!!> value={x}/>\n",
		"remainder":              "const el = <p>{n % 2}</p>\n",
		"non-null":               "const el = <p>{x!}</p>\n",
		"keywords":               "const el = <effect><try.all/><fork.in/><error/><schema/><data/><service/><match/><do/></effect>\n",
		"member":                 "const el = <UI.Box><svg:path /></UI.Box>\n",
		"comparison":             "const el = <p>{a < b ? a : b}</p>\n",
		"text":                   "const el = <p>Hi! 50% off &amp; |&gt; // text</p>\n",
		"whitespace":             "const el = <p> first  second\n third &nbsp; fourth </p>\n",
		"attribute-string":       "const el = <Box title=\"{try p} % !\"/>\n",
		"template":               "const el = <p>{`! % |> ${x}`}</p>\n",
		"regex":                  "const el = <p>{/[!%>]/.test(s)}</p>\n",
		"comment":                "const el = <p>{/* c */}{x}</p>\n",
		"match":                  "const el = <p>{match (x) { when 0: <Zero/>; default: <Other/>; }}</p>\n",
		"topic-arrow":            "const el = x |> <Box f={() => %}>{%}</Box>\n",
		"do":                     "const el = <p>{do { const n = 1; n }}</p>\n",
		"effect-prop":            "const el = <Box run={effect () => try load()} job={effect { return try load() }}/>\n",
		"catch":                  "const el = <p>{load() catch () => <b/>}</p>\n",
		"try-prop":               "effect function view() { return <Box value={try load()}/> }\n",
		"try-child":              "effect function view() { return <p>{try load()}</p> }\n",
		"spread":                 "effect function view() { return <Box {...try props()}/> }\n",
		"batch":                  "effect function view() { return <p>{try.all [a(), b()]}</p> }\n",
		"fork-join":              "effect function view() { const child = fork task(); return <p>{join child}</p> }\n",
		"throw":                  "effect function view() { return <p>{x ?? throw <Missing/>}</p> }\n",
		"declarations":           "error Missing\nconst id = <T,>(x: T) => x\nclass C { effect render() { return <b/> } }\n",
		"solid-project-icons":    "export function Icon(p: { name: string }) { return <Show when={p.name}><svg class=\"icon\"><path d=\"M0 0\"/></svg></Show> }\n",
		"react-licenses":         "export function Licenses(p: { names: string[] }) { return <section>{p.names.map(name => <article key={name}>{name}</article>)}</section> }\n",
		"solid-history":          "const pick = <T extends { id: string },>(x: T) => x\nexport function History(p) { return <For each={p.rows}>{row => <span>{pick(row).id}</span>}</For> }\n",
	}
	// Accepted VIP-39 panel witnesses, retained as named repository corpus.
	witnesses, err := filepath.Glob("testdata/vibex/*.vibex")
	if err != nil {
		t.Fatal(err)
	}
	if len(witnesses) != 3 {
		t.Fatalf("want three VIP-39 witnesses, got %d", len(witnesses))
	}
	for _, path := range witnesses {
		text, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		inputs[filepath.Base(path)] = string(text)
	}
	for _, host := range []string{"identity", "dprint"} {
		t.Run(host, func(t *testing.T) {
			formatter := TypeScriptFormatter(func(text string) (string, error) { return text, nil })
			if host == "dprint" {
				formatter = dprintFormatterForFile(t, "file.tsx")
			}
			for name, source := range inputs {
				t.Run(name, func(t *testing.T) {
					once, err := Format("view.vibex", source, formatter)
					if err != nil {
						t.Fatal(err)
					}
					if err := sameProgram("view.vibex", source, once); err != nil {
						t.Fatal(err)
					}
					twice, err := Format("view.vibex", once, formatter)
					if err != nil {
						t.Fatal(err)
					}
					if twice != once {
						t.Fatalf("not idempotent:\n%s\nthen:\n%s", once, twice)
					}
					// The identity host must preserve every byte, including JSX text.
					if host == "identity" && once != source {
						t.Fatalf("identity changed source:\n%s", once)
					}
					for _, kept := range []string{"/* c */", "Hi! 50% off &amp; |&gt; // text", " first  second\n third &nbsp; fourth ", "<T,>"} {
						if strings.Contains(source, kept) && !strings.Contains(once, kept) {
							t.Fatalf("lost %q:\n%s", kept, once)
						}
					}
				})
			}
		})
	}
}

func TestFormatVibexRejectsTSXAmbiguities(t *testing.T) {
	for _, tc := range []struct{ name, source, diagnostic string }{
		{"angle assertion", "const x = <T>value", "JSX element 'T' has no corresponding closing tag"},
		{"generic arrow", "const f = <T>(x: T) => x", "Did you mean"},
		{"generic effect arrow", "const f = effect <T>(x: T) => x", "',' expected"},
		{"unescaped JSX text", "const el = <p>a |> b</p>", "Did you mean"},
		{"adjacent less-than and regex", "const x = a </b/.source.length", "',' expected"},
		{"JSX pattern", "const x = match (n) { when <b/>: 1; default: 2; }", "Unterminated regular expression literal"},
		{"less-than regex pattern", "const el = match (s) { when < /b/: <A/>; default: <B/>; }", "Identifier expected"},
		{"strict equality regex pattern", "const el = match (s) { when === /b/: <A/>; default: <B/>; }", "Identifier expected"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Format("bad.vibex", tc.source, func(s string) (string, error) { return s, nil })
			if err == nil || !strings.Contains(err.Error(), tc.diagnostic) {
				t.Fatalf("want %q for %q, got %v", tc.diagnostic, tc.source, err)
			}
		})
	}
}

func TestFormatVibexRejectsMalformedJSX(t *testing.T) {
	_, err := Format("bad.vibex", "const el = <p>{</p>", func(s string) (string, error) { return s, nil })
	if err == nil || !strings.Contains(err.Error(), "Expression expected") {
		t.Fatalf("want JSX expression diagnostic, got %v", err)
	}
}

func TestFormatVibexRefusesChangedJSX(t *testing.T) {
	for _, tc := range []struct{ before, after, diagnostic string }{
		{"Hello", "Goodbye", "the TypeScript formatter changed JSX text"},
		{"50%", "51%", "the TypeScript formatter changed JSX text"},
		{"&amp;", "&lt;", "the TypeScript formatter changed JSX text"},
		{"one", "two", `"one" became "two"`},
	} {
		source := "const el = <p title=\"one\">Hello 50% &amp; a  b</p>\n"
		_, err := Format("view.vibex", source, func(s string) (string, error) { return strings.Replace(s, tc.before, tc.after, 1), nil })
		if err == nil || !strings.Contains(err.Error(), tc.diagnostic) {
			t.Errorf("want %q for JSX change %q -> %q, got %v", tc.diagnostic, tc.before, tc.after, err)
		}
	}
}

func TestFormatVibeKeepsTSMode(t *testing.T) {
	source := "const id = <T>(x: T) => x\nconst value = <number>n\n"
	once, err := Format("plain.vibe", source, func(s string) (string, error) { return s, nil })
	if err != nil {
		t.Fatal(err)
	}
	if once != source {
		t.Fatalf("changed TS syntax: %s", once)
	}
}

func TestFormatVibexRestoresHostTextWhitespace(t *testing.T) {
	source := "const el = <p> one  two &amp; three </p>\n"
	got, err := Format("view.vibex", source, func(s string) (string, error) {
		return strings.Replace(s, " one  two &amp; three ", "\n  one two &amp; three\n", 1), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if got != source {
		t.Fatalf("JSX whitespace changed:\n%s", got)
	}
}
