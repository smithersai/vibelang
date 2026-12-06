// The minimal valid context of each inline form in the VibeLang column of
// SKILL.md's "Forms" table. check-skill-forms.ts puts each form where %FORM%
// stands, replacing each `…` in it with the next `fill` value (or the only
// one), and compiles every program with no diagnostic allowed but its expect. A form with no
// context here, or a context whose form the table no longer shows, fails.

// `files` are written beside the program, such as the native source an ffi
// import reads. `expect` is the one diagnostic code a form the table shows as
// a mistake must fail with; it may report nothing else.
export type FormContext = { form: string; program: string; fill?: string[]; files?: Record<string, string>; expect?: string }

const notFound = "export error NotFound { id: string }\n"
const users = "export interface User { id: string }\n" + notFound + "export service Users { find(id: string): User!NotFound }\n"
const runnable = "declare function a(): number!!\ndeclare function b(): string!!\n"
const worker = "declare function w(): number!!\n"
const delivery = "export data Delivery { Waiting; Sent { tracking: string } }\n"
const api = "export schema Id = brand string\nexport schema Note { readonly id: Id; readonly title: string }\nexport schema error NotFound { readonly id: Id }\n"
const note = "export schema Note { readonly id: string; readonly title: string }\n"
const database = note + "export schema database Db (dialect: \"sqlite\") { table notes: Note { primary key (id) } }\n"
const query = (form: string) => database + `export effect function example(id: string) { return ${form} }\n`
const hdr = "@repr(\"C\") export schema Hdr { readonly w: u32 }\n"
const inEffect = (setup: string) => setup + "export effect function example() { return %FORM% }\n"
const statement = (setup: string) => setup + "export effect function example() { %FORM% }\n"
const exported = (setup = "") => setup + "export %FORM%\n"
const value = (setup = "") => setup + "export const example = %FORM%\n"

export const formContexts: FormContext[] = [
  { form: "effect function load(id) { … }", program: exported(), fill: ["return id"] },
  { form: "effect { … }", program: value(), fill: ["return 1"] },
  { form: "try e", program: inEffect("declare const e: number!!\n") },
  { form: "throw err", program: statement(notFound + "declare const err: NotFound\n") },
  { form: "e catch (err) => …", program: inEffect(notFound + "declare const e: string!NotFound\n"), fill: ["err.id"] },
  { form: "e catch () => v", program: inEffect(notFound + "declare const e: string!NotFound\nconst v = \"guest\"\n") },
  { form: "e catch effect (err) => { … }", program: inEffect(notFound + "declare const e: string!NotFound\n"), fill: ["try log(err.id); return err.id"] },
  { form: "e catch { when NotFound: guest; when Slow(let s): try wait(s), \"late\" }", program: inEffect(notFound + "export error Slow { ms: number }\ndeclare const e: string!(NotFound | Slow)\nconst guest = \"guest\"\ndeclare function wait(s: Slow): void!!\n") },
  { form: "default:", program: notFound + "export error Gone\ndeclare const e: string!(NotFound | Gone)\nexport effect function example() { return e catch { when NotFound: \"guest\"; %FORM% \"other\" } }\n" },
  { form: "error E { id: string }", program: exported() },
  { form: "error Timeout", program: exported() },
  { form: "schema error E { id: string }", program: exported() },
  { form: "service Users { find(id: string): User!NotFound }", program: exported("export interface User { id: string }\n" + notFound) },
  { form: "static readonly key = \"app/Users\"", program: "export service Users { find(id: string): string!!; %FORM% }\n" },
  { form: "static readonly defaultValue = () => ({ … })", program: "export service Settings { readonly retries: number; %FORM% }\n", fill: ["retries: 3"] },
  { form: "Context.Reference", program: value() },
  { form: "const users = try Users; try users.find(id)", program: users + "export effect function example(id: string) { %FORM% }\n" },
  { form: "try (try Users).find(id)", program: users + "export effect function example(id: string) { return %FORM% }\n" },
  { form: "Layer.effect(Users, effect { …; return { … } })", program: value(users), fill: ["const prefix = \"u\"", "find: (id: string) => succeed({ id: prefix + id })"] },
  { form: "Layer.succeed(Users, impl)", program: value(users + "declare const impl: Users.Shape\n") },
  { form: "provide AppLive, Users = u { try a(); try b() }", program: statement(users + "export service Clock { now(): number!! }\ndeclare const AppLive: Layer.Layer<Clock>\ndeclare const u: Users.Shape\ndeclare function a(): void!!Clock\ndeclare function b(): void!!Users\n") },
  { form: "schema User { id: string; nick?: string; role: \"admin\" | \"member\"; home: Address }", program: exported("export schema Address { city: string }\n") },
  { form: "schema Code = \"a\" | \"b\"", program: exported() },
  { form: "schema Id = brand string", program: exported() },
  { form: "schema Port = int where 1..65535", program: exported() },
  { form: "0..<1", program: "export schema Ratio = number where %FORM%\n" },
  { form: "/re/", program: "export schema Slug = string where %FORM%\n" },
  { form: "(s) => …", program: "export schema Short = string where %FORM%\n", fill: ["s.length <= 16"] },
  { form: "&&", program: "export schema Slug = string where /^[a-z-]+$/ %FORM% (s) => s.length <= 16\n" },
  { form: "Port.make(0)", program: "export schema Port = int where 1..65535\nexport const example = %FORM%\n", expect: "EK7704" },
  { form: "brand UserId = string", program: exported() },
  { form: "brand Pos = number where (n) => n > 0", program: exported() },
  { form: "try Pos(n)", program: "export brand Pos = number where (n) => n > 0\nexport effect function example(n: number) { return %FORM% }\n" },
  { form: "x is Pos", program: "export brand Pos = number where (n) => n > 0\nexport function example(x: number): boolean { return %FORM% }\n" },
  { form: "Pos.option(n)", program: "export brand Pos = number where (n) => n > 0\nexport function example(n: number) { return %FORM% }\n" },
  { form: "Pos.result(n)", program: "export brand Pos = number where (n) => n > 0\nexport function example(n: number) { return %FORM% }\n" },
  { form: "brand PosInt = Pos & Int", program: "export brand Pos = number where (n) => n > 0\nexport brand Int = number where (n) => Number.isInteger(n)\nexport %FORM%\n" },
  { form: "export global brand Hash = Uint8Array where (b) => b.length === 32", program: "%FORM%\n" },
  { form: "schema data Shape { Empty; Circle { radius: number } }", program: exported() },
  { form: "api NotesApi { base \"/api\"; PUT \"/notes/:id\" as save (path: { id: Id }, body: Note) -> Note ! NotFound @ 404; group admin { … } }", program: exported(api), fill: ["GET \"/stats\" as stats -> { readonly notes: number }"] },
  { form: "path", program: "export api A { GET \"/a/:id\" as a (%FORM%: { id: string }) -> string }\n" },
  { form: "query", program: "export api A { GET \"/a\" as a (%FORM%: { q: string }) -> string }\n" },
  { form: "headers", program: "export api A { GET \"/a\" as a (%FORM%: { authorization: string }) -> string }\n" },
  { form: "body", program: "export api A { POST \"/a\" as a (%FORM%: { title: string }) -> string }\n" },
  { form: "data Delivery { Waiting; Sent { tracking: string } }", program: exported() },
  { form: "Delivery.Waiting()", program: value(delivery) },
  { form: "Delivery.Sent({ tracking })", program: value(delivery + "const tracking = \"1Z\"\n") },
  { form: "data Outcome<A, E> { … }", program: exported(), fill: ["Ok { value: A }; Err { error: E }"] },
  { form: "match (x) { when \"a\": 1; when { _tag: \"Sent\", let tracking }: tracking; default: 0; }", program: value(delivery + "declare const x: \"a\" | Delivery\n") },
  { form: "fork w()", program: inEffect(worker) },
  { form: "fork.in(scope) w()", program: worker + "export effect function example(scope: Scope.Scope) { return %FORM% }\n" },
  { form: "fork.scoped w()", program: inEffect(worker) },
  { form: "Scope", program: "export type Example = %FORM%.Scope\n" },
  { form: "fork.detached w()", program: inEffect(worker) },
  { form: "join f", program: worker + "export effect function example() { const f = fork w(); return %FORM% }\n" },
  { form: "try.all [a(), b()]", program: inEffect(runnable) },
  { form: "try all([a(), b()])", program: inEffect(runnable) },
  { form: "try.race [a(), b()]", program: inEffect(runnable) },
  { form: "try.any [a(), b()]", program: inEffect(runnable) },
  { form: "try.allSettled [a(), b()]", program: inEffect(runnable) },
  { form: "Exit", program: "export type Example = %FORM%.Exit<number>\n" },
  { form: "for concurrent(4) (const x of xs) { try f(x) }", program: statement("declare const xs: number[]\ndeclare function f(x: number): void!!\n") },
  { form: "for concurrent (…)", program: statement("declare const xs: number[]\ndeclare function f(x: number): void!!\n").replace("%FORM%", "%FORM% { try f(x) }"), fill: ["const x of xs"] },
  { form: "for try (const x of s) { … }", program: statement("declare const s: Stream.Stream<number>\n"), fill: ["try log(x)"] },
  { form: "effect function* ticks() { yield 1; try sleep(\"1 second\"); yield 2 }", program: exported() },
  { form: "uninterruptible { try a(); restore { try b() } }", program: statement(runnable) },
  { form: "interruptible { try poll() }", program: statement("declare function poll(): void!!\n") },
  { form: "try scoped(effect { const r = try acquireRelease(open(), (r) => close(r)); … })", program: inEffect("declare function open(): { id: number }!!\ndeclare function close(r: { id: number }): void!!\n"), fill: ["return r.id"] },
  { form: "defer try orDie(close())", program: statement(notFound + "declare function close(): void!NotFound\n") },
  { form: "defer { … }", program: statement(""), fill: ["try log(\"closed\")"] },
  { form: "defer (exit) { … }", program: statement(""), fill: ["try log(exit._tag)"] },
  { form: "try ensuring(effect { … }, cleanup)", program: inEffect("declare const cleanup: void!!\n"), fill: ["return 1"] },
  { form: "try onExit(effect { … }, (exit) => …)", program: inEffect(""), fill: ["return 1", "log(exit._tag)"] },
  { form: "match (try exit(load())) { when Exit.Success(let v): v; when Exit.Failure(let cause): …; }", program: inEffect(notFound + "declare function load(): number!NotFound\n"), fill: ["Cause.squash(cause)"] },
  { form: "try sync(() => count * 2)", program: inEffect("const count = 2\n") },
  { form: "try promise(() => load())", program: inEffect("declare function load(): Promise<number>\n") },
  { form: "try Effect.try({ try: () => JSON.parse(s), catch: (e) => new Bad({ e }) })", program: "export error Bad { e: unknown }\nexport effect function example(s: string) { return %FORM% }\n" },
  { form: "try tryPromise({ try: (signal) => sdk.get(id, { signal }), catch: (e) => new Bad({ e }) })", program: "export error Bad { e: unknown }\ndeclare const sdk: { get(id: string, options: { signal: AbortSignal }): Promise<string> }\nexport effect function example(id: string) { return %FORM% }\n" },
  { form: "try withSpan(effect { … }, \"load\")", program: inEffect(""), fill: ["return 1"] },
  { form: "schema database Db (dialect: \"sqlite\") { table notes: Note { primary key (id) } }", program: exported(note) },
  { form: "try Db.sql`SELECT id FROM notes WHERE id = ${id}`", program: query("%FORM%") },
  { form: ".one", program: query("try Db.sql%FORM%`SELECT id FROM notes WHERE id = ${id}`") },
  { form: "Option", program: "export type Example = %FORM%.Option<number>\n" },
  { form: ".oneOrFail", program: query("try Db.sql%FORM%`SELECT id FROM notes WHERE id = ${id}`") },
  { form: "AS", program: query("try Db.sql`SELECT count(*) %FORM% n FROM notes WHERE id = ${id}`") },
  { form: "${…}", program: query("try Db.sql`SELECT id FROM notes WHERE id = %FORM%`"), fill: ["id"] },
  { form: "Db.sql.in(xs)", program: database + "export effect function example(xs: ReadonlyArray<string>) { return try Db.sql`SELECT id FROM notes WHERE id IN ${%FORM%}` }\n" },
  { form: "@repr(\"C\") schema Hdr { readonly w: u32 }", program: "%FORM%\nexport type Example = Hdr\n" },
  { form: "Hdr.alloc()", program: value(hdr) },
  { form: "Hdr.read(buf)", program: value(hdr + "declare const buf: Uint8Array\n") },
  { form: "foreign \"c\" from \"libimg\" { pure fn area(h: ptr<Hdr>): u64; effect fn decode(src: slice<u8>, out: mut slice<u8>): void ! DecodeError }", program: exported(hdr + "export error DecodeError { code: number }\n") },
  { form: "slice<u32>", program: "export foreign \"c\" from \"libsum\" { pure fn sum(xs: %FORM%): u64 }\n" },
  { form: "Uint32Array", program: "export type Example = %FORM%\n" },
  { form: "import { add } from \"./math.c\" with { type: \"ffi\" }", program: "%FORM%\nexport const example: number = add(1, 2)\n", files: { "math.c": "int add(int a, int b) { return a + b; }\n" } },
  { form: "provide Capability.allowAll { … }", program: "import { Capability } from \"vibelang-runtime/ffi\"\nexport effect function example() { %FORM% }\n", fill: ["return 1"] },
  { form: "vibelang-runtime/ffi", program: "import { Capability } from \"%FORM%\"\nexport const example = Capability.allowAll\n" },
  { form: "export effect function main() { … }", program: "%FORM%\n", fill: ["try log(\"started\")"] },
  { form: "NodeRuntime.runMain(Effect.provide(main(), NodeServices.layer))", program: "import * as NodeRuntime from \"@effect/platform-node/NodeRuntime\"\nimport * as NodeServices from \"@effect/platform-node/NodeServices\"\nexport effect function main() { try log(\"started\") }\n%FORM%\n" },
  { form: "await runPromise(main())", program: "export effect function main() { return 1 }\nexport const example = %FORM%\n" }
]
