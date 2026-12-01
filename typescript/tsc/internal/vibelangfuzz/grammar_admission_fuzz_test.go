package vibelangfuzz

import (
	"context"
	"fmt"
	"hash/fnv"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// Appendix A is an admission rule, not an implementation-derived allowlist.
// The implication includes programs with type/name/placement errors: those
// errors do not authorize a syntax absent from the language.
const grammarAdmissionQuote = "VibeLang's grammar is TypeScript's, plus four TC39 proposals and the productions below."
const grammarThrowQuote = `"throw" UnaryExpression[?Yield, ?Await] [lookahead ∉ ThrowExpressionInvalidPunctuator]`
const grammarModuleImportQuote = "ImportDeclaration = an ordinary TypeScript import declaration using ModuleSpecifier"
const grammarAdmissionRecoveryQuote = "parses, then the top-level-shorthand rule rejects it"
const grammarAdmissionPlainBodyQuote = "The body of any source callable without an `effect` modifier parses with `[~Effect]`"
const grammarTopicQuote = "%` is the topic: the left side's value, evaluated once."

func TestGrammarAdmissionQuoted(t *testing.T) {
	if !strings.Contains(SpecText(grammarAppendix), grammarAdmissionQuote) {
		t.Fatal("Appendix A admission quote changed; review the oracle")
	}
	// The fourth proposal is VIP-41's throw expression, written in a notation the
	// production reader skips, so grammarBuildGrammar restates it; a reworded
	// production must be restated again. VIP-40's ModuleDeclaration is read directly.
	if !strings.Contains(SpecText(grammarAppendix), grammarThrowQuote) {
		t.Fatal("Appendix A ThrowExpression production changed; review grammarBuildGrammar's ThrowExpression")
	}
	if !strings.Contains(SpecText(grammarAppendix), grammarModuleProduction) || !strings.Contains(SpecText(grammarAppendix), grammarModuleImportQuote) {
		t.Fatal("Appendix A ModuleDeclaration changed; review the ScriptItem hook and TsImportDeclaration")
	}
	if !strings.Contains(SpecText(grammarAppendix), grammarAdmissionRecoveryQuote) {
		t.Fatal("Appendix A shorthand recovery quote changed; review syntax rejection")
	}
	if !strings.Contains(SpecText(grammarAppendix), grammarAdmissionPlainBodyQuote) {
		t.Fatal("Appendix A source-callable context quote changed; review pending-key grouping")
	}
	// The topic grammar is incorporated from the pinned proposal, not TS.
	if !strings.Contains(SpecText("../vips/0023-pipe.md"), grammarTopicQuote) {
		t.Fatal("VIP-23 topic quote changed; review the external grammar")
	}
}

var grammarFiberBinding = regexp.MustCompile(`\b(?:const|let|var)\s+(?:fork|join)\b`)

// grammarFiberPattern is fork or join heading an is pattern, after an optional
// not or an opening parenthesis: the parser reads the word as a pattern
// identifier where Appendix A reserves it.
var grammarFiberPattern = regexp.MustCompile(`\bis\s+(?:not\s+|\(\s*)*(fork|join)\b`)

// grammarAbstractError is the legacy abstract error root, which Appendix A's
// ErrorStart ("error" BindingIdentifier) does not admit.
var grammarAbstractError = regexp.MustCompile(`\babstract\s+(?:schema\s+)?error\s+[A-Za-z_$]`)

var grammarFiberParameter = regexp.MustCompile(`\beffect\s+function\b[^(]*\([^)]*\b(?:fork|join)\b`)

var admissionLab = sync.OnceValues(func() (*grammarLab, error) {
	return grammarNewGrammarLab(SpecText(grammarAppendix), grammarAppendix)
})

// TypeScript reads expression type arguments speculatively: it rewinds a
// `<` list that does not close or that the next token cannot follow
// (tryParseTypeArgumentsInExpression in internal/parser/parser.go). An Earley
// set keeps that doomed reading alive, and it can scan a later line's first
// token, so ASI never fires for the relational reading TypeScript commits to:
// `C < readonly` newline `{ T` newline `T }` has no derivation. A sentence
// with none is read again without the instantiation alternatives.
var admissionRelationalLab = sync.OnceValues(func() (*grammarLab, error) {
	return grammarNewGrammarLabReading(SpecText(grammarAppendix), grammarAppendix, true)
})

// Keyed witnesses stay keyed when the valid seed list is reordered. Mutations
// operate only in the explicitly bounded TS subset of the grammar lab. A
// mismatch can be a compiler admission bug OR an incomplete lab; minimize and
// classify before adding a pending line.
// grammarAdmissionRawSeeds is how many archived seeds an unkeyed input's first
// byte selects among. grammarAdmissionRawPrefix names them, by key, in their
// archived order, so the corpus's raw inputs replay the same programs however
// grammarAdmissionSeeds grows: a seed inserted anywhere in that list no longer
// moves the archived replays (TestGrammarAdmissionRawPrefixFrozen).
const grammarAdmissionRawSeeds = 156

var grammarAdmissionRawPrefix = [grammarAdmissionRawSeeds]string{
	"plain", "native-export-modifiers", "native-export-assignment-modifiers", "native-import-modifiers",
	"native-import-clauses", "native-type-exports", "native-export-names", "native-default-object-export",
	"native-default-class-export", "native-optional-tuple", "native-bitwise", "native-division",
	"native-exponentiation", "asserted-is-expression", "effect-optional-class-member", "is-bitwise-continuation",
	"native-import-meta", "native-new-target", "import-meta-property", "native-dynamic-import",
	"native-dynamic-import-arity", "declaration-name-context", "effect", "block",
	"catch-arrow", "fork", "join", "is-operand-precedence",
	"is-relational-operand-precedence", "pipe", "pipe-chain", "function-kind",
	"try-function-fork", "catch-value", "throw-expression", "throw-expression-return",
	"inline-module", "inline-module-no-name", "service-shape", "layer-declaration",
	"trailing-block", "trailing-block-bare", "async-shorthand", "fork-block",
	"native-destructuring-initializer", "native-destructuring-initializer-array", "native-cover-initialized-name", "native-cover-initialized-name-const",
	"effect-element-access", "production-producer", "production-effect-class-method", "production-producer-method",
	"production-effect-object-method", "production-pipe-try", "production-fork-scoped", "production-fork-in",
	"production-try-all", "production-for-concurrent", "production-for-concurrent-limit", "production-for-try",
	"production-interruption", "production-provide", "production-service", "production-error",
	"production-schema-error", "production-schema", "production-schema-alias", "production-data",
	"production-match", "production-match-patterns", "production-match-combined", "production-is",
	"pattern-member-line-break", "pattern-member-logical-line-break", "production-effect-type", "production-effect-type-omitted",
	"production-effect-type-as", "production-do", "native-leading-bang", "production-effect-type-paren",
	"production-effect-type-group", "production-call-signature", "effect-type-mix", "schema-type-parameters",
	"for-concurrent-line-break", "schema-no-body", "provider-expression", "effect-type-trailing-bang",
	"effect-type-line-break", "service-class", "try-in-generator-effect-identifier", "try-in-generator",
	"or-binding-reserved-name", "data-separators", "join-for-head", "join-outside-effect-empty",
	"service-separators", "effect-overload-line-break", "instantiation-before-operator", "effect-type-slot-line-break",
	"service-rejected-async-member", "join-for-head-line-break", "interruption-outside-effect", "interruption-in-generator",
	"fiber-in-generator", "error-no-end", "error-no-end-schema", "fiber-binding-arrow",
	"native-function-overload", "join-nested-plain", "for-of-async-module", "native-async-for-of-context",
	"native-asserted-for-heads", "native-for-of-async", "native-for-await-async", "native-for-await",
	"native-for-await-placement", "reserved-expression-name", "throw-comma-warning", "schema-async-field",
	"schema-async-duplicate-modifier", "schema-static-async-field", "schema-static-field", "schema-static-field-line-break",
	"schema-static-field-alias", "schema-effect-field", "schema-effect-unsupported-field", "export-assignment",
	"import-equals", "data-member-not-field", "throw-comma-join", "schema-member-not-field",
	"module-reference-not-literal", "module-require-identifier", "module-specifier-keyword", "module-require-reserved-identifier",
	"import-relational-recovery", "import-meta-specifier", "import-meta-specifier-campaign", "import-relational-campaign",
	"schema-jsdoc-postfix-type", "schema-jsdoc-field-type", "schema-error-jsdoc-field-type", "is-contextual-schema",
	"is-contextual-error", "effect-type-parenthesized-trailing-bang", "native-regexp-literal", "native-regexp-unmatched-paren",
	"custom-declaration-export", "native-regexp-alternation", "native-instantiation-block-asi", "schema-interruption-name",
	"provide-identifier-head", "schema-mixed-async-effect-field", "throw-assertion-lookahead", "schema-field-initializer-typed",
}

// grammarAdmissionSeed is the live seed grammarAdmissionSeeds holds under key.
func grammarAdmissionSeed(key string) struct{ key, source string } {
	for _, s := range grammarAdmissionSeeds {
		if s.key == key {
			return s
		}
	}
	panic("grammarAdmissionRawPrefix names a seed grammarAdmissionSeeds lacks: " + key)
}

var grammarAdmissionSeeds = []struct{ key, source string }{
	{"plain", "const n = 1;"},
	{"native-export-modifiers", "export export { } ;"},
	{"native-export-assignment-modifiers", "export export default { value: 1 };"},
	{"native-import-modifiers", "export import value from \"missing\";"},
	{"native-import-clauses", "import type Value from \"pkg\";"},
	{"native-type-exports", "type Value = number; export type { Value };"},
	{"native-export-names", "type Value = number; export { try };"},
	{"native-default-object-export", "export default { value: 1 };"},
	{"native-default-class-export", "export default class { value = 1; }"},
	{"native-optional-tuple", "type T = [string?, number?];"},
	{"native-bitwise", "const n = a | b ^ c & d;"},
	{"native-division", "const n = 8 / 2 / 2;"},
	{"native-exponentiation", "const n = 2 ** 3 ** 2;"},
	{"asserted-is-expression", "is is is as join\n[ ]"},
	{"effect-optional-class-member", "class C { effect *g?() { yield 1; } }"},
	{"is-bitwise-continuation", "const b = x is > 1 & 2 + 3;"},
	{"native-import-meta", "const url = import.meta.url;"},
	{"native-new-target", "function f() { return new.target; }"},
	{"import-meta-property", "import.x;"},
	{"native-dynamic-import", "import ( join ) ; ;"},
	{"native-dynamic-import-arity", "import();"},
	{"declaration-name-context", "effect function join(p) { return try p; }"},
	{"effect", "effect function f(p) { return try p; }"},
	{"block", "const p = effect { return 1; };"},
	{"catch-arrow", "effect function f(p) { return p catch () => 1; }"},
	{"fork", "effect function f(p) { return fork p; }"},
	{"join", "effect function f(p) { return join p; }"},
	{"is-operand-precedence", "const b = x is 1 + 1;"},
	{"is-relational-operand-precedence", "const b = x is > 1 + 1; ;"},
	{"pipe", "const n = 1 |> % + 1;"},
	{"pipe-chain", "const n = 1 |> % + 1 |> % * 2;"},
	{"function-kind", "function f(p) { return try p; }"},
	{"try-function-fork", "try function f(p) { return fork\nfork p; }"},
	{"catch-value", "effect function f(p) { return p catch 1; }"},
	{"throw-expression", "function f(x, e) { return x ?? throw e; }"},
	{"throw-expression-return", "effect function f(p) { return throw try p; }"},
	{"inline-module", "module M { export const n = 1; }"},
	{"inline-module-no-name", "module { export const n = 1; }"},
	{"service-shape", "service Port: number;"},
	{"layer-declaration", "service S { n: number } layer Live: S { n: 1 }"},
	{"trailing-block", "function f() { return g(1) { return 2; }; }"},
	{"trailing-block-bare", "M {}"},
	{"async-shorthand", "async f() { return 1; }"},
	{"fork-block", "effect function f() { const a = fork { return 1; }; return join a; }"},
	// campaign37 mutation:fa4ea6cbedab637b: no initializer after a binding
	// pattern is TS1182, a native grammar rejection, not an admitted form.
	{"native-destructuring-initializer", "const { p = effect { return 1 ; } } ;"},
	{"native-destructuring-initializer-array", "const [a] ;"},
	// campaign69 mutation:2ffe5d61119bd700: an object literal with `p = v`
	// is TS1312, ECMAScript's CoverInitializedName early error.
	{"native-cover-initialized-name", "throw { p = effect { return 1 ; } } ;"},
	{"native-cover-initialized-name-const", "const x = { p = 1 };"},
	// campaign71 mutation:00606103e5734e4a: `effect` before `[` outside a
	// type member is an identifier, so this is an element access.
	{"effect-element-access", "effect [ a\n] ;"},
	// One valid program per Appendix A production, so mutation reaches each.
	{"production-producer", "effect function* g() { yield 1; }"},
	{"production-effect-class-method", "class C { effect m() { return 1; } }"},
	{"production-producer-method", "class C { effect *g() { yield 1; } }"},
	{"production-effect-object-method", "const o = { effect m() { return 1; } };"},
	{"production-pipe-try", "effect function f(p) { return p |> try %; }"},
	{"production-fork-scoped", "effect function f(p) { return fork.scoped p; }"},
	{"production-fork-in", "effect function f(s, p) { return fork.in(s) p; }"},
	{"production-try-all", "effect function f(p) { return try.all p; }"},
	{"production-for-concurrent", "effect function f(xs) { for concurrent (const x of xs) { try x; } }"},
	{"production-for-concurrent-limit", "effect function f(xs) { for concurrent (2) (const x of xs) { try x; } }"},
	{"production-for-try", "effect function f(xs) { for try (const x of xs) { x; } }"},
	{"production-interruption", "effect function f() { uninterruptible { restore { return 1; } } interruptible { return 2; } }"},
	{"production-provide", "effect function f(K, L) { provide K = 1, L { return 1; } }"},
	{"production-service", "service S { n: number; static readonly key: string = \"k\"; }"},
	{"production-error", "error E { readonly id: string; m() { return 1; } effect n() { return 1; } }"},
	{"production-schema-error", "schema error E { id: string }"},
	{"production-schema", "schema C { id: string }"},
	{"production-schema-alias", "schema C = string;"},
	{"production-data", "data D { A { x: number }; B }"},
	{"production-match", "const v = match (x) { when 1: 2; default: 3; };"},
	{"production-match-patterns", "const v = match (x) { when [let a, ...]: a; when { k: let b }: b; default: throw 1; };"},
	{"production-match-combined", "const v = match (x) { when not 1 and 2: 3; when (> 1 or < 0): 4; when if (y): 5; when P(let a): a; default: 6; };"},
	{"production-is", "const b = x is [let a];"},
	{"pattern-member-line-break", "is is join\n[ ]"},
	{"pattern-member-logical-line-break", "is is is and join\n[ ]"},
	{"production-effect-type", "type T = number!string!boolean;"},
	{"production-effect-type-omitted", "type T = number!!;"},
	{"production-effect-type-as", "const v = x as number!!;"},
	{"production-do", "const v = do { 1; };"},
	// campaign83 mutation:2dc0b1c30d510141: a `!` opening a type is TS17020.
	{"native-leading-bang", "type T = !\nstring ! ! boolean\n;\n; ;"},
	{"production-effect-type-paren", "type T = (number!string)[];"},
	{"production-effect-type-group", "type T = (1 | 2)!string;"},
	{"production-call-signature", "type T = { (): void };"},
	// Forms the compiler accepts and Appendix A does not derive.
	{"effect-type-mix", "type T = number | string!boolean;"},
	{"schema-type-parameters", "schema C<T> { a: T }"},
	{"for-concurrent-line-break", "effect function f() { for concurrent\n(const x of [1]) x; }"},
	{"schema-no-body", "schema C string"},
	{"provider-expression", "effect function f(K, L) { provide K => 1, L { 1; } }"},
	{"effect-type-trailing-bang", "type T = number!string!;"},
	{"effect-type-line-break", "type T = number !\n! ;"},
	{"effect-type-line-break-equality", "declare const a: number\nconst loose = a as number!\n!== a"},
	{"try-assignment-target", grammarTryAssignmentSources[0]},
	{"hashbang-comment", grammarHashbangForms[0]},
	{"service-class", "service class S { n: number }"},
	{"try-in-generator-effect-identifier", "function* g() { effect % try 1; }"},
	{"try-in-generator", "function* g() { try 1; }"},
	{"or-binding-reserved-name", "const b = x is [let let or a];"},
	{"data-separators", "data D { A { x : number } ; ; B }"},
	{"data-separators-leading", "data D { ; A }"},
	{"data-separators-final", "data D { A;; }"},
	{"data-separators-empty", "data D { ; }"},
	{"join-for-head", "effect function f(xs) { for (join x of xs) { x; } }"},
	{"join-outside-effect-empty", "join [ ]"},
	{"service-separators", "service S { n : number ; ; m : string }"},
	{"effect-overload-line-break", "effect function f ( xs )\neffect { for ( const x of xs ) { try x ; } }"},
	{"instantiation-before-operator", "schema\nC < T > ?? { a : T }"},
	{"effect-type-slot-line-break", "{ type T =\nnumber ! string !\nboolean }"},
	{"service-rejected-async-member", "service S { n : number ; async static readonly key : string = \"k\" ; }"},
	{"join-for-head-line-break", "effect function f(xs) { for (join\nx\nof xs) { x; } }"},
	{"interruption-outside-effect", "function f() { uninterruptible { return 1; } }"},
	{"interruption-in-generator", "function* f() { uninterruptible { return 1; } }"},
	{"fiber-in-generator", "function * g (\n) { join effect % 1 ; }"},
	{"error-no-end", "error E effect { id: string }"},
	{"error-no-end-schema", "schema error E effect { id: string }"},
	{"fiber-binding-arrow", "const f = effect join => 1;"},
	{"native-function-overload", "function f(p: number): number; function f(p: number) { return p; }"},
	{"join-nested-plain", "effect effect => function f(p) { return join p; }"},
	{"for-of-async-module", "for (async of xs) {}"},
	{"native-async-for-of-context", "async function f(xs) { for (async of xs) {} }"},
	{"native-asserted-for-heads", "async function f(xs) { for (async as async of xs) {} }"},
	{"native-for-of-async", "async\nfunction f ( xs ) { for ( async of xs ) effect { } }"},
	{"native-for-await-async", "async function f(xs) { for await (async of xs) {} }"},
	{"native-for-await", "async function f(xs) { for await (const x of xs) { x; } }"},
	{"native-for-await-placement", "async\nfunction f ( xs ) { for await ( const of xs ) effect { x ; } }"},
	{"reserved-expression-name", "throw effect function join(p) { return try p; }"},
	{"throw-comma-warning", "effect function f(e) { return [throw e, 1]; }"},
	{"schema-async-field", "schema S { async id: Missing }"},
	{"schema-async-duplicate-modifier", "schema S { async async id: Missing }"},
	{"schema-static-async-field", "schema S { static async async id : Missing }"},
	{"schema-static-field", "schema S { static id : Missing }"},
	{"schema-static-field-line-break", "schema S { static\nid : Missing } ;"},
	{"schema-static-field-alias", "schema S = { static id: Missing };"},
	{"schema-effect-field", "schema S { effect id : string }"},
	{"schema-effect-unsupported-field", "schema S { effect id : Missing }"},
	{"export-assignment", "export = 1 ;"},
	{"import-equals", "import x = require ( \"m\" ) ; import y = N . a ;"},
	{"data-member-not-field", "data D { A { x : number\nnumber } ; B }"},
	{"throw-comma-join", "effect function f ( e ) { return [ join throw e , 1 ] ; }"},
	{"schema-member-not-field", "schema C {\nstring }"},
	{"module-reference-not-literal", "import x = require ( ( \"m\" ) ) ; ; import y = N . a ;"},
	{"module-require-identifier", "import x = require(join);"},
	{"module-specifier-keyword", "import static\nx;"},
	{"module-require-reserved-identifier", "import x = require(static);"},
	{"import-relational-recovery", "import < value;"},
	{"import-meta-specifier", "import import.meta;"},
	{"import-meta-specifier-campaign", "import import . meta\nmeta . url ; ;"},
	{"import-relational-campaign", "1\nimport < require(join)"},
	{"schema-jsdoc-postfix-type", "schema C { id: string? }"},
	{"schema-jsdoc-field-type", "schema C { id: ?? string }"},
	{"schema-error-jsdoc-field-type", "schema error E { id: ?? string }"},
	{"is-contextual-schema", "const b =\nschema is 1 + 1 ;"},
	{"is-contextual-error", "const b =\nerror is 1 + 1 ;"},
	{"effect-type-parenthesized-trailing-bang", "{ type T = (\nnumber ! string ! )\nboolean }"},
	{"native-regexp-literal", "n = / 2 /\n2\n;"},
	{"native-regexp-unmatched-paren", "n = / ) 2 /\n2\n;"},
	{"custom-declaration-export", "type Value = number ; export service type { Value } ;"},
	{"native-regexp-alternation", "n = / |> 2 /\n2\n;"},
	{"native-instantiation-block-asi", "schema\nC < T >\n{ a :\nT\nT }"},
	{"schema-interruption-name", "schema uninterruptible { effect id : join }"},
	{"provide-identifier-head", "provide is is is is as join\n[\n]"},
	{"schema-mixed-async-effect-field", "schema S { async async effect id : Missing }"},
	{"throw-assertion-lookahead", "const b = throw 1 as 1 ?? 1"},
	{"schema-field-initializer-typed", "schema S { key : Missing = \"k\" }"},
	{"native-class-expression-type-parameters", "const C = class <T> { a?: T };"},
	{"schema-duplicate-readonly-field", "schema S { readonly readonly id : Missing }"},
	{"schema-duplicate-readonly-alias", "schema S = { readonly readonly id: Missing };"},
	{"schema-async-untyped-alias", "schema S = { async async\nid : Missing\n}"},
	{"schema-readonly-method", "schema S = { readonly id ( ) }"},
	{"schema-field-initializer-untyped-alias", "schema S = { id ? = Missing }"},
	{"effect-type-assertion-trailing-bang", "x = <number ! string !> y;"},
	{"native-type-accessor-signatures", "type T = { get size(): number; set size(v: number) };"},
	{"schema-readonly-method-static", "schema S = { static readonly id() }"},
	{"schema-readonly-method-async", "schema S = { async readonly id() }"},
	{"schema-field-initializer-numeric", "schema S = { 1 ? = Missing }"},
	{"native-literal-initializer-rejection", "schema S = { 'id' = Missing }"},
	{"native-getter-parameter", "type T = { get size(x: number): number }"},
	{"native-setter-arity", "type T = { set size() }"},
	{"schema-async-method", "schema S = { async readonly (\n) }"},
	{"schema-signature-parameter-modifier", "schema S = { readonly; (static static) }"},
	{"schema-async-last-alias-field", "schema S = { fork:\nasync\nasync Missing\n}"},
	{"schema-effect-field-readonly", "schema S { readonly effect id : string }"},
	{"schema-effect-field-nested", "schema S { a : { effect id : string } }"},
	{"schema-effect-field-alias-union", "schema S = { effect id : string } | { other : number }"},
	{"schema-effect-field-tuple", "schema S = [ { effect id : string } ]"},
	{"native-static-schema-error", "schema error S { static async async\nid: Missing }"},
	{"schema-static-method", "schema S = { static id() }"},
	{"schema-signature-reserved-binding", "schema S = { readonly; (static) }"},
	{"schema-signature-reserved-destructure", "schema S = { ({p: static}: Missing): Missing }"},
	{"schema-signature-reserved-rest", "schema S = { (...static: Missing[]): Missing }"},
	{"schema-signature-class-reserved", "class C { method() { schema S = { (static: Missing): Missing } } }"},
	{"schema-signature-duplicate-readonly-parameter", "schema S = { (readonly readonly value: Missing): Missing }"},
	{"effect-type-second-bang-line-break", "{ type T = (\nnumber ! string\n! 1 )\nboolean }"},
	{"effect-type-second-bang-nested", "type T = [number, (number!string\n!boolean)];"},
	{"effect-type-callback-second-bang-line-break", grammarCallbackSecondBangWitness},
	{"schema-effect-method", "schema S = { effect id() }"},
	{"schema-effect-method-line-break", "schema S =\n{ async\neffect effect (\n) }"},
	{"fiber-primary-reference", "effect function f() { return new join.target; }"},
	{"fiber-primary-reference-extends", "effect function f() { return class extends fork.C {}; }"},
	{"fiber-primary-reference-spaced", "effect function f ( ) { return new join . target ; }"},
	{"schema-signature-async-parameter", "schema S = { ( async { p : static } : Missing ) : Missing }"},
	{"schema-signature-modifier-pattern", "schema S = { (readonly [p]: Missing): Missing }"},
	{"schema-field-initializer-modifier", "schema S = { readonly 1 ? =\nMissing }"},
	{"native-await-identifier", "function f() { return await.target; }"},
	{"native-await-shorthand", "async function outer() { const f = () => ({ await }); }"},
	{"effect-await-identifier", "effect function f() { return new await; }"},
	{"native-await-binding-label", "function f(await: number) { await: while (false) { break await; } return await; }"},
	{"effect-for-await-placement", "effect {\nfor await ( const of xs ) { x ; } }"},
	{"effect-function-for-await-placement", "export effect function g ( ) { for await ( let of xs ) { } }"},
	{"rest-binding-pattern", "function f(...[p]: number[]) { return p; }"},
	{"schema-signature-rest-pattern", "schema S = { ( ... [ p ] : Missing ) : Missing }"},
	{"rest-initializer", "function f(...p = []) { return p; }"},
	{"rest-pattern-optional", "function f(...[p]?: number[]) { return p; }"},
	{"binding-pattern-optional", "function f ( [ p ] ? : number [ ] ) { return p ; }"},
	{"binding-rest-element", "const [...p] = [1];"},
	{"binding-nested-rest-pattern", "function f(...[...p]: number[]) { return p; }"},
	{"binding-elision", "const [a, , c] = [1, 2, 3];"},
	{"binding-rest-property", "const { a, ...rest } = { a: 1, b: 2 };"},
	{"binding-rest-trailing-comma", "const [...p,] = [1];"},
	{"binding-rest-initializer", "const [...p = []] = [1];"},
	{"binding-rest-not-last", "const { ...rest, a } = { a: 1 };"},
	{"fiber-pattern-reference", "effect function f(p) { return p is join }"},
	{"fiber-pattern-reference-fork-owner", "effect function f(s, p) { return fork.in(s) p is join }"},
	{"abstract-error", "abstract error Root {}"},
	{"error-no-end-heritage", "export error Gone extends Error Error ?? { since: number, by: string }"},
	{"pattern-rest-ellipsis-for", grammarPatternRestEllipsisWitness},
	{"pattern-rest-ellipsis-binding", grammarPatternRestEllipsisGaps[1]},
	{"try-in-hatch", grammarTryInHatchWitness},
	{"try-in-hatch-promise-shapes", grammarTryInHatchCaseWitness},
	{"data-empty-type-parameters", grammarDataEmptyTypeParametersWitness},
	{"data-empty-type-parameters-campaign", grammarDataEmptyTypeParametersCampaign},
	{"data-empty-type-parameters-export", "export data D< > { Value { value: number } }"},
	{"producer-cover-grammar", grammarProducerCoverWitness},
	{"producer-cover-grammar-campaign", grammarProducerCoverCampaign},
	{"try-match-statement", grammarTryMatchStatementWitness},
	{"try-match-statement-campaign", grammarTryMatchStatementCampaign},
	{"initializer-context", "effect function f() { class C { value = join ?? 7; } enum E { A = fork(1) } service S { static readonly defaultValue = join ?? 7; value: number } }"},
	{"try-in-hatch-effect-try", grammarTryInHatchWrapperWitness},
	{"try-in-hatch-own-signature-target", grammarTryInHatchWrapperCaseWitness},
	{"unhomed-pattern-grammar", grammarUnhomedPatternWitness},
	{"unhomed-pattern-grammar-rest-not-last", grammarUnhomedPatternGaps[1]},
	{"unhomed-pattern-grammar-parameter", grammarUnhomedPatternGaps[2]},
	{"fiber-type-name", grammarFiberTypeNameWitness},
	{"fiber-type-name-enum", grammarFiberTypeNameGaps[1]},
	{"fiber-type-name-parameter", grammarFiberTypeNameGaps[2]},
	{"schema-type-argument-list", grammarSchemaTypeArgumentsWitness},
	{"schema-type-argument-list-empty", grammarSchemaTypeArgumentsGaps[1]},
	{"schema-type-argument-list-campaign", grammarSchemaTypeArgumentsCampaign},
	{"try-match-statement-line-break", grammarTryMatchStatementLineBreak},
	{"native-decorator-class", "@dec class C { }"},
	{"native-decorator-member", "class C { @dec m() { } }"},
	{"production-decorator-effect-method", "class C { @dec effect m() { return 1; } }"},
	{"production-decorator-producer", "class C { @dec effect *g() { yield 1; } }"},
	{"declaration-decorators", "@dec error E { }"},
	{"declaration-decorators-export", "export @dec error E { }"},
	{"declaration-decorators-schema-error", "@dec schema error E { }"},
	{"declaration-decorators-service", "@dec service S { value: number }"},
	{"effect-type-callback-trailing-bang", grammarCallbackTrailingEffectWitness},
	{"type-query-reserved-head", grammarTypeQueryReservedHeads[0]},
	{"import-meta-callee-name", grammarImportMetaCalleeName},
	{"retired-await-operation", grammarRetiredAwaitOperation},
	{"unhomed-pattern-grammar-reserved-binding", grammarUnhomedPatternGaps[len(grammarUnhomedPatternGaps)-4]},
	{"unhomed-pattern-grammar-extractor", "for (var i=0; xs is F(let first, ..., 1); i++) {}"},
	{"module-redeclared-body", grammarModuleRedeclaredWitness},
	{"module-redeclared-body-priority", grammarModuleRedeclaredPriorityWitness},
	{"schema-jsdoc-alias-static-field", "schema S = ?? { static id : Missing } ;"},
	{"import-type-empty-type-arguments", grammarImportTypeArgumentForms[0]},
	{"unhomed-pattern-reserved-reference", grammarUnhomedPatternReservedReference},
	{"unhomed-pattern-subject-prefix", grammarUnhomedOperandWitness},
	{"class-heritage-type-argument-line-break", grammarHeritageLineBreakForms[3]},
	{"import-meta-specifier-non-null", grammarImportMetaSpecifierWrappers[0]},
	{"import-meta-specifier-assertion", grammarImportMetaSpecifierWrappers[1]},
	{"import-meta-specifier-type-arguments", grammarImportMetaSpecifierWrappers[2]},
	{"pattern-member-line-break-comment", "x is C /*\n*/ []"},
	{"pattern-member-line-break-trailing", "x is C\n[key,]"},
	{"escaped-try-any", "effect function f(a: unknown, b: unknown) { return try.a\\u006ey [a, b] }"},
	{"escaped-fork-in", "effect function f(scope: unknown) { const c = fork.\\u{69}n(scope) 1; return join c }"},
	{"escaped-new-target", "function f() { return new.t\\u0061rget }"},
	{"escaped-import-meta", "const u = import.m\\u0065ta.url"},
	{"import-phase-source", "function s(specifier: string) { return import.source(specifier) }"},
	{"import-phase-defer", "function d(specifier: string) { return import.defer(specifier) }"},
	{"import-phase-source-options", "function s(specifier: string) { return import.source(specifier, { with: { type: \"json\" } }) }"},
	{"import-phase-source-arity", "function s(specifier: string) { return import.source() }"},
	{"ambient-object-pattern", "declare const { customMatcher: key }: typeof Symbol;"},
	{"ambient-array-pattern", "declare let [first, second]: number[];"},
	{"ambient-export-pattern", "export declare const { a }: { a: number };"},
	{"arrow-parenthesized-effect-return", "const b = effect (): (number!!) | (number!TypeError) => 1"},
	{"arrow-single-parenthesized-effect-return", "const c = effect (): (number!TypeError) => 1"},
	{"mutable-type-literal", "type T = { mutable x: number }"},
	{"mutable-interface", "interface Point { mutable x: number; readonly y: number }"},
	{"mutable-schema-field", "schema S { mutable plain?: string }"},
	{"effect-try-statement", "effect function f() { try { return 1 } catch (e) { return 2 } }"},
	{"effect-await-using", "effect function f(r: AsyncDisposable) { await using h = r; return 1 }"},
	{"legacy-infer-slot", "import { Effect } from \"effect\"\nexport const a = (): number!(infer E) => Effect.succeed(1)"},
	{"type-close-greater-equals", "const x: Promise<number>= Promise.resolve(1)"},
	{"type-close-greater-arrow", "const f = (flag: boolean): number[] | Set<string>=> flag ? [5] : new Set([\"7\"])"},
	{"type-close-nested-greater-equals", "const m: Map<string, Set<number>>= new Map()"},
	{"effect-type-bang-equals", "const x: number!!= 1"},
	{"nested-template-literal", "const t = (s: TemplateStringsArray, ...v: unknown[]) => s.raw[0]; const o = t`outer: ${t`inner`}`"},
	{"numeric-exponent-sign-pattern", "function f(n: number) { return match (n) { when -1e-400: 1; when 2E+3: 2; default: 0; } }"},
	{"await-using-statement", "export async function native(resource: AsyncDisposable) { await using held = resource; return 3 }"},
	{"for-using-head", "function f(d: Disposable) { for (using r = d; false; ) { } }"},
	{"for-await-using-head", "async function f(d: AsyncDisposable) { for (await using r = d; false; ) { } }"},
	{"tagged-template-call-chain", "const tags = (x: number) => ({ tag: (s: TemplateStringsArray, ...v: unknown[]) => s.raw[0] }); const v = tags(1).tag`a${2}`"},
	{"instantiation-call-newline-export", "function mk<T>() { return (v: T) => v }\nconst g = mk()<number>\nexport const h = g"},
	{"await-using-line-break", "export async function f(resource: AsyncDisposable) { await\nusing held = resource; return 3 }"},
	{"instantiation-call-semicolon", "function mk<T>() { return (v: T) => v }; const g = mk()<number>;"},
	{"ambient-error-declaration", "export declare error Exported { code: string }"},
	{"ambient-data-declaration", "export declare data NoBody { A }"},
	{"ambient-schema-declaration", "export declare schema Missing { a: string }"},
	{"pattern-schema-object", "schema Address { street: string }; export function f(s: unknown) { return match (s) { when Address { let street }: street; default: 0; } }"},
	{"pattern-variant-object", "data Option { Some { value: number }; None }; export function pick(x: Option) { return match (x) { when Option.Some { let value }: value; default: 0; } }"},
	{"nfd-identifier", "const cafe\u0301 = 1; export const n = cafe\u0301"},
	{"pattern-super-element", "const key = \"k\"; class B { v() { return 1 } } export class C extends B { viaKey(s: unknown) { return match (s) { when super[key]: \"hit\"; default: \"miss\"; } } }"},
	{"arrow-parenthesized-qualified-return", "const c = effect (): (Effect.Effect) => 1"},
	{"arrow-parenthesized-qualified-return-line-break", "const c = effect ()\n: (Effect.Effect) => 1"},
	{"arrow-parenthesized-generic-return", "const f = (): (Promise<number>) => Promise.resolve(1)"},
	{"arrow-parenthesized-union-return", "const f = (): (number | string) => 1"},
	{"arrow-parenthesized-array-return", "const f = (): (number[]) => [1]"},
	{"arrow-parenthesized-literal-return", "const f = (): (\"a\") => \"a\""},
	{"arrow-parenthesized-tail-return", "const f = (): (x: number) => (number | string) => (x) => x"},
	{"arrow-parenthesized-optional-member-return", "const f = (): ({ a?: number }) => ({})"},
	{"arrow-parenthesized-semicolon-member-return", "const f = (): ({ a: number; }) => ({ a: 1 })"},
	{"arrow-parenthesized-optional-element-return", "const f = (): ([number?]) => []"},
	{"arrow-parenthesized-readonly-array-return", "const f = (): (readonly number[]) => [1]"},
	{"arrow-parenthesized-readonly-line-break-return", "const f = (): (readonly\nnumber[]) => [1]"},
	{"arrow-parenthesized-nested-return", "const f = (): ((number)) => 1"},
	{"arrow-parenthesized-keyof-return", "type K = { a: 1 }; const f = (): (keyof K) => \"a\""},
	{"arrow-parenthesized-reserved-shorthand-return", "const f = (): ({ class }) => ({ class: 1 })"},
	{"async-arrow-parenthesized-return", "const f = async (): (Promise<number>) => 1"},
	{"import-type-dotted-arguments", grammarImportTypeDottedArgumentForms[0]},
	{"import-type-nested-dotted-reference", grammarImportNestedDottedWitness},
	{"unicode-other-id-start", "const \u2118x = 1; export const v = \u2118x"},
	{"unicode-other-id-continue", "const a\u00b7b = 1; export const v = a\u00b7b"},
	{"effect-type-bang-double-equals", "declare const a: number\nconst loose = a as number!!== a"},
	{"effect-type-bang-triple-equals", "declare const a: number\nconst strict = a as number!!=== a"},
	{"effect-type-bang-arrow", "const arrow = effect (x: number): number!!=> x + 1"},
	{"effect-type-bang-mixed-equality", "declare const a: number\nconst d: number!!= a\nconst spaced = a as number!! != null\nconst different = a as number!! !== a"},
	{"mutable-typed-effect-arrow", "const f = effect (p: { mutable n: number }): number!! => { return try Effect.succeed(p.n) }"},
	{"task-declaration", "task T { static readonly key = \"k\"; effect call(repo: string): number!string { return 1 } }"},
	{"task-bodiless-call", "task T { effect call(order: string, cents: number): number!string; }"},
	{"workflow-declaration", "workflow W { static readonly maxRounds = 2; effect call(repo: string) { return 1 } }"},
	{"workflow-export", "export workflow W { effect call(repo: string) { return 1 } }"},
	{"task-start-line-break", "task\nT { effect call(a: string): number!string { return 1 } }"},
	{"task-rejected-member", "task T { helper() { return 1 } effect call(id: string): number!never { return 1 } }"},
	{"workflow-rejected-option", "workflow W { static mutable = 1; effect call(n: number) { return n } }"},
	{"import-type-nested-argument-trailing", grammarImportNestedArgumentForms[0]},
	{"import-type-nested-argument-empty", grammarImportNestedArgumentForms[1]},
	{"import-type-nested-argument-combined", grammarImportNestedArgumentForms[2]},
	{"effect-arrow-type-predicate", grammarEffectPredicateReturnForms[2]},
	{"effect-function-assertion-predicate", grammarEffectPredicateReturnForms[7]},
	{"import-phase-declaration-defer", grammarImportPhaseDeclarationForms[0]},
	{"import-phase-declaration-source", grammarImportPhaseDeclarationForms[7]},
	{"abstract-member-signature", grammarDirectedForms[2]},
	{"definite-assignment-binding", grammarDirectedForms[4]},
	{"export-as-namespace", grammarDirectedForms[6]},
	{"async-arrow-type-parameters", grammarDirectedForms[7]},
	{"debugger-statement", grammarDirectedForms[10]},
	{"export-default-abstract-class", grammarDirectedForms[12]},
	{"export-star-as-string", grammarDirectedForms[14]},
	{"import-type-attributes", grammarDirectedTypeForms[0]},
	{"override-parameter-property", grammarDirectedTypeForms[5]},
	{"import-type-jsdoc-nonnull-prefix", grammarImportJsdocForms[5]},
	{"import-type-jsdoc-nullable", grammarImportJsdocForms[0]},
	{"catch-parameter-initializer", "try {} catch (e = 1) {}"},
	{"import-type-default-named", "import type T, { U } from \"./m\";"},
	{"import-attribute-value", "import x from \"./m\" with { type: 1 };"},
	{"catch-annotated-initializer", "try {} catch (e: unknown = 1) {}"},
	{"import-type-asserts-predicate", grammarImportAssertsForms[0]},
	{"import-type-this-predicate", grammarImportAssertsForms[4]},
	{"schema-jsdoc-dotted-generic", "schema S { a: Array.<string> }"},
	{"schema-predicate-field-type", "schema S { a: asserts x }"},
	{"experimental-gated-body", "workflow W { async static readonly maxRounds = 2; effect call(repo: string) { return 1 } }"},
	{"service-separators-mixed", "service S { n : number ; , m : string }"},
	{"service-separators-leading-comma", "service S { , n : number }"},
}

// These exact unkeyed seeds predate names. Inputs mutated from them do not
// inherit any pending family.
var grammarAdmissionArchivedSeeds = []string{"b810000100000000010", "c20a20-", "}1709X78!0\xc01%"}

func FuzzGrammarAdmission(f *testing.F) {
	// Spec rule: docs/design/src/001-functions.md#cf6d8b7ccc47907d
	// Chapter 001: inline module seeds violate the current grammar (FuzzGrammarAdmission).

	startShortBudget(f)
	grammarRequireRegExpNode(f)
	w := NewWorkspace(f)
	// Archived unkeyed inputs retain the frozen prefix's original programs.
	for _, raw := range grammarAdmissionArchivedSeeds {
		f.Add([]byte(raw))
	}
	for _, s := range grammarAdmissionSeeds {
		f.Add([]byte("key:" + s.key + "\n" + s.source))
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		if len(data) == 0 || len(data) > 1024 {
			t.Skip("bounded grammar subset")
		}
		key, source := grammarAdmissionInput(data)
		archived := slices.Contains(grammarAdmissionArchivedSeeds, string(data))
		checkGrammarAdmissionInput(t, w, key, source, archived)
	})
}

// grammarIsOperandPrecedence reports an is pattern followed, at the same
// bracket depth, by an operator that binds tighter than relational
// operators. The pinned TC39 grammar is RelationalExpression
// [no LineTerminator here] `is` MatchPattern, so an is expression is a
// RelationalExpression and can't be the left operand of +, * or <<; no
// MatchPattern contains them either. The compiler reads `x is 1 + 1` as
// `(x is 1) + 1`. A pattern's leading relational operator and unary sign
// are not counted. A later relational or logical operator starts a derivable
// continuation and ends this scan.
func grammarIsOperandPrecedence(ts []grammarToken) bool {
	tighter := map[string]bool{"+": true, "-": true, "*": true, "/": true, "%": true, "**": true, "<<": true, ">>": true, ">>>": true}
	for i, tok := range ts {
		if tok.kind != 'w' || tok.text != "is" || i == 0 || i+1 >= len(ts) || tok.nl || ts[i+1].nl {
			continue
		}
		at := i + 1
		// A const, let or var pattern binds the next word, whatever its spelling.
		for at < len(ts) && (ts[at].text == "not" || ts[at].text == "const" || ts[at].text == "let" || ts[at].text == "var") {
			at++
		}
		if at >= len(ts) {
			continue
		}
		switch ts[at].text {
		case "<", "<=", ">", ">=", "==", "===", "!=", "!==", "in", "instanceof":
			at++
		}
		// These belong to the pattern; later operators still follow the
		// complete is expression and must obey its relational precedence.
		if at < len(ts) && (ts[at].text == "+" || ts[at].text == "-") {
			at++
		}
		depth := 0
		asserted := false
	scan:
		for k, next := range ts[at:] {
			// A pattern combinator takes its own leading operator or sign, and
			// a type after `as` its own `&` or `|`.
			if k > 0 {
				// The pattern's first token is an operand, whatever its spelling.
				prior := grammarToken{}
				if k > 2 {
					prior = ts[at+k-2]
				}
				switch {
				case k > 1 && grammarPatternCombinator(ts[at+k-1], prior) && slices.Contains([]string{"<", "<=", ">", ">=", "==", "===", "!=", "!==", "in", "instanceof", "+", "-"}, next.text):
					continue
				case asserted && (next.text == "&" || next.text == "|"):
					continue
				}
			}
			asserted = asserted || depth == 0 && (next.text == "as" || next.text == "satisfies")
			// The lab lexes << and >> as two tokens; two in a row are a shift.
			if depth == 0 && (next.text == "<" || next.text == ">") && at+k+1 < len(ts) && ts[at+k+1].text == next.text {
				return true
			}
			switch next.text {
			case "(", "[", "{":
				depth++
			case ")", "]", "}":
				if depth--; depth < 0 {
					break scan
				}
			case "<", "<=", ">", ">=", "==", "===", "!=", "!==", "in", "instanceof",
				";", ",", "?", ":", "=", "&", "^", "|", "&&", "||", "??", "|>", "=>":
				if depth == 0 {
					break scan
				}
			default:
				if depth == 0 && tighter[next.text] {
					return true
				}
			}
		}
	}
	return false
}

// grammarPatternCombinator reports whether word combines two patterns. After an
// operator or another combinator, `and`, `or` and `not` are the pattern's name.
func grammarPatternCombinator(word, before grammarToken) bool {
	if word.text != "and" && word.text != "or" && word.text != "not" {
		return false
	}
	switch before.text {
	case "and", "or", "not", "is", "<", "<=", ">", ">=", "==", "===", "!=", "!==", "in", "instanceof", "+", "-":
		return false
	}
	return true
}

// grammarSchemaFieldInitializer reports a field type followed by `=` in a
// schema body. Field has no initializer, and an unresolved type's EK2109 covers
// the native TS1247 rejection. In an object-type alias an untyped member's
// `=` (`{ id? = Missing }`) is the same TS1247.
func grammarSchemaFieldInitializer(ts []grammarToken) bool {
	return grammarSchemaBodies(ts, func(open int, alias bool) bool {
		depth, typed := 0, false
		for k, next := range ts[open:] {
			k += open
			switch next.text {
			case "{", "(", "[":
				depth++
			case "}", ")", "]":
				depth--
			}
			if depth == 0 {
				break
			}
			if depth != 1 {
				continue
			}
			switch {
			case next.text == ":":
				typed = true
			case next.text == ";" || next.text == ",":
				typed = false
			case typed && next.text == "=":
				return true
			case alias && next.text == "=":
				// Match a complete direct property name, rather than only a
				// word before '='. Numeric, string and computed names have the
				// same native initializer rejection.
				for start := open + 1; start < k; start++ {
					if start != open+1 && !ts[start].nl && ts[start-1].text != ";" && ts[start-1].text != "," {
						continue
					}
					at := grammarSchemaPropertyEnd(ts, start)
					if at < len(ts) && ts[at].text == "?" {
						at++
					}
					if at == k {
						return true
					}
					// After a modifier prefix only an optional name reaches the
					// initializer: `readonly 1 = T` is already a syntax error.
					if name, _ := grammarSchemaModifierPrefix(ts, start, ""); name != start {
						if at := grammarSchemaPropertyEnd(ts, name); at+1 == k && ts[at].text == "?" {
							return true
						}
					}
				}
			}
		}
		return false
	})
}

// An angle-bracket assertion and a type argument list hold a Type, so
// `<A!E!>x` and `f<A!E!>` end their EffectType in a dangling bang as
// `type T = A!E!;` does. A relational `<` here is a syntax error anyway.
func grammarAssertionEffectTrailingBang(ts []grammarToken) bool {
	for i, tok := range ts {
		if tok.text != "<" {
			continue
		}
		depth, angle, last := 0, 1, -1
		for k := i + 1; k < len(ts) && depth >= 0 && angle > 0 && ts[k].text != ";"; k++ {
			switch ts[k].text {
			case "(", "[", "{":
				depth++
			case ")", "]", "}":
				depth--
			case "<":
				if depth == 0 {
					angle++
				}
			case ">":
				if depth == 0 {
					angle--
				}
			case "!":
				if depth == 0 && angle == 1 {
					if last >= 0 && last != k-1 && k+1 < len(ts) && ts[k+1].text == ">" {
						return true
					}
					last = k
				}
			}
		}
	}
	return false
}

// grammarThrowAssertionLookahead reports `throw e as T` before a token in
// ThrowExpressionInvalidPunctuator. The compiler's lookahead stops at the
// assertion, so only a type or nested bracket lies between them.
func grammarThrowAssertionLookahead(ts []grammarToken) bool {
	invalid := []string{"?", "??", "||", "&&", "==", "===", "!=", "!==", "<", ">", "<=", ">=", "+", "-", "*", "/", "%", "**", ","}
	for i, tok := range ts {
		if tok.text != "throw" {
			continue
		}
		depth := 0
		asserted := false
		for _, next := range ts[i+1:] {
			if next.text == ";" {
				break
			}
			switch next.text {
			case "(", "[", "{":
				depth++
			case ")", "]", "}":
				depth--
			}
			if depth < 0 {
				break
			}
			// A line break does not end the scan: only a token that can start a
			// statement ends a throw expression there.
			if depth == 0 && asserted && slices.Contains(invalid, next.text) && !(next.nl && slices.Contains([]string{"+", "-", "/", "<"}, next.text)) {
				return true
			}
			asserted = asserted || depth == 0 && (next.text == "as" || next.text == "satisfies")
		}
	}
	return false
}

func grammarAdmissionInput(data []byte) (string, string) {
	if strings.HasPrefix(string(data), "key:") {
		if head, source, ok := strings.Cut(string(data), "\n"); ok {
			key := strings.TrimPrefix(head, "key:")
			for _, seed := range grammarAdmissionSeeds {
				if seed.key == key {
					if seed.source == source {
						return "admission:" + key, source
					}
					return grammarAdmissionMutate(seed.source, []byte(source))
				}
			}
		}
	}
	s := grammarAdmissionSeed(grammarAdmissionRawPrefix[int(data[0])%grammarAdmissionRawSeeds])
	return grammarAdmissionMutate(s.source, data)
}

func grammarAdmissionMutate(seed string, data []byte) (string, string) {
	toks := grammarLexSource(seed)
	// Insert/delete/replace/duplicate a token, or move a line boundary.
	// Punctuation and contextual words deliberately cross form boundaries.
	words := []string{"catch", "throw", "effect", "async", "join", "fork", "try", "|>", "%", "{", "}", "(", ")", ";", "=>", "??", "1"}
	// A high operation byte draws from the production vocabulary instead, so
	// the replay of every existing corpus file stays unchanged.
	productionWords := []string{"[", "]", "=", ":", ",", "<", ">", "!", ".", "*", "...", "?", "match", "when", "default", "is", "not", "and", "or", "if", "do", "for", "concurrent", "of", "provide", "service", "error", "schema", "data", "let", "const", "as", "type", "class", "get", "static", "readonly", "uninterruptible", "restore", "x"}
	for i := 1; i+2 < len(data) && i < 25; i += 3 {
		if len(toks) == 0 {
			break
		}
		at := int(data[i+1]) % len(toks)
		choice := grammarLexSource(words[int(data[i+2])%len(words)])[0]
		if data[i]&0x80 != 0 {
			choice = grammarLexSource(productionWords[int(data[i+2])%len(productionWords)])[0]
		}
		switch data[i] % 5 {
		case 0:
			toks = append(toks[:at], append([]grammarToken{choice}, toks[at:]...)...)
		case 1:
			toks = append(toks[:at], toks[at+1:]...)
		case 2:
			toks[at] = choice
		case 3:
			toks[at].nl = !toks[at].nl
		case 4:
			copyToken := toks[at]
			toks = append(toks[:at], append([]grammarToken{copyToken}, toks[at:]...)...)
		}
	}
	// A generated mismatch is not hidden by its seed's known gap: source
	// mutations get their own key, and corpus replay adds its precise key.
	source := grammarSpell(toks)
	return grammarAdmissionMutationKey(source), source
}

func grammarAdmissionMismatch(source string) (bool, string) {
	file := parseAs(parseKind{"/fuzz/main.vibe", core.ScriptKindTS}, source)
	// Only an error rejects. VIP-41's deferred comma case is a parse warning:
	// the compiler accepts that program, so the oracle must still check it.
	for _, d := range file.Diagnostics() {
		if d.Category() == diagnostics.CategoryError {
			return false, "compiler syntax error"
		}
	}
	lab, err := admissionLab()
	if err != nil {
		return true, err.Error()
	}
	toks := grammarLexSource(source)
	r := lab.read(lab.g, toks, grammarParseMode{prose: true, names: true})
	if r.count == 0 {
		if tokens, ok := grammarValidatedRegExpTokens(source); ok {
			r = lab.read(lab.g, tokens, grammarParseMode{prose: true, names: true})
		}
	}
	if r.count == 0 {
		if rel, err := admissionRelationalLab(); err == nil {
			r = rel.read(rel.g, toks, grammarParseMode{prose: true, names: true})
		}
	}
	if r.count == 0 {
		if rescanned, ok := grammarRescannedTokens(toks); ok {
			r = lab.read(lab.g, rescanned, grammarParseMode{prose: true, names: true})
		}
	}
	if r.count == 0 {
		return true, "compiler reports no syntax rejection, but Appendix A has no derivation (check compiler admission or lab coverage)"
	}
	return false, ""
}

// grammarRescannedTokens splits the punctuators TypeScript rescans after a
// type: the `>` that closes a type argument or parameter list is scanned
// apart from a following `=`, `=>` or `>=` (`Promise<number>= p`,
// `Set<string>=> x`), and the punctuator that follows an effect type's
// completing bang. Chapter 001 (VIP-3): directly after `A!`, the `!` that
// completes `A!!` is one token and scanning resumes at the next character,
// so `A!!= v` is `A!! = v`, `A!!== v` is `A!! == v`, `A!!=== v` is
// `A!! === v` and `(): A!!=> e` is `(): A!! => e`. The lexer joins them by
// longest match (`!`, `!=` or `!==`), so a program the first read refused is
// read again with every `>=` split, and every `!=` or `!==` directly after a
// lone `!` split with its remainder rejoined to a following `>` or `=`.
// After a completed `!!`, `!=` and `!==` stay equality operators. A split
// never adds a derivation the joined tokens already had.
func grammarRescannedTokens(toks []grammarToken) ([]grammarToken, bool) {
	var out []grammarToken
	split := false
	for i := 0; i < len(toks); i++ {
		t := toks[i]
		switch {
		case t.kind == 'p' && t.text == ">=":
			split = true
			out = append(out, grammarToken{text: ">", kind: 'p', nl: t.nl})
			if i+1 < len(toks) && toks[i+1].text == ">" && !toks[i+1].nl {
				out = append(out, grammarToken{text: "=>", kind: 'p'})
				i++
			} else {
				out = append(out, grammarToken{text: "=", kind: 'p'})
			}
		case t.kind == 'p' && (t.text == "!=" || t.text == "!==") && grammarCompletingBang(toks, i):
			split = true
			out = append(out, grammarToken{text: "!", kind: 'p'})
			rest := t.text[1:]
			if i+1 < len(toks) && toks[i+1].kind == 'p' && !toks[i+1].nl {
				switch {
				case rest == "=" && toks[i+1].text == ">":
					rest, i = "=>", i+1
				case rest == "==" && toks[i+1].text == "=":
					rest, i = "===", i+1
				}
			}
			out = append(out, grammarToken{text: rest, kind: 'p'})
		default:
			out = append(out, t)
		}
	}
	return out, split
}

// grammarCompletingBang reports that the `!=` or `!==` at i starts with the
// bang completing an effect type: it follows a lone `!` on the same line,
// and that `!` does not itself complete a `!!`.
func grammarCompletingBang(toks []grammarToken, i int) bool {
	if i == 0 || toks[i].nl || toks[i-1].text != "!" {
		return false
	}
	return !(i > 1 && toks[i-2].text == "!" && !toks[i-1].nl)
}

func checkGrammarAdmission(t *testing.T, w *Workspace, key, source string) {
	t.Helper()
	checkGrammarAdmissionInput(t, w, key, source, strings.HasPrefix(t.Name(), "Test"))
}

// grammarAdmissionOracleKey allows shape classification only for authored
// witnesses. A generated mutation can contain a known form and an independent
// grammar gap, so it retains its own key.
func grammarAdmissionOracleKey(key, source string, authored bool) string {
	if authored {
		if form := grammarAdmissionForm(source); form != "" {
			return form
		}
	}
	return key
}

func checkGrammarAdmissionInput(t *testing.T, w *Workspace, key, source string, authored bool) {
	t.Helper()
	g := &Gaps{Target: "FuzzGrammarAdmission", Input: source}
	corpus := corpusFile(t, g.Target)
	mismatch, detail := grammarAdmissionMismatch(source)
	if mismatch {
		// Only an absent derivation needs a full check. Type/name errors do not
		// excuse it, but compiler syntax rejection does. EK0101 is the explicit
		// EffectShorthand recovery rule: Appendix A says it "parses, then the
		// top-level-shorthand rule rejects it", even though its diagnostic is
		// produced by the checker.
		result, err := w.Compile(context.Background(), Single(source))
		if err != nil {
			t.Fatal(err)
		}
		defer result.Remove()
		if result.Program != nil && HasError(result.Program.GetSyntacticDiagnostics(context.Background(), nil)) {
			mismatch = false
		}
		var observed []string
		for _, d := range result.Diagnostics {
			observed = append(observed, fmt.Sprintf("%s%d[category=%v]", d.Source(), d.Code(), d.Category()))
			if grammarAdmissionSyntaxDiagnostic(d) {
				mismatch = false
			}
		}
		if len(observed) == 0 {
			observed = []string{"none"}
		}
		detail += "\ncompiler diagnostics: " + strings.Join(observed, ", ")
	}
	if mismatch {
		key = grammarAdmissionOracleKey(key, source, authored || corpus != "" || strings.HasPrefix(key, "admission:"))
		g.Add(key, "%s\nprogram:\n%s", detail, source)
	}
	if !mismatch {
		ExpectPending(t, g.Target, key)
	}
	if corpus != "" {
		corpus = "corpus:" + corpus
	}
	g.FinishInput(t, corpus)
}

// This is a grammar-lab regression, independent of compiler behavior. Without
// the pinned topic primary or longest-match |> token these valid pipes have
// no derivation. Keep TS-only recognition separate.
func TestGrammarAdmissionPipes(t *testing.T) {
	lab, err := admissionLab()
	if err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{
		"const n = 1 |> % + 1;",
		"const n = 1 |> % + 1 |> % * 2;",
		"const n = 1 |> (% |> % + 1);",
		"const n = 5 |> % % 2;",
	} {
		t.Run(source, func(t *testing.T) {
			toks := grammarLexSource(source)
			if r := lab.read(lab.g, toks, grammarParseMode{prose: true, names: true}); r.count == 0 {
				t.Fatal("Appendix A's pinned Hack pipe has no derivation")
			}
			if r := lab.read(lab.ts, toks, grammarParseMode{}); r.count != 0 {
				t.Fatal("Hack pipe leaked into inherited TypeScript")
			}
		})
	}
}

// grammarAdmissionDeclarationForm keys the known gaps a declaration or a type
// shows in its own tokens.
func grammarAdmissionDeclarationForm(ts []grammarToken) string {
	// lastBang is the last top-level bang of the type being read at each
	// bracket depth, so an alias inside a block and a return annotation
	// inside a class each read their own bangs.
	depth := 0
	lastBang := map[int]int{}
	var open []string
	bangAt := func() int {
		if at, ok := lastBang[depth]; ok {
			return at
		}
		return -1
	}
	for i, tok := range ts {
		if tok.kind == 's' || tok.kind == 't' {
			continue
		}
		switch tok.text {
		case "(", "[", "{":
			depth++
			open = append(open, tok.text)
			delete(lastBang, depth)
		case ")", "]", "}":
			delete(lastBang, depth)
			depth--
			if len(open) > 0 {
				open = open[:len(open)-1]
			}
		case "=":
			delete(lastBang, depth)
		case ";", ",", "=>":
			delete(lastBang, depth)
		case "!":
			// EffectType has [no LineTerminator here] around each bang: neither the
			// next bang nor the next slot may start a line. The next bang may be
			// fused with an equality operator (`!=`, `!==`): the compiler takes
			// it as the second bang but never rescans it across the line break.
			if i+1 < len(ts) && ts[i+1].nl && (ts[i+1].text == "!" || ts[i+1].text == "!=" || ts[i+1].text == "!==" || (ts[i+1].kind != 'p' || ts[i+1].text == "(") && grammarInTypeAlias(ts, i)) && i > 0 && (ts[i-1].kind != 'p' || slices.Contains([]string{")", "]", "}"}, ts[i-1].text)) {
				return "admission:effect-type-line-break"
			}
			// A!E! with no R: only the omitted-E form A!! ends in a bang. The
			// type ends at a separator, a closing bracket, a line break, or
			// where an arrow, an initializer or a body follows an annotation.
			// A parenthesized type's bangs belong to the parenthesized family.
			if at := bangAt(); at >= 0 && at != i-1 && (len(open) == 0 || open[len(open)-1] != "(") && (i+1 == len(ts) || ts[i+1].nl || slices.Contains([]string{";", ",", ")", "}", "]", "=>", "=", "{"}, ts[i+1].text)) {
				return "admission:effect-type-trailing-bang"
			}
			lastBang[depth] = i
		case "concurrent":
			if i > 0 && ts[i-1].text == "for" && i+1 < len(ts) && ts[i+1].nl {
				return "admission:for-concurrent-line-break"
			}
		case "data":
			// DataDeclaration has one Separator between variants and an optional last one.
			if i+2 < len(ts) && ts[i+1].kind == 'w' {
				open := i + 2
				if ts[open].text == "{" {
					inner := 0
					for j := open; j < len(ts); j++ {
						switch ts[j].text {
						case "{":
							inner++
						case "}":
							inner--
						case ";", ",":
							// Separator is ";", "," or a line break: two in a row, or one first, is none.
							if inner == 1 && (ts[j-1].text == ";" || ts[j-1].text == "," || ts[j-1].text == "{") {
								return "admission:data-separators"
							}
						}
						if inner == 0 {
							break
						}
					}
				}
			}
		case "service":
			// VIP-9 excludes class from ServiceStart; EK0909 names the preserving repair.
			if i+1 < len(ts) && !ts[i+1].nl && ts[i+1].text == "class" {
				return "admission:service-class"
			}
			// ServiceDeclaration is "{" (ServiceMember Separator)* "}", members
			// separated as interface members: no Separator stands alone.
			if i+2 < len(ts) && ts[i+1].kind == 'w' && ts[i+2].text == "{" {
				inner := 0
				for j := i + 2; j < len(ts); j++ {
					switch ts[j].text {
					case "{":
						inner++
					case "}":
						inner--
					case ";", ",":
						if inner == 1 && (ts[j-1].text == ";" || ts[j-1].text == "," || ts[j-1].text == "{") {
							return "admission:service-separators"
						}
					}
					if inner == 0 {
						break
					}
				}
			}
		case "provide":
			// A provide head on one line whose provider Appendix A does not derive:
			// `provide fork K = 1 { }`, `provide K => 1 { }`.
			for j := i + 1; j < len(ts) && ts[j].text != ";"; j++ {
				if ts[j].text == "{" && j > i+1 {
					return "admission:provider-expression"
				}
			}
		case "fork":
			// A bare block operand keeps its own key wherever it stands.
			if i+1 < len(ts) && !ts[i+1].nl && ts[i+1].text == "{" {
				return "admission:fork-block"
			}
		case "schema", "error":
			// A line break after an unfinished expression does not create a
			// declaration position: const b = newline schema still reads a name.
			if grammarDeclarationExpressionPrefix(ts, i) {
				break
			}
			if i > 0 && !tok.nl && ts[i-1].text != ";" && ts[i-1].text != "}" && ts[i-1].text != "{" && ts[i-1].text != "export" && ts[i-1].text != ")" {
				break
			}
			at := i + 1
			if tok.text == "schema" && at < len(ts) && !ts[at].nl && ts[at].text == "error" {
				at++
			}
			// `schema error` then a line break, or a reserved word, which is no
			// BindingIdentifier, names the schema `error`.
			if tok.text == "schema" && at == i+2 && (at >= len(ts) || ts[at].nl || ts[at].kind != 'w' || grammarReservedWords[ts[at].text]) {
				if at >= len(ts) || ts[at].text != "{" && ts[at].text != "=" {
					return "admission:schema-no-body"
				}
				break
			}
			if at >= len(ts) || ts[at].nl || ts[at].kind != 'w' {
				break
			}
			if tok.text == "schema" && at == i+1 {
				if at+1 < len(ts) && ts[at+1].text == "<" {
					return "admission:schema-type-parameters"
				}
				if at+1 == len(ts) || ts[at+1].text != "{" && ts[at+1].text != "=" {
					return "admission:schema-no-body"
				}
				break
			}
			if at+1 < len(ts) && !ts[at+1].nl && !slices.Contains([]string{"{", "<", "extends", ";", "}"}, ts[at+1].text) {
				return "admission:error-no-end"
			}
			// After a heritage clause the same rule applies: a bodyless
			// declaration ends, and the next token on its line starts another
			// statement without a separator.
			if at+1 < len(ts) && ts[at+1].text == "extends" {
				if end := grammarHeritageEnd(ts, at+2); end < len(ts) && !ts[end].nl && !slices.Contains([]string{"{", ";", "}", "implements"}, ts[end].text) {
					return "admission:error-no-end"
				}
			}
		}
	}
	return ""
}

// grammarHeritageEnd returns the index after the heritage expression that
// starts at k: a name, its member accesses, and balanced call, index and
// type-argument groups.
func grammarHeritageEnd(ts []grammarToken, k int) int {
	if k >= len(ts) || ts[k].kind != 'w' {
		return k
	}
	k++
	for k < len(ts) {
		switch ts[k].text {
		case ".":
			if k+1 < len(ts) && ts[k+1].kind == 'w' {
				k += 2
				continue
			}
			return k
		case "(", "[", "<":
			close := map[string]string{"(": ")", "[": "]", "<": ">"}[ts[k].text]
			depth := 0
			for k < len(ts) {
				if ts[k].text == close {
					depth--
					if depth == 0 {
						k++
						break
					}
				} else if ts[k].text == "(" || ts[k].text == "[" || ts[k].text == "<" {
					if ts[k].text == "<" && ts[k-1].text != ">" && ts[k-1].kind != 'w' {
						return k
					}
					depth++
				}
				k++
			}
			continue
		}
		return k
	}
	return k
}

// grammarDeclarationExpressionPrefix recognizes tokens that still require
// an operand across a line break. These positions cannot start a declaration.
// Return and postfix ! are deliberately absent: their line breaks can end the
// preceding statement.
func grammarDeclarationExpressionPrefix(ts []grammarToken, i int) bool {
	if i == 0 {
		return false
	}
	// A reserved word after member access is a property name, not an
	// operator that needs an operand on the next line.
	if i > 1 && ts[i-1].kind == 'w' && (ts[i-2].text == "." || ts[i-2].text == "?.") {
		return false
	}
	switch ts[i-1].text {
	case "=", "+=", "-=", "*=", "/=", "%=", "**=", "<<=", ">>=", ">>>=",
		"&=", "|=", "^=", "&&=", "||=", "??=", "=>",
		"(", "[", ",", ".", "?.", "?", ":",
		"+", "-", "*", "/", "%", "**", "&", "|", "^", "&&", "||", "??", "|>",
		"typeof", "void", "delete", "new", "in", "instanceof", "throw", "~",
		"<", "<=", ">=", "==", "!=", "===", "!==", "<<":
		return true
	case ">", ">>", ">>>":
		// A comparison or shift needs its right operand. The same tokens close
		// a type argument list (`let x: A<B>` newline `schema C`), so only a
		// statement with no earlier "<" reads them as operators.
		for k := i - 2; k >= 0; k-- {
			switch ts[k].text {
			case "<":
				return false
			case ";", "{", "}":
				return true
			}
		}
		return true
	case "as", "satisfies":
		// TypeScript reads `as` and `satisfies` as operators only on the
		// operand's line; their type then continues across the line break.
		if ts[i-1].nl || i < 2 {
			return false
		}
		before := ts[i-2]
		switch before.kind {
		case 's', 'n', 't':
			return true
		case 'w':
			return !grammarReservedWords[before.text] || before.text == "this" || before.text == "null" || before.text == "true" || before.text == "false" || before.text == "super"
		}
		return before.text == ")" || before.text == "]"
	case "!":
		// Prefix negation needs an operand; a postfix assertion ends one.
		if i == 1 {
			return true
		}
		before := i - 2
		for before > 0 && ts[before].text == "!" {
			before--
		}
		return ts[before].kind == 'p' && ts[before].text != "!" && ts[before].text != ")" && ts[before].text != "]" && ts[before].text != "}"
	}
	return false
}

// grammarInTypeAlias reports whether ts[i] is in the type of a `type Name =`
// or `schema Name =` alias, so a bang there is EffectType's and not a non-null assertion.
func grammarInTypeAlias(ts []grammarToken, i int) bool {
	for k := i - 1; k >= 2; k-- {
		if ts[k].text == ";" {
			return false
		}
		if ts[k].text == "=" && (ts[k-2].text == "type" || ts[k-2].text == "schema") {
			return true
		}
	}
	return false
}

func TestGrammarAdmissionFiberParameterKeys(t *testing.T) {
	for source, want := range map[string]bool{
		"effect function * g ( join ) { yield 1 ; }": true,
		"effect function f(a, fork) { }":             true,
		"effect function f(a) { return join(a); }":   false,
		"function f(join) { }":                       false,
	} {
		if got := grammarFiberParameter.MatchString(source); got != want {
			t.Errorf("%q matched %v; want %v", source, got, want)
		}
	}
}

func TestGrammarAdmissionDataSeparatorKeys(t *testing.T) {
	for source, want := range map[string]string{
		"data D { A { x : number } ; ; B }":       "admission:data-separators",
		"data D { ; A }":                          "admission:data-separators",
		"data D { A { x : number } , ; B }":       "admission:data-separators",
		"data D { A , , B }":                      "admission:data-separators",
		"data D { A , B }":                        "",
		"data D { A; B; }":                        "",
		"data D { A { x: number; y: string } }":   "",
		"service S { n : number ; ; m : string }": "admission:service-separators",
		"service S { ; n : number }":              "admission:service-separators",
		"service S { n : number , , m : string }": "admission:service-separators",
		"service S { n : number ; m : string ; }": "",
		"service S { m ( ) { a ; ; } }":           "",
		"schema error throw { id : string }":      "admission:schema-no-body",
		"schema error E { id : string }":          "",
	} {
		if got := grammarAdmissionDeclarationForm(grammarLexSource(source)); got != want {
			t.Errorf("%q keyed %q; want %q", source, got, want)
		}
	}
}

func TestGrammarAdmissionInterruptionKeys(t *testing.T) {
	for source, want := range map[string]bool{
		"function f() { uninterruptible { return 1; } }":             true,
		"function f() { restore { return 1; } }":                     true,
		"effect function f() { uninterruptible { return 1; } }":      false,
		"effect function f() { function g() { interruptible { } } }": true,
		"const uninterruptible = 1; if (uninterruptible) { }":        false,
	} {
		if got := grammarAdmissionForm(source) == "admission:interruption-outside-effect"; got != want {
			t.Errorf("%q keyed %v; want %v", source, got, want)
		}
	}
}

func TestGrammarAdmissionDeclarationKeys(t *testing.T) {
	for source, want := range map[string]string{
		"type T = (A | B)!E;":                                 "",
		"type T = A!(B | E);":                                 "",
		"type T = A | B; type U = C!E;":                       "",
		"schema C<T> { a: T }":                                "admission:schema-type-parameters",
		"schema C { a: number }":                              "",
		"schema C string":                                     "admission:schema-no-body",
		"schema C":                                            "admission:schema-no-body",
		"schema C = string;":                                  "",
		"schema error E effect { a: T }":                      "admission:error-no-end",
		"error E effect { a: T }":                             "admission:error-no-end",
		"error effect [a]":                                    "admission:error-no-end",
		"error E;":                                            "",
		"type T = A!B!;":                                      "admission:effect-type-trailing-bang",
		"type T = number ! 1 ! ;":                             "admission:effect-type-trailing-bang",
		"type T = A!(B | C)!;":                                "admission:effect-type-trailing-bang",
		"const f = effect (): number ! string ! => 1":         "admission:effect-type-trailing-bang",
		"effect function f(): number ! string ! { return 1 }": "admission:effect-type-trailing-bang",
		"class C { effect m(): string ! E ! { return 1 } }":   "admission:effect-type-trailing-bang",
		"const v: User ! E ! = x":                             "admission:effect-type-trailing-bang",
		"effect function f(): number ! ! { return 1 }":        "",
		"const f = effect (): number ! ! => 1":                "",
		"const b = !x; const c = !y;":                         "",
		"type T = A!B!C;":                                     "",
		"type T = A!!;":                                       "",
		"schema error":                                        "admission:schema-no-body",
		"schema error;":                                       "admission:schema-no-body",
		"type T = number !\n! ;":                              "admission:effect-type-line-break",
		"type T = 1 !\n! ;":                                   "admission:effect-type-line-break",
		"type T = (A) !\n! ;":                                 "admission:effect-type-line-break",
		"{ type T =\nnumber ! string !\nboolean }":            "admission:effect-type-line-break",
		"{ type T =\nnumber ! string ! }":                     "admission:effect-type-trailing-bang",
		"{ type T = A | (B!E) }":                              "",
		"type T = number !\nstring ;":                         "admission:effect-type-line-break",
		"const v = p !\nfoo ;":                                "",
		"const b = !\n!x;":                                    "",
		"module M { }":                                        "",
		"module;":                                             "",
		"error E\nx;":                                         "",
		"error instanceof E;":                                 "admission:error-no-end",
		"error E extends Error x;":                            "admission:error-no-end",
		"error E extends a.B<T>() x;":                         "admission:error-no-end",
		"error E extends Error\nx;":                           "",
		"error E extends Error {}":                            "",
		"schema error E { a: T }":                             "",
		"schema error E;":                                     "",
		"const schema = x; schema;":                           "",
		"for concurrent\n(const x of xs) x;":                  "admission:for-concurrent-line-break",
		"for\nconcurrent (const x of xs) x;":                  "",
		"const s = \"!\" + \"|\";":                            "",
	} {
		if got := grammarAdmissionDeclarationForm(grammarLexSource(source)); got != want {
			t.Errorf("%q keyed %q; want %q", source, got, want)
		}
	}
}

// Corpus keys name the syntax that is actually present, rather than the seed
// selected before mutation. Known gaps therefore cover their own neighbourhood
// while a new form still receives an independent mutation key.
// grammarOrBindingReservedName reports a pattern binding whose name is a
// strict-mode reserved word, after is or when, with an or or not combinator
// in the same pattern. A pattern binding is `let` BindingIdentifier, and
// BindingIdentifier excludes these words in module code (TS1214). Inside or
// and not the compiler reports only EK4702 and drops the name, so TS1214 is
// lost; with and, or alone, TS1214 stays.
func grammarOrBindingReservedName(ts []grammarToken) bool {
	reserved := map[string]bool{"let": true, "yield": true, "static": true, "implements": true, "interface": true,
		"package": true, "private": true, "protected": true, "public": true}
	pattern, combinator, binding, depth := false, false, false, 0
	for i, tok := range ts {
		switch {
		case tok.text == "is" || tok.text == "when":
			pattern, depth = true, 0
		case !pattern:
		case tok.text == "(" || tok.text == "[" || tok.text == "{":
			depth++
		case tok.text == ")" || tok.text == "]" || tok.text == "}":
			depth--
		case tok.text == "or" || tok.text == "not":
			combinator = true
		case tok.text == "let" && i+1 < len(ts) && reserved[ts[i+1].text]:
			binding = true
		case tok.text == ";" || tok.text == ":" && depth <= 0:
			// A when arm's colon or the statement's end closes the pattern.
			if combinator && binding {
				return true
			}
			pattern, combinator, binding = false, false, false
		}
	}
	return combinator && binding
}

func grammarAdmissionForm(source string) string {
	ts := grammarLexSource(source)
	// A duplicate module loses every body diagnostic, including nested forms.
	file, forms := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{
		FileName: "/fuzz/main.vibe", PathKey: "/fuzz/main.vibe",
	}, source)
	if grammarModuleRedeclared(file) {
		return "admission:module-redeclared-body"
	}
	if grammarDeclarationDecorators(source) {
		return "admission:declaration-decorators"
	}
	if grammarSecondBangLineBreak(ts) {
		return "admission:effect-type-line-break"
	}
	if grammarTryAssignmentTarget(ts) {
		return "admission:try-assignment-target"
	}
	if grammarCatchAnnotatedInitializer(ts) {
		return "admission:catch-annotated-initializer"
	}
	if grammarParenthesizedEffectTrailingBang(ts) || grammarAssertionEffectTrailingBang(ts) {
		return "admission:effect-type-trailing-bang"
	}
	if grammarThrowAssertionLookahead(ts) {
		return "admission:throw-assertion-lookahead"
	}
	if grammarSchemaFieldInitializer(ts) {
		return "admission:schema-field-initializer"
	}
	if grammarSchemaAsyncField(ts) {
		return "admission:schema-async-field"
	}
	if grammarSchemaStaticField(ts) {
		return "admission:schema-static-field"
	}
	if grammarSchemaDuplicateReadonlyField(ts) {
		return "admission:schema-duplicate-readonly"
	}
	if grammarSchemaReadonlyMethod(ts) {
		return "admission:schema-readonly-method"
	}
	if grammarSchemaAsyncMethod(ts) {
		return "admission:schema-async-method"
	}
	if grammarSchemaModifiedMethod(ts, "static") {
		return "admission:schema-static-method"
	}
	if grammarSchemaEffectMethod(ts) {
		return "admission:schema-effect-method"
	}
	if grammarSchemaSignatureParameterModifier(ts) {
		return "admission:schema-signature-parameter-modifier"
	}
	if grammarSchemaSignatureReservedBinding(ts) {
		return "admission:schema-signature-reserved-binding"
	}
	if grammarSchemaTypeArgumentList(ts) {
		return "admission:schema-type-argument-list"
	}
	if grammarInvalidImportMeta(ts) {
		return "admission:import-meta-property"
	}
	if grammarDynamicImportArity(ts) {
		return "admission:dynamic-import-arity"
	}
	if grammarSchemaPredicateFieldType(ts) {
		return "admission:schema-predicate-field-type"
	}
	if grammarSchemaJSDocDottedFieldType(ts) {
		return "admission:schema-jsdoc-dotted-field-type"
	}
	if grammarSchemaJSDocFieldType(ts) {
		return "admission:schema-jsdoc-field-type"
	}
	if grammarModuleRequireIdentifier(ts) {
		return "admission:module-require-identifier"
	}
	if grammarOrBindingReservedName(ts) {
		return "admission:or-binding-reserved-name"
	}
	// A regular expression has no operator tokens before a declaration line.
	declarationTokens := ts
	if tokens, ok := grammarValidatedRegExpTokens(source); ok {
		declarationTokens = tokens
	}
	// A declaration named fork is not a fork operand: `enum fork { }`.
	if grammarFiberTypeName(source) {
		return "admission:fiber-type-name"
	}
	if form := grammarAdmissionDeclarationForm(declarationTokens); form != "" {
		return form
	}
	if grammarDataEmptyTypeParameters(declarationTokens) {
		return "admission:data-empty-type-parameters"
	}
	if grammarProducerArgument(declarationTokens) {
		return "admission:producer-cover-grammar"
	}
	// VIP-15 keeps native writable defaults and adopts no mutable modifier,
	// yet the parser consumes a mutable member marker (registry key
	// admission:mutable-default, pending). Key the program by it before the
	// callable-kind guesses below: they look only at the tokens before => or
	// a function body, so a typed Effect arrow with a try body
	// (`effect (p: { mutable n: number }): number!! => { return try p.n }`)
	// would read as a plain arrow and take a key with no pending line.
	if grammarMutableMemberMarker(ts) {
		return "admission:mutable-default"
	}
	for i, tok := range ts {
		// EffectFunction = EffectModifier [no LineTerminator here] "function":
		// `effect` on the line before is its own statement after ASI.
		if tok.kind != 'w' || tok.text != "function" || i > 0 && ts[i-1].text == "effect" && !tok.nl {
			continue
		}
		body := i + 1
		for body < len(ts) && ts[body].text != "{" {
			body++
		}
		if grammarPlainExecutes(ts, body) {
			if i+1 < len(ts) && ts[i+1].text == "*" {
				return "admission:try-in-generator"
			}
			return "admission:function-kind"
		}
	}
	// A plain arrow (no effect before its head) is plain code too.
	for i, tok := range ts {
		if tok.text != "=>" || i == 0 {
			continue
		}
		head := i - 1
		if ts[head].text == ")" {
			for depth := 0; head >= 0; head-- {
				if ts[head].text == ")" {
					depth++
				} else if ts[head].text == "(" {
					if depth--; depth == 0 {
						break
					}
				}
			}
		}
		marked := false
		for k := head - 1; k >= 0 && k >= head-2; k-- {
			marked = marked || ts[k].text == "effect"
		}
		if !marked && grammarPlainExecutes(ts, i+1) {
			return "admission:function-kind"
		}
	}
	// VIP-17 (amended): an Effect callable's parameters reserve fork and
	// join, so a binding named fork or join there is EK1702. An effect(...)
	// call without => is not a parameter list.
	for i, tok := range ts {
		if tok.kind != 'w' || tok.text != "effect" {
			continue
		}
		// EffectArrow also has a bare BindingIdentifier head. It shares
		// the parameter reservation of a parenthesized head; a line break
		// after effect or before => instead keeps native identifier/ASI rules.
		if i+2 < len(ts) && !ts[i+1].nl && !ts[i+2].nl &&
			ts[i+1].kind == 'w' && (ts[i+1].text == "fork" || ts[i+1].text == "join") && ts[i+2].text == "=>" {
			return "admission:fiber-binding"
		}
		open, arrow := i+1, true
		if open < len(ts) && !ts[open].nl && ts[open].text == "function" {
			open, arrow = open+1, false
			if open < len(ts) && ts[open].text == "*" {
				open++
			}
			if open < len(ts) && ts[open].kind == 'w' {
				open++
			}
		}
		if open >= len(ts) || ts[open].nl || ts[open].text != "(" {
			continue
		}
		depth, binding := 0, false
		k := open
		for ; k < len(ts); k++ {
			switch ts[k].text {
			case "(", "[", "{":
				depth++
			case ")", "]", "}":
				depth--
			}
			if depth == 0 {
				break
			}
			if ts[k].kind == 'w' && (ts[k].text == "fork" || ts[k].text == "join") {
				switch ts[k-1].text {
				case "(", ",", "[", "{", "...":
					binding = true
				}
			}
		}
		if binding && (!arrow || k+1 < len(ts) && ts[k+1].text == "=>") {
			return "admission:fiber-binding"
		}
	}
	for i, tok := range ts {
		if tok.kind != 'w' {
			continue
		}
		next := func(n int) string {
			if i+n < len(ts) {
				return ts[i+n].text
			}
			return ""
		}
		switch tok.text {
		case "join":
			// VIP-17: join is exactly as await, and `for (await x of xs)` is TS2487.
			// The operand may follow a line break, as after await.
			head := i - 1
			for head >= 0 && slices.Contains([]string{"try", "fork", "await", "!", "-", "+", "~", "typeof", "void"}, ts[head].text) {
				head--
			}
			if head >= 1 && ts[head].text == "(" && ts[head-1].text == "for" && i+1 < len(ts) {
				// `for (join of of xs)` joins `of` in effect code; one `of` is a native head.
				if n := ts[i+1]; n.kind == 'n' || n.kind == 's' || n.kind == 'w' && n.text != "of" && n.text != "in" && n.text != "as" && n.text != "satisfies" && n.text != "instanceof" || n.text == "of" && i+2 < len(ts) && ts[i+2].text == "of" {
					return "admission:join-for-head"
				}
			}
		case "catch":
			if i+1 < len(ts) && (ts[i+1].kind == 'n' || ts[i+1].kind == 's') {
				return "admission:catch-value"
			}
		case "service":
			if i+2 < len(ts) && ts[i+1].kind == 'w' && !ts[i+1].nl && !ts[i+2].nl && next(2) == ":" {
				return "admission:service-shape"
			}
		case "layer":
			if i+2 < len(ts) && ts[i+1].kind == 'w' && next(2) == ":" {
				return "admission:layer-declaration"
			}
		}
	}
	// These records classify a known mismatch; they do not decide admission.
	// Appendix A remains the independent oracle above. A trailing block may
	// follow a bare name, a member or a call.
	if grammarOptionalEffectClassMember(file, source) {
		return "admission:effect-optional-class-member"
	}
	if grammarForOfAsyncModule(file, source) {
		return "admission:for-of-async-module"
	}
	if grammarPatternRestEllipsis(source, forms) {
		return "admission:pattern-rest-ellipsis"
	}
	if key := grammarUnhomedPatternGrammar(source, file); key != "" {
		return key
	}
	if grammarPatternMemberLineBreak(source, forms) {
		return "admission:pattern-member-line-break"
	}
	if grammarImportMetaSpecifier(file) {
		return "admission:import-meta-specifier"
	}
	if grammarImportRelationalRecovery(file) {
		return "admission:import-relational-recovery"
	}
	// EK2201: only a recorded interruption statement has interruption ownership.
	// A declaration name or literal with the same spelling is not a block.
	// EK1702: fork and join are reserved in effect code, in any binding.
	for _, at := range grammarFiberBinding.FindAllStringIndex(source, -1) {
		if grammarAdmissionEffectAt(file, at[0]) {
			return "admission:fiber-binding"
		}
	}
	if grammarFiberParameter.MatchString(source) {
		return "admission:fiber-binding"
	}
	if grammarFiberPrimaryReference(file) {
		return "admission:fiber-primary-reference"
	}
	for _, at := range grammarFiberPattern.FindAllStringSubmatchIndex(source, -1) {
		if grammarAdmissionEffectAt(file, at[2]) {
			return "admission:fiber-pattern-reference"
		}
	}
	if grammarAbstractError.MatchString(source) {
		return "admission:abstract-error"
	}
	for _, form := range forms {
		if form.Kind != parser.VibeSyntaxBlockStatement {
			continue
		}
		start, end := form.Word.Pos(), form.Word.End()
		if start < 0 || start >= end || end > len(source) {
			continue
		}
		switch source[start:end] {
		case "uninterruptible", "interruptible", "restore":
			if !grammarAdmissionEffectAt(file, start) {
				if grammarAdmissionPlainGeneratorAt(file, start) {
					return "admission:interruption-in-generator"
				}
				return "admission:interruption-outside-effect"
			}
		}
	}
	for _, form := range forms {
		switch form.Kind {
		case parser.VibeSyntaxModuleReference:
			if grammarModuleReferenceInRequire(file, form.Word.Pos()) {
				// Ordinary identifier arguments use the token classifier above.
				// A recovered member, call or extra argument is not this family.
				tail := grammarLexSource(source[form.Word.End():])
				if grammarReservedWords[form.Name] && len(tail) > 0 && tail[0].text == ")" {
					return "admission:module-require-identifier"
				}
				continue
			}
			if grammarReservedWords[form.Name] {
				return "admission:module-specifier-keyword"
			}
		case parser.VibeSyntaxPrefix:
			// The parser records expression-position throw only. Native
			// throw statements stay distinct, including in Effect code.
			start, end := form.Word.Pos(), form.Word.End()
			if start < 0 || start > end || end > len(source) {
				continue
			}
			word := source[start:end]
			// VIP-41 admits throw expressions, so a throw prefix keys nothing.
			if word != "fork" && word != "join" {
				continue
			}
			// A nested plain source callable resets Effect context. Compiler
			// generated in-place arrows (do/match) keep the source context.
			// This only groups a proven mismatch; it never admits a program.
			insideEffect := grammarAdmissionEffectAt(file, start)
			operand := grammarLexSource(source[end:])
			if insideEffect || len(operand) == 0 || operand[0].nl {
				continue
			}
			// A plain native generator is still an implicit producer to the
			// compiler: the interruption-in-generator cause, for fibers.
			outside := "admission:" + word + "-outside-effect"
			if grammarAdmissionPlainGeneratorAt(file, start) {
				outside = "admission:fiber-in-generator"
			}
			// An unhomed binding discards its subject too. Keep a lost
			// subject rejection in the placement-marker family.
			for _, marker := range grammarPatternMarkers(file) {
				if marker.code == 4703 && marker.pos <= start && end <= marker.end {
					outside = "admission:unhomed-pattern-subject"
					break
				}
			}
			// A same-line name/literal juxtaposition cannot be an inherited
			// TS call, member, binary expression, tagged template or ASI.
			next := operand[0]
			if next.kind == 'w' {
				switch next.text {
				case "as", "satisfies", "in", "instanceof", "of":
					continue
				}
				return outside
			}
			// A same-line object operand cannot be a native call or element
			// access. A newline still permits an identifier statement and block.
			if next.kind == 'n' || next.kind == 's' || next.text == "{" {
				return outside
			}
			// An element access needs an argument (TS1011), so `join [ ]` is no native access.
			if next.text == "[" && len(operand) > 1 && (operand[1].text == "]" || operand[1].text == ",") {
				return outside
			}
		case parser.VibeSyntaxForkBlock:
			return "admission:fork-block"
		}
	}
	if grammarIsOperandPrecedence(ts) {
		return "admission:is-operand-precedence"
	}
	if grammarAmbientCustomDeclaration(ts) {
		return "admission:ambient-custom-declaration"
	}
	if grammarPatternSuperElement(ts) {
		return "admission:pattern-super-element"
	}
	if grammarPatternNameObject(ts) {
		return "admission:pattern-name-object"
	}
	// Last: a task or workflow body the experimental gate hides from its member checks.
	if grammarExperimentalGatedBody(ts) {
		return "admission:experimental-gated-body"
	}
	return ""
}

// grammarAdmissionEffectAt follows source callable bodies for pending-key
// grouping. Explicit Effect blocks/functions start Effect context; a plain
// callable body resets it. Parser-generated arrows introduce no source scope.
func grammarAdmissionEffectAt(file *ast.SourceFile, at int) bool {
	effect := false
	var visit func(*ast.Node, bool) bool
	visit = func(n *ast.Node, current bool) bool {
		if n == nil || at < n.Pos() || at >= n.End() {
			return false
		}
		if ast.IsFunctionLike(n) && n.Body() != nil && n.Body().Pos() <= at && at < n.Body().End() {
			if n.Flags&ast.NodeFlagsVibeLangEffect != 0 {
				current = true
			} else if n.Kind != ast.KindArrowFunction || n.AsArrowFunction().EqualsGreaterThanToken.Flags&ast.NodeFlagsReparsed == 0 {
				current = false
			}
		}
		effect = current
		n.ForEachChild(func(child *ast.Node) bool { return visit(child, current) })
		return true
	}
	visit(file.AsNode(), false)
	return effect
}

func TestGrammarAdmissionMutationKeys(t *testing.T) {
	for _, key := range []string{"catch-value", "service-shape", "layer-declaration"} {
		for _, seed := range grammarAdmissionSeeds {
			if seed.key != key {
				continue
			}
			if got := grammarAdmissionForm(seed.source); got != "admission:"+key {
				t.Errorf("%s: key %s", key, got)
			}
		}
	}
	if got := grammarAdmissionForm("effect\nfunction f(p) { return try p; }"); got != "admission:function-kind" {
		t.Errorf("effect before a line break is not a modifier: %s", got)
	}
	if got := grammarAdmissionForm("effect function f(p) { return try p; }"); got != "" {
		t.Errorf("same-line effect modifier classified as %s", got)
	}
	for _, source := range []string{"effect function f(join) { return 1; }", "effect function f(p, ...fork) { return 1; }", "effect ({ join }) => 1"} {
		if got := grammarAdmissionForm(source); got != "admission:fiber-binding" {
			t.Errorf("reserved Effect parameter not keyed: %s: %s", source, got)
		}
	}
	for _, word := range []string{"fork", "join"} {
		for _, body := range []string{"1", "{ return 1; }", "function f(p) { return fork p; }"} {
			source := "const f = effect " + word + " => " + body + ";"
			if got := grammarAdmissionForm(source); got != "admission:fiber-binding" {
				t.Errorf("bare reserved Effect parameter not keyed: %s: %s", source, got)
			}
		}
		for _, source := range []string{
			word + " => 1",
			"effect\n" + word + " => 1",
			"effect " + word + "\n=> 1",
			"effect(" + word + ")",
			"const effect = (" + word + ") => 1",
		} {
			if got := grammarAdmissionForm(source); got != "" {
				t.Errorf("native identifier or broken arrow head classified as %s: %q", got, source)
			}
		}
	}
	_, bareSource := grammarAdmissionInput([]byte("key:fork\n22102B7"))
	if bareSource != "effect join => function f ( p ) { return fork p ; }" || grammarAdmissionForm(bareSource) != "admission:fiber-binding" {
		t.Errorf("bare parameter campaign witness did not replay under its precise key: %q", bareSource)
	}
	if got := grammarAdmissionForm("effect function join(p) { return 1; }"); got != "" {
		t.Errorf("admitted declaration name acquired a pending key: %s", got)
	}
	if got := grammarAdmissionForm("const g = effect function join(p) { return 1; };"); got != "" {
		t.Errorf("expression name acquired a retired pending key")
	}
	if got := grammarAdmissionForm("function f(p) { return p catch () => 1; }"); got != "admission:function-kind" {
		t.Errorf("plain catch expression not keyed: %s", got)
	}
	if got := grammarAdmissionForm("function f() { try { g(); } catch (e) { h(); } }"); got != "" {
		t.Errorf("try statement classified as %s", got)
	}
	for _, source := range []string{"function f(p) { { try p; } }", "function f() { return g(1); { return try 2; }; }", "const g = (p) => try p;", "effect function f(p) { return p catch () => try 1; }"} {
		if got := grammarAdmissionForm(source); got != "admission:function-kind" {
			t.Errorf("plain execution not keyed: %s: %s", source, got)
		}
	}
	for _, source := range []string{"const g = effect (p) => try p;", "effect function f(p) { return p catch () => 1; }", "function f(p) { const g = effect () => try p; }", "function f() { if (x) { try { g(); } catch (e) { h(); } } }"} {
		if got := grammarAdmissionForm(source); got != "" {
			t.Errorf("%q classified as %s", source, got)
		}
	}
	for _, source := range []string{"function f(join) { return 1; }", "effect(join);", "effect function f(p = 1) { return join p; }"} {
		if got := grammarAdmissionForm(source); got != "" {
			t.Errorf("%q classified as %s", source, got)
		}
	}
	if got := grammarAdmissionForm("function f(p) { return fork\nfork p; }"); got != "admission:fork-outside-effect" {
		t.Errorf("outside-Effect prefix not keyed: %s", got)
	}
	// VIP-41 and VIP-40 admit these; a mismatch in a program with one is keyed by its other form.
	for _, source := range []string{"const n = throw 1;", "effect function f(p) { return throw try p; }", "const n = (throw e);", "module M { }"} {
		if got := grammarAdmissionForm(source); got != "" {
			t.Errorf("admitted form keyed: %s: %s", source, got)
		}
	}
	if got := grammarAdmissionForm("join effect function f ( p ) { return throw try p ; }"); got != "admission:join-outside-effect" {
		t.Errorf("module-level join with a throw expression keyed %s", got)
	}
	if got := grammarAdmissionForm("effect function * fork ( ) { yield 1 ; }"); got != "" {
		t.Errorf("admitted producer declaration named fork acquired a pending key: %s", got)
	}
	for _, source := range []string{"function f() {}", "if (ok) { x(); }", "g(1)\n{}", "const x = 'catch 1';", "const x = 'module M {';", "const x = a ?? b;", "function f() { throw e; }", "effect function f() { throw e; }", "function f(p) { return fork(p); }", "function f(p) { return fork + p; }", "effect function f(p) { return fork p; }", "function f(p) { return effect () => fork p; }"} {
		if key := grammarAdmissionForm(source); key != "" {
			t.Errorf("%q classified as %s", source, key)
		}
	}
	// VIP-11 retired trailing-block parsing (65605c68): the parser no longer
	// records one, and the compiler rejects each with EK1101, so none is keyed.
	for _, source := range []string{"M {}", "o.m {}", "g(1) {}"} {
		if got := grammarAdmissionForm(source); got != "" {
			t.Errorf("%s: %s", source, got)
		}
	}
	for _, source := range []string{
		"effect function f(xs) { for (join x of xs) { x; } }",
		"function f(xs) { for (join x of xs) { x; } }",
		"effect function f(xs) { for (join x in xs) { x; } }",
		"effect function f(xs) { for (join 1 of xs) { } }",
		"effect function f(xs) { for (join of of xs) { } }",
		"effect function f(xs) { for (try join x of xs) { x; } }",
		"effect function f(xs) { for (join\nx\nof xs) { x; } }",
	} {
		if got := grammarAdmissionForm(source); got != "admission:join-for-head" {
			t.Errorf("join for-head not keyed: %s: %s", source, got)
		}
	}
	for _, source := range []string{
		"function f(xs) { for (join of xs) { } }",
		"function f(o) { for (join in o) { } }",
		"function f(xs) { for (join.x of xs) { } }",
		"effect function f(xs) { for (fork x of xs) { } }",
	} {
		if got := grammarAdmissionForm(source); got == "admission:join-for-head" {
			t.Errorf("native or other for-head keyed as join-for-head: %s", source)
		}
	}
	for _, source := range []string{"join {}", "join { n: 1 }", "join [ ]", "join [\n]", "join [ , ]"} {
		if got := grammarAdmissionForm(source); got != "admission:join-outside-effect" {
			t.Errorf("outside-Effect object prefix not keyed: %s: %s", source, got)
		}
	}
	// A fork brace-body is a distinct legacy form, not join's object
	// operand. Its own pending key tracks the unadopted block-to-program form.
	for _, source := range []string{"fork {}", "fork { n: 1 }"} {
		if got := grammarAdmissionForm(source); got != "admission:fork-block" {
			t.Errorf("bare fork block not keyed independently: %s: %s", source, got)
		}
	}
	for _, source := range []string{
		"effect function f() { fork { return 1; } }",
		"effect function f() { fork { const n = 1; return n; } }",
		"effect function f() { fork { { return 1; } } }",
	} {
		if got := grammarAdmissionForm(source); got != "admission:fork-block" {
			t.Errorf("bare fork block not keyed independently: %s: %s", source, got)
		}
	}
	for _, source := range []string{
		"effect function f() { fork effect { return 1; } }",
		"const o = { fork() { return 1; } };",
		"const s = 'fork { return 1; }';",
	} {
		if got := grammarAdmissionForm(source); got != "" {
			t.Errorf("non-legacy fork form classified as %s: %s", got, source)
		}
	}
	for _, word := range []string{"fork", "join"} {
		for _, tail := range []string{"\n{}", "(p)", "[0]", " + p"} {
			if got := grammarAdmissionForm(word + tail); got != "" {
				t.Errorf("native call/access/ASI classified as %s: %q", got, word+tail)
			}
		}
	}
	for _, word := range []string{"fork", "join"} {
		for _, source := range []string{
			"effect p => function f(q) { return " + word + " q; }",
			"effect p => (q) => " + word + " q",
			"effect function outer(p) { const g = () => { return " + word + " p; }; }",
			"effect function outer(p) { return { effect() { return " + word + " p; } }; }",
			"effect p => async function f(q) { return " + word + " q; }",
			"effect function outer(p) { return do { const g = () => " + word + " p; g; }; }",
			"effect function outer(p) { return match (p) { default: () => " + word + " p; }; }",
		} {
			if got := grammarAdmissionForm(source); got != "admission:"+word+"-outside-effect" {
				t.Errorf("nested plain callable prefix not keyed: %s: %s", source, got)
			}
		}
		for _, source := range []string{
			"effect p => effect q => " + word + " q",
			"effect function f(p) { return do { " + word + " p; }; }",
			"effect function f(p) { return match (p) { default: " + word + " p; }; }",
			"effect function f(p) { return { effect inner() { return " + word + " p; } }; }",
			"effect function f(p) { function inner() { return effect { return " + word + " p; }; } }",
		} {
			if got := grammarAdmissionForm(source); got != "" {
				t.Errorf("Effect source context classified as %s: %s", got, source)
			}
		}
	}
	_, nestedSource := grammarAdmissionInput([]byte("key:join\n\x1d1002C00"))
	if nestedSource != "effect effect => function f ( p ) { return join p ; }" || grammarAdmissionForm(nestedSource) != "admission:join-outside-effect" {
		t.Errorf("nested callable campaign witness did not replay: %q", nestedSource)
	}
	// The minimized campaign witness keeps its seed key across seed reordering.
	_, objectSource := grammarAdmissionInput([]byte("key:trailing-block-bare\nb800207"))
	if objectSource != "join { }" || grammarAdmissionForm(objectSource) != "admission:join-outside-effect" {
		t.Errorf("object-prefix witness did not replay: %q", objectSource)
	}
	a := []byte{0, 0, 1, 2, 1, 2, 3}
	key, source := grammarAdmissionInput(a)
	if !strings.HasPrefix(key, "mutation:") || source == "" {
		t.Fatal("mutation was not keyed independently")
	}
	key, source = grammarAdmissionInput([]byte("key:plain\nconst n = 1;"))
	if key != "admission:plain" || source != "const n = 1;" {
		t.Fatal("keyed witness did not replay")
	}
	// A fuzz mutation of the text after a key must stay in the generator's
	// bounded token language, rather than becoming arbitrary TypeScript.
	for _, name := range []string{"plain", "unknown"} {
		_, bounded := grammarAdmissionInput([]byte("key:" + name + "\nc&A00"))
		if bounded == "c&A00" || strings.Contains(bounded, "&") {
			t.Fatal("keyed source escaped the bounded token generator")
		}
	}
	changedKey, _ := grammarAdmissionInput([]byte("key:plain\nconst n = 1 ** 2;"))
	if changedKey == key || !strings.HasPrefix(changedKey, "mutation:") {
		t.Fatal("mutating a keyed program reused its original witness key")
	}
}

// grammarPlainExecutes reports whether the plain callable body at ts[at] (a
// block, or an arrow's concise body) uses try or a catch expression, at any
// depth, before it ends. A nested effect callable or block stops the scan: its
// try is effect code.
// grammarEffectFormStart reports whether the effect at ts[at] can start an
// Effect form: Appendix A's EffectFunction (`effect function`, `effect
// async function`), EffectArrow (`effect (…) =>`, `effect x =>`) or effect
// block (`effect {`), each with effect and the next token on one line.
// Elsewhere, as in `effect % try 1`, effect is an identifier and the code
// around it stays plain.
func grammarEffectFormStart(ts []grammarToken, at int) bool {
	if at+1 >= len(ts) || ts[at+1].nl {
		return false
	}
	switch next := ts[at+1]; {
	case next.text == "function" || next.text == "async" || next.text == "{" || next.text == "(":
		return true
	case next.kind == 'w':
		return at+2 < len(ts) && ts[at+2].text == "=>"
	}
	return false
}

func grammarPlainExecutes(ts []grammarToken, at int) bool {
	if at >= len(ts) {
		return false
	}
	block := ts[at].text == "{"
	depth := 0
	for j := at; j < len(ts); j++ {
		t := ts[j]
		switch {
		case t.text == "(" || t.text == "[" || t.text == "{":
			depth++
		case t.text == ")" || t.text == "]" || t.text == "}":
			depth--
		case !block && depth == 0 && (t.text == "," || t.text == ";"):
			return false
		case t.kind == 'w' && t.text == "effect" && grammarEffectFormStart(ts, j):
			return false
		case t.kind == 'w' && t.text == "try" && j+1 < len(ts) && ts[j+1].text != "{":
			return true
		case t.kind == 'w' && t.text == "catch" && ts[j-1].text != "}":
			return true // a catch expression, not a try statement's clause
		}
		if depth < 0 || block && depth == 0 {
			return false
		}
	}
	return false
}

func grammarAdmissionMutationKey(source string) string {
	h := fnv.New64a()
	_, _ = h.Write([]byte(source))
	return fmt.Sprintf("mutation:%016x", h.Sum64())
}

// Appendix A inherits TypeScript's for-await-of statement. The bounded lab
// carries its tokens independently of the compiler; Await placement and other
// native early errors remain the compiler's responsibility, as for await e.
func TestGrammarAdmissionForAwait(t *testing.T) {
	lab, err := admissionLab()
	if err != nil {
		t.Fatal(err)
	}
	valid := []string{
		"async function f(xs) { for await (const x of xs) { x; } }",
		"const f = async (xs) => { for await (let x of xs) { x; } };",
		"async function f(xs) { for\nawait\n(const x of xs) { x; } }",
		"async function f(xs) { for await (const { x } of xs) { x; } }",
		"async function f(xs) { for await (x of xs) { x; } }",
		"async function f(xs) { for (const x of xs) { x; } }",
	}
	invalid := []string{
		"async function f(xs) { for await (const x in xs) { x; } }",
		"async function f(xs) { for await (;;) { } }",
		"async function f(xs) { for await (const x = 1 of xs) { x; } }",
		"async function f(xs) { for await (const x of) { x; } }",
	}
	for _, control := range []struct {
		sources []string
		accept  bool
	}{{valid, true}, {invalid, false}} {
		for _, source := range control.sources {
			for _, variant := range []struct {
				name string
				g    *grammarCfg
				mode grammarParseMode
			}{{"TypeScript", lab.ts, grammarParseMode{}}, {"VibeLang", lab.g, grammarParseMode{prose: true, names: true}}} {
				derived := lab.read(variant.g, grammarLexSource(source), variant.mode).count != 0
				if derived != control.accept {
					t.Errorf("%s derivation=%v, want %v: %q", variant.name, derived, control.accept, source)
				}
			}
		}
	}
}

// Positive controls ensure a grammar-lab omission cannot silently become a
// pending compiler gap when Appendix A factors a modifier or parameter.
func TestGrammarAdmissionCore(t *testing.T) {
	lab, err := admissionLab()
	if err != nil {
		t.Fatal(err)
	}
	for _, seed := range grammarAdmissionSeeds {
		switch seed.key {
		case "plain", "effect", "block", "catch-arrow", "fork", "join", "pipe", "pipe-chain":
			t.Run(seed.key, func(t *testing.T) {
				if r := lab.read(lab.g, grammarLexSource(seed.source), grammarParseMode{prose: true, names: true}); r.count == 0 {
					t.Fatalf("valid Appendix A control has no derivation: %s", seed.source)
				}
			})
		}
	}
	// Appendix A EffectArrow puts its bare BindingIdentifier under the
	// modifier's [+Effect], exactly as Params. Keep inherited TS plain-arrow
	// controls distinct: only the Effect head reserves these names here.
	for _, source := range []string{"const f = effect p => 1;", "const f = join => 1;", "const f = fork => 1;"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("valid bare arrow control has no derivation: %s", source)
		}
	}
	for _, word := range []string{"fork", "join"} {
		for _, head := range []string{word, "(" + word + ")"} {
			source := "const f = effect " + head + " => 1;"
			if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count != 0 {
				t.Errorf("reserved Effect parameter has a derivation: %s", source)
			}
		}
	}
	// A reworded sentence must not silently drop the same-line keyword rule.
	if lab.prose.sameLine != 2 {
		t.Fatalf("Appendix A's same-line contextual keyword rule was not read (sameLine=%d); update grammarProseRuleTexts", lab.prose.sameLine)
	}
	// ECMAScript's ExpressionStatement lookahead is async [no LineTerminator
	// here] function, and Appendix A's contextual keywords are same-line, so a
	// word before a line break is its own statement.
	for _, src := range []string{"async\nfunction f(p) { return 1; }", "effect\nfunction f(p) { return 1; }", "effect\nfunction f(p) { return join\np; }", "async function f(p) { return 1; }", "effect function f(p) { return 1; }"} {
		if r := lab.read(lab.g, grammarLexSource(src), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("valid control has no derivation: %q", src)
		}
	}
	// `[` makes `effect` a keyword only on an interface or type literal member.
	for _, source := range []string{"effect[a];", "effect [ a ] ;", "effect [ a\n] ;", "const x = effect[0];"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("element access on the identifier effect has no derivation: %q", source)
		}
	}
	if r := lab.read(lab.g, grammarLexSource("effect x;"), grammarParseMode{prose: true, names: true}); r.count != 0 {
		t.Error("effect before a bare name has a derivation")
	}
	// A cover grammar is a destructuring target only: `p = v` stays underived
	// in an object literal, so the compiler must reject it (TS1312).
	for _, source := range []string{"const { p = 1 } = {};", "const f = ({ p = 1 }) => p;", "const x = { p: 1 };"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("valid initializer control has no derivation: %s", source)
		}
	}
	for _, source := range []string{"const x = { p = 1 };", "throw { p = 1 };"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count != 0 {
			t.Errorf("object literal initializer has a derivation: %s", source)
		}
	}
	// TypeScript's parseEntityName reads a reserved word as a type name and the
	// checker reports TS2304, so `type T = try;` parses in TypeScript too.
	for _, source := range []string{"type T = try;", "type T = class!!;", "let x: default;"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("TypeScript type name control has no derivation: %s", source)
		}
	}
	// `<` makes `effect` a keyword only as an arrow's type parameters.
	for _, source := range []string{"effect < 1;", "effect < [ a\n];", "const f = effect <T>(x) => 1;"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("effect before < has no derivation: %q", source)
		}
	}
	// Native forms the subset carries: array holes and class overload signatures.
	for _, source := range []string{"[ , ];", "[ , 1, , 2, ];", "class C { m(): void; m() { } }", "class C { *g() { yield 1; } }", "class C { async *g() { yield 1; } }", "class C { effect\n*g() { yield 1; } }"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("native control has no derivation: %s", source)
		}
	}
	if r := lab.read(lab.g, grammarLexSource("[ 1 2 ];"), grammarParseMode{prose: true, names: true}); r.count != 0 {
		t.Error("array elements with no comma have a derivation")
	}
	// TypeScript allows a leading operator in a union or intersection type.
	for _, source := range []string{"type T = | 1 | 2;", "type T = & 1;", "type T = ( | 2 ) ! string ;"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("leading type operator has no derivation: %s", source)
		}
	}
	// TypeScript's instantiation expression ends where no expression can go on.
	if r := lab.read(lab.g, grammarLexSource("C < T > ;"), grammarParseMode{prose: true, names: true}); r.count == 0 {
		t.Error("an instantiation expression has no derivation")
	}
	if r := lab.read(lab.g, grammarLexSource("a < b > c ;"), grammarParseMode{prose: true, names: true}); r.count == 0 {
		t.Error("a relational chain has no derivation")
	}
	// A binary operator after the type arguments keeps the instantiation reading.
	for _, source := range []string{"C < T > ?? { a : T } ;", "const v = f<T> || g;", "const v = f<T> === g;", "const v = f<T> ? a : b;", "const v = f<T> as F;"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("instantiation expression before an operator has no derivation: %q", source)
		}
	}
	// A quoted "]" or "|" in a lookahead set ends neither the set nor the alternative.
	if alts := grammarSplitAlts(`A [lookahead ∈ { "]", "|", "||" }] | B [no LineTerminator here] "|" C | D`); len(alts) != 3 {
		t.Errorf("alternatives split as %q", alts)
	}
	// A quoted "," is a lookahead member, not the separator between members.
	if s := grammarBracketSym(`lookahead ∉ { ",", "<" }`); len(s.seqs) != 2 || s.seqs[0][0] != "," || s.seqs[1][0] != "<" {
		t.Errorf("lookahead set with a quoted comma read as %q", s.seqs)
	}
	// TypeScript's binary loop goes on after an assertion.
	for _, source := range []string{"const v = x as number % 2;", "const v = a + b as T * c;", "const v = x as T ? a : b;", "const v = -x satisfies T;"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("operator after an assertion has no derivation: %q", source)
		}
	}
	for _, source := range []string{"x as T = 1;", "const v = x\nas T;"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count != 0 {
			t.Errorf("assertion form has a derivation: %q", source)
		}
	}
	// A contextual word that names a declaration is an identifier.
	for _, source := range []string{"module uninterruptible { export const n = 1; }", "schema error restore { id: string }", "class interruptible { }", "const o = { a: 1 }.restore;"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("contextual word as a name has no derivation: %q", source)
		}
	}
	if r := lab.read(lab.g, grammarLexSource("function f() { uninterruptible { return 1; } }"), grammarParseMode{prose: true, names: true}); r.count != 0 {
		t.Error("an interruption block in a plain function has a derivation")
	}
	// A nested async or generator function is a plain source callable: its
	// body resets the Effect reservation, so join is an identifier there.
	for _, source := range []string{
		"effect x => async function f(p) { return join; }",
		"effect x => function* g() { return join; }",
		"const b = provide is 1;",
		"const b = provide is [ let a ];",
		"service S { static n: number; static readonly key: string = \"k\"; }",
	} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("form has no derivation: %q", source)
		}
	}
	if r := lab.read(lab.g, grammarLexSource("effect function f(p) { const g = async function() { return join p; }; }"), grammarParseMode{prose: true, names: true}); r.count != 0 {
		t.Error("join with an operand in a nested async function has a derivation")
	}
	// EffectFunctionOverload ends in ";" "and semicolon insertion".
	for _, source := range []string{
		"effect function f ( xs )\neffect { return 1 ; }",
		"effect function f(p: number)\neffect function f(p) { return p; }",
		"effect function f(p: number);\neffect function f(p) { return p; }",
	} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("effect overload signature has no derivation: %q", source)
		}
	}
	if r := lab.read(lab.g, grammarLexSource("effect function f(p) effect function f(p) { return p; }"), grammarParseMode{prose: true, names: true}); r.count != 0 {
		t.Error("an overload signature with no ; on the same line has a derivation")
	}
	// ECMAScript's for and for-in statements. The subset has no [In] parameter,
	// so `for (a in b; ;)` derives too; that only makes the lab admit more.
	for _, source := range []string{
		"for (let i = 0; i < 3; i++) { }",
		"for (;;) { break; }",
		"for (const k in o) { }",
		"for (k in o) k;",
		"effect function f() { for (fork x ; ; ) { break; } }",
	} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("for statement has no derivation: %q", source)
		}
	}
	for _, source := range []string{"for (;) { }", "for (const k in o; ;) { }"} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count != 0 {
			t.Errorf("malformed for statement has a derivation: %q", source)
		}
	}
	// VIP-41 throw expressions and VIP-40 module declarations.
	for _, source := range []string{
		"function f(x, e) { return x ?? throw e; }",
		"const n = c ? throw a : b;",
		"f((throw e), b);",
		"const n = (throw a) + b;",
		"module M { export const n = 1; }",
		"module M\n{ }",
		"module M { }",
		"import M;",
		"import { n } from M;",
		"import { n } from \"m\";",
		"import \"m\";",
		"module\n{ }",
	} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("VIP-40/41 form has no derivation: %q", source)
		}
	}
	for _, source := range []string{
		"const n = throw a + b;",
		"f(throw e, b);",
		"const n = throw a ?? b;",
		"module { }",
		"function f() { module M { } }",
		"export module M { }",
		"module\nM { }",
	} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count != 0 {
			t.Errorf("form outside VIP-40/41 has a derivation: %q", source)
		}
	}
	// TypeScript's angle-bracket assertion is inherited in a .vibe file.
	if r := lab.read(lab.g, grammarLexSource("< T > { a : T };"), grammarParseMode{prose: true, names: true}); r.count == 0 {
		t.Error("an angle-bracket assertion has no derivation")
	}
	// A lookahead whose set holds "=>" is still a negative lookahead.
	if r := lab.read(lab.g, grammarLexSource("type T = (number);"), grammarParseMode{prose: true, names: true}); r.count == 0 {
		t.Error("a parenthesized type has no derivation")
	}
	if r := lab.read(lab.g, grammarLexSource("type T = (1) => 1;"), grammarParseMode{prose: true, names: true}); r.count != 0 {
		t.Error("a parenthesized type before => has a derivation")
	}
	// A reworded production must not silently become an opaque terminal: the
	// oracle would then report every program that uses it.
	for _, p := range lab.g.prose {
		if p.Meaning == "" {
			t.Errorf("Appendix A prose production %s has no meaning; update grammarProseMeanings: %q", p.Name, p.Text)
		}
	}
	for _, name := range lab.g.unresolved {
		if name != "RegularExpressionLiteral" {
			t.Errorf("Appendix A name %s resolves to nothing; define it in the subset", name)
		}
	}
	for _, seed := range grammarAdmissionSeeds {
		if !strings.HasPrefix(seed.key, "production-") {
			continue
		}
		if r := lab.read(lab.g, grammarLexSource(seed.source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("Appendix A production control %s has no derivation: %s", seed.key, seed.source)
		}
	}
	// ECMAScript's AsyncGeneratorDeclaration is inherited unchanged.
	if r := lab.read(lab.g, grammarLexSource("async function * g ( ) { yield 1 ; }"), grammarParseMode{prose: true, names: true}); r.count == 0 {
		t.Error("async generator declaration has no derivation")
	}
	// Appendix A inherits TypeScript overload signatures. Only declarations
	// can omit their body: a function expression still needs its Block.
	for _, source := range []string{
		"function f(p: number): number; function f(p: number) { return p; }",
		"function f(p: number): number\nfunction f(p: number) { return p; }",
		"async function f(p: number): Promise<number>; async function f(p: number) { return p; }",
	} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count == 0 {
			t.Errorf("native function overload has no derivation: %s", source)
		}
	}
	for _, source := range []string{
		"const f = function(p: number);",
		"const f = async function(p: number);",
	} {
		if r := lab.read(lab.g, grammarLexSource(source), grammarParseMode{prose: true, names: true}); r.count != 0 {
			t.Errorf("bodyless function expression has a derivation: %s", source)
		}
	}
	_, overloadSource := grammarAdmissionInput([]byte("key:function-kind\n88(027b"))
	if overloadSource != "function f ( p ) ; { return p ; }" {
		t.Fatalf("native overload campaign witness did not replay: %q", overloadSource)
	}
	if r := lab.read(lab.g, grammarLexSource(overloadSource), grammarParseMode{prose: true, names: true}); r.count == 0 {
		t.Errorf("inherited signature plus a block has no derivation: %s", overloadSource)
	}
}

// Appendix A's parameter/handler/declaration syntax is sometimes diagnosed
// by checker recovery. Operand/type diagnostics (EK0502, EK1704, etc.) are
// deliberately absent: they do not excuse an undefined grammar form.
func grammarAdmissionSyntaxCode(code int32) bool {
	switch code {
	case 101, 103, 4618: // Shorthand and compatibility syntax boundaries.
		return true
	// Appendix A parses an effect body as FunctionBody[~Yield, ~Await, +Effect],
	// so await, for await and await using there have no derivation. EK0102
	// covers the native TS1103 at the same check, which returns before a
	// malformed for-await head (TS1123) is examined.
	case 102:
		return true
	case 501, 504, 1701, 1001: // [+Effect] placement; EK1001 is legacy module-level try rejection.
		return true
	case 503: // Appendix A gives an effect body no TryStatement; the compiler parses `try { } catch` there for recovery and rejects it at the same placement check.
		return true
	case 1003: // The effect body is [~Await]: `await using` there has no derivation, and the legacy fallback's EK1003 stands beside EK0102 for it.
		return true
	case 4857: // VIP-3 retired written infer slots: `(infer E) => A!E!R` is parsed and rejected where TS1338 would reject the same occurrence.
		return true
	case 108: // VIP-1: a recognized effect modifier on an interface or type literal member, abstract or ambient (Appendix A).
		return true
	case 1702: // VIP-17: reserved fork/join names are a syntax error, including expression-owned names.
		return true
	case 509: // CatchHandler must be a function literal.
		return true
	case 9212: // Preserve the legacy module error classification under its distinct identity.
		return true
	case 4001, 4002, 4003: // VIP-40: a module declaration below the top level, exported, or with no name.
		return true
	case 4008: // VIP-40: `export =` or `import x = require()` in a body, TypeScript the lab's ModuleBody leaves out.
		return true
	case 1010: // VIP-41: a ThrowExpressionInvalidPunctuator after a throw expression's operand.
		return true
	case 906: // ServiceDeclaration requires its body.
		return true
	case 1101: // VIP-11 (amended 2026-11-01): a trailing block is the error EK1101.
		return true
	case 2301: // VIP-23, Appendix B: the pinned pipe draft's early errors, a body with no topic and a % outside every pipe body.
		return true
	case 1201, 1902, 2001, 2201: // [+Effect] placement of provide, for concurrent, for try and interruption blocks.
		return true
	case 1017: // ProvideStatement is a statement: provide where an expression stands.
		return true
	case 1202: // Provider-list line breaks: a recovered head, rejected.
		return true
	case 701, 707, 4704: // The pinned draft's match grammar and early errors.
		return true
	case 2005: // ForTry requires a ForDeclaration head.
		return true
	case 2125: // A data Field requires its Type.
		return true
	case 1302: // VIP-13: user-written static error members, including their recovered native shape.
		return true
	case 1304: // RejectedElement: an error body element that parses, then a static rule rejects.
		return true
	case 909, 2121: // Retired declaration recovery supports only diagnosis and migration.
		return true
	// VIP-18 retired await.all, await.race, await.any and await.allSettled. The
	// parser still reads `await . <operation> <operand>` to report EK1802 and
	// drive the migration; the form has no production, so the error rejects it.
	case 1802:
		return true
	case 9207: // RejectedMember: a service element that parses, then a static rule rejects.
		return true
	// Appendix B's current numbers for the same VIP-9 rules: EK0902 rejects a
	// RejectedMember, EK0901 a malformed static key (printed as EK0901 before).
	case 901, 902:
		return true
	case 908, 1306: // A service member or error Field with no Separator after it.
		return true
	case 1606: // VIP-16: a malformed data variant or a payload member that is not a Field (Appendix B).
		return true
	case 1505: // VIP-15: a member of a schema body that is not a Field (Appendix B).
		return true
	}
	return false
}

// A warning or a non-syntax error is not a syntax rejection, even if a
// diagnostic uses a recovery code or shares its number with another source.
func grammarAdmissionSyntaxDiagnostic(d *ast.Diagnostic) bool {
	// A repaired native build policy will make the pending ImportCall
	// arity corpus XPASS without promoting unrelated messages.
	if d.Source() == "" && d.Code() == 1450 && d.Category() == diagnostics.CategoryMessage && d.AffectsBuild() {
		return true
	}
	if d.Category() != diagnostics.CategoryError {
		return false
	}
	if IsEK(d) {
		return grammarAdmissionSyntaxCode(d.Code())
	}
	if d.Source() != "" {
		return false
	}
	// TypeScript parses declaration modifiers and empty declaration lists for
	// recovery, then rejects
	// their position/order/duplication in checker/grammarchecks.go. These
	// exact structural diagnostics (including TS1123's empty list) reject syntax; type/name/module errors
	// such as TS1064, TS1192, TS2304 and TS2322 deliberately remain outside.
	switch d.Code() {
	// VIP-9: a service body separates members as an interface does, so a `;` or
	// `,` with no member before it is the parser's TS1131, as in
	// `interface I { n: number; ; m: string }`.
	case 1131:
		return true
	// checkGrammarRegularExpressionLiteral rescans the recovered literal
	// through scanner/regexp.go. Flag, pattern and early-error diagnostics
	// reject native syntax. Target-version availability (TS1501/TS1503)
	// remains separate from grammar, as do ordinary type/name errors.
	case 1499, 1500, 1502, 1504, 1505, 1506, 1507, 1508, 1509,
		1510, 1511, 1512, 1513, 1514, 1515, 1516, 1517, 1518, 1519,
		1520, 1521, 1522, 1523, 1524, 1525, 1526, 1527, 1528, 1529,
		1530, 1531, 1532, 1533, 1534, 1535, 1536, 1537, 1538:
		return true
	case 1024, 1028, 1029, 1030, 1031, 1038, 1040, 1042, 1044,
		1070, 1071, 1079, 1089, 1090, 1091, 1097, 1098, 1120, 1123, 1184, 1187, 1188, 1189, 1190, 1191, 1193, 1242, 1243, 1248,
		1273, 1274, 1275, 1277, 1317, 1433, 1491, 1495, 5086, 18010, 18019:
		return true
	// checkGrammarVariableDeclaration: TypeScript parses an initializer on a
	// catch clause variable, then rejects the shape (TS1197).
	// checkGrammarImportClause: a type-only import clause parses with a default
	// and bindings, then the shape is rejected (TS1363).
	// checkGrammarImportAttributes: an attribute value parses as any expression,
	// then a value that is not a string literal is rejected (TS2858).
	case 1197, 1363, 2858:
		return true
	// checkGrammarAccessor rejects accessor arity, type parameters, setter
	// return annotations, and optional/rest/initialized setter parameters.
	case 1049, 1051, 1052, 1053, 1054, 1094, 1095, 2784:
		return true
	// TypeScript permits a parameter property only in a constructor
	// implementation. This is a structural rejection, independent of types.
	case 2369:
		return true
	// `infer` is permitted only in the extends clause of a conditional type
	// (checkGrammar in checkInferType): a placement rule of the type grammar,
	// which VIP-3's retired written infer slot (EK4857) stands in for.
	case 1338:
		return true
	// checkGrammarIndexSignatureParameters (checker/grammarchecks.go): an
	// IndexSignature is "[" one BindingIdentifier TypeAnnotation "]"
	// TypeAnnotation. The parser reads `{ [ ] }` or `[k?: string]` for
	// recovery, then the checker rejects the parameter list's shape. The
	// parameter-type checks (TS1268, TS1337) are type errors and stay out.
	case 1017, 1018, 1019, 1020, 1021, 1022, 1025, 1096:
		return true
	// checkGrammarModuleElementContext (checker/grammarchecks.go): an import,
	// export, export assignment, namespace or ambient module declaration
	// outside a source file or module block, e.g. `{ export = 1 }` (TS1231).
	case 1231, 1232, 1233, 1234, 1235, 1258, 1473, 1474:
		return true
	// The oracle compiles with module NodeNext, an ES module: TypeScript's
	// checker rejects an export assignment such as `export = 1;` with the
	// grammar error TS1203 (checker.go, grammarErrorOnNode).
	case 1203:
		return true
	// TypeScript's ExternalModuleReference is require ( StringLiteral ). Its
	// parser reads any expression there for recovery and the checker rejects a
	// non-literal with TS1141, e.g. `import x = require(("m"));`.
	case 1141:
		return true
	// Native ImportCall rejects spread, type arguments and invalid arity.
	// TS1450 currently has CategoryMessage, so the category guard above
	// keeps that recovery diagnostic outside syntax rejection.
	case 1325, 1326, 1450:
		return true
	// Native MetaProperty spelling and new.target placement. TS18061 is the
	// spelling error when the misspelled import meta-property is a callee
	// (`import.require(x)`), the TypeScript 5.9 message that names
	// `import.defer` and `import.source`.
	case 17012, 17013, 18061:
		return true
	// checkGrammarBindingElement: a rest element that is not last (TS2462),
	// followed by a trailing comma (TS1013), with a property name (TS2566) or
	// with an initializer (TS1186). ECMAScript's BindingRestElement and
	// BindingRestProperty end their pattern and carry neither.
	case 1013, 1186, 2462, 2566:
		return true
	// checkGrammarParameterList: a rest parameter that is not last (TS1014),
	// optional (TS1047) or initialized (TS1048). ECMAScript's
	// FunctionRestParameter is a final BindingRestElement with neither.
	case 1014, 1047, 1048:
		return true
	// checkGrammarArrowFunction: a line break before => (TS1200); the
	// checker's throw check: a line break after throw (TS1142).
	case 1200, 1142:
		return true
	// checkGrammarVariableDeclaration: a binding pattern with no initializer
	// (TS1182). ECMAScript's LexicalBinding and VariableDeclaration require an
	// Initializer after a BindingPattern, so `const { p = 1 };` has no
	// derivation; TypeScript parses it for recovery and the checker rejects it.
	case 1182:
		return true
	// checkGrammarObjectLiteralExpression: `{ p = 1 }` outside a destructuring
	// pattern (TS1312). ECMAScript parses CoverInitializedName only to refine
	// it, and its early error rejects the production in an ObjectLiteral.
	case 1312:
		return true
	// checkNullishCoalesceOperands: `??` mixed with `&&` or `||` without
	// parentheses (TS5076). ECMAScript's CoalesceExpressionHead is a
	// CoalesceExpression or a BitwiseORExpression, so `a && b ?? c` has no
	// derivation; TypeScript parses it by precedence and the checker rejects
	// it with this grammar error.
	case 5076:
		return true
	// checkGrammarJSDocNonNullable: a `!` at the end or start of a type (TS17019,
	// TS17020). No TypeScript type starts with `!`, and EffectType needs its operand.
	case 17019, 17020:
		return true
	// Native early errors the checker reports on a parsed form: a class declaration
	// with no name (TS1211), a strict-mode reserved word as a name (TS1212-1214),
	// `const` with no initializer (TS1155) and a declaration list's trailing comma
	// (TS1009). ECMAScript rejects each.
	case 1009, 1155, 1211, 1212, 1213, 1214:
		return true
	// checkGrammarTypeOperatorNode: `readonly` on anything but an array or tuple type.
	case 1354:
		return true
	// A definite assignment assertion with an initializer (TS1263) and a JSDoc-only
	// type such as `*` (TS8020) parse for recovery; the checker rejects each.
	case 1263, 8020:
		return true
	// An optional object member (TS1162) and a generator signature with no body (TS1222).
	case 1162, 1222:
		return true
	// More native grammar checks on a parsed form: `{` where a body must stand (TS1005
	// from the checker), `return` outside a function (TS1108), a definite assertion on a
	// member (TS1255), a declaration under a label (TS1344) and an assignment to
	// something that is no target (TS2364), which ECMAScript's grammar does not derive.
	case 1005, 1108, 1255, 1344, 2364:
		return true
	// Native ForInOfStatement requires an Await context for for-await-of.
	// The checker reports TS1103 before checking a malformed head, so a
	// missing lab derivation is already rejected by this native grammar rule.
	case 1103:
		return true
	// Native for-of heads exclude a bare async identifier (TS1106).
	case 1106:
		return true
	case 1099: // An empty type argument list.
		return true
	case 1264: // A definite assignment assertion with no type annotation.
		return true
	// checkForInOfStatement: a for-of or for-in head that is neither a declaration nor
	// a reference (TS2487, TS2406). ECMAScript's head is a LeftHandSideExpression, so
	// `for (await x of xs)` and `for (fork x of xs)` have no derivation.
	case 2487, 2406:
		return true
	// VIP-40: `module A.B { }` and other identifier-named modules that are not
	// the production are TypeScript namespaces, which get TS1540 alone.
	case 1540:
		return true
	// checkGrammarProperty: an initializer on a type literal member (TS1247).
	case 1247:
		return true
	// More native grammar rejections of a parsed form: a `with` statement in
	// strict code (TS1101), a quoted module name outside an ambient context
	// (TS1035), a decorator expression that needs parentheses (TS1497) or
	// stands where no decorator can (TS1206), a type annotation on a for-of
	// head (TS2483) and a type predicate outside a return type (TS1228).
	case 1101, 1035, 1497, 1206, 2483, 1228:
		return true
	}
	return false
}

func TestGrammarAdmissionDiagnostics(t *testing.T) {
	for _, tc := range []struct {
		name, source string
		category     diagnostics.Category
		code         int32
		want         bool
	}{
		{"native-import-spread-error", "", diagnostics.CategoryError, 1325, true},
		{"native-import-type-arguments-error", "", diagnostics.CategoryError, 1326, true},
		{"native-import-arity-error", "", diagnostics.CategoryError, 1450, true},
		{"native-import-arity-message", "", diagnostics.CategoryMessage, 1450, false},
		{"native-import-spread-warning", "", diagnostics.CategoryWarning, 1325, false},
		{"native-import-spread-source-collision", "other", diagnostics.CategoryError, 1325, false},
		{"native-import-spread-ek-collision", "EK", diagnostics.CategoryError, 1325, false},
		{"native-import-specifier-type-error", "", diagnostics.CategoryError, 7036, false},
		{"native-for-of-async-error", "", diagnostics.CategoryError, 1106, true},
		{"native-for-of-async-warning", "", diagnostics.CategoryWarning, 1106, false},
		{"native-for-of-async-suggestion", "", diagnostics.CategorySuggestion, 1106, false},
		{"native-for-of-async-message", "", diagnostics.CategoryMessage, 1106, false},
		{"native-for-of-async-foreign", "other", diagnostics.CategoryError, 1106, false},
		{"native-for-of-async-ek-collision", "EK", diagnostics.CategoryError, 1106, false},
		{"native-meta-name-error", "", diagnostics.CategoryError, 17012, true},
		{"native-meta-context-error", "", diagnostics.CategoryError, 17013, true},
		{"native-meta-callee-name-error", "", diagnostics.CategoryError, 18061, true},
		{"native-meta-callee-name-warning", "", diagnostics.CategoryWarning, 18061, false},
		{"native-meta-callee-name-foreign", "other", diagnostics.CategoryError, 18061, false},
		{"retired-await-operation-error", "EK", diagnostics.CategoryError, 1802, true},
		{"retired-await-operation-warning", "EK", diagnostics.CategoryWarning, 1802, false},
		{"native-retired-await-code-collision", "", diagnostics.CategoryError, 1802, false},
		{"native-meta-name-warning", "", diagnostics.CategoryWarning, 17012, false},
		{"native-meta-name-message", "", diagnostics.CategoryMessage, 17012, false},
		{"native-meta-name-foreign", "other", diagnostics.CategoryError, 17012, false},
		{"reserved-fiber-name-error", "EK", diagnostics.CategoryError, 1702, true},
		{"reserved-fiber-name-warning", "EK", diagnostics.CategoryWarning, 1702, false},
		{"reserved-fiber-name-suggestion", "EK", diagnostics.CategorySuggestion, 1702, false},
		{"effect-type-member-error", "EK", diagnostics.CategoryError, 108, true},
		{"effect-type-member-warning", "EK", diagnostics.CategoryWarning, 108, false},
		{"native-effect-type-member-code-collision", "", diagnostics.CategoryError, 108, false},
		{"native-reserved-fiber-code-collision", "", diagnostics.CategoryError, 1702, false},
		{"external-reserved-fiber-code-collision", "other", diagnostics.CategoryError, 1702, false},
		{"fork-operand-type-error", "EK", diagnostics.CategoryError, 1703, false},
		{"join-operand-type-error", "EK", diagnostics.CategoryError, 1704, false},
		{"recovery-error", "EK", diagnostics.CategoryError, 103, true},
		{"legacy-module-error", "EK", diagnostics.CategoryError, 9212, true},
		{"legacy-top-level-error", "EK", diagnostics.CategoryError, 1001, true},
		{"legacy-top-level-warning", "EK", diagnostics.CategoryWarning, 1001, false},
		{"native-top-level-code-collision", "", diagnostics.CategoryError, 1001, false},
		{"legacy-module-warning", "EK", diagnostics.CategoryWarning, 9213, false},
		{"recovery-warning", "EK", diagnostics.CategoryWarning, 103, false},
		{"recovery-suggestion", "EK", diagnostics.CategorySuggestion, 103, false},
		{"native-code-collision", "", diagnostics.CategoryError, 501, false},
		{"native-export-assignment-modifiers-error", "", diagnostics.CategoryError, 1120, true},
		{"native-export-assignment-modifiers-warning", "", diagnostics.CategoryWarning, 1120, false},
		{"native-export-assignment-modifiers-message", "", diagnostics.CategoryMessage, 1120, false},
		{"native-export-assignment-modifiers-suggestion", "", diagnostics.CategorySuggestion, 1120, false},
		{"native-export-assignment-modifiers-foreign", "other", diagnostics.CategoryError, 1120, false},
		{"native-export-assignment-modifiers-ek-collision", "EK", diagnostics.CategoryError, 1120, false},
		{"native-import-declaration-modifiers-error", "", diagnostics.CategoryError, 1191, true},
		{"native-import-declaration-modifiers-warning", "", diagnostics.CategoryWarning, 1191, false},
		{"native-import-declaration-modifiers-message", "", diagnostics.CategoryMessage, 1191, false},
		{"native-import-declaration-modifiers-suggestion", "", diagnostics.CategorySuggestion, 1191, false},
		{"native-import-declaration-modifiers-foreign", "other", diagnostics.CategoryError, 1191, false},
		{"native-import-declaration-modifiers-ek-collision", "EK", diagnostics.CategoryError, 1191, false},
		{"native-export-modifiers-error", "", diagnostics.CategoryError, 1193, true},
		{"native-export-modifiers-warning", "", diagnostics.CategoryWarning, 1193, false},
		{"native-export-modifiers-suggestion", "", diagnostics.CategorySuggestion, 1193, false},
		{"native-export-modifiers-message", "", diagnostics.CategoryMessage, 1193, false},
		{"native-export-modifiers-foreign", "other", diagnostics.CategoryError, 1193, false},
		{"native-export-modifiers-ek-collision", "EK", diagnostics.CategoryError, 1193, false},
		{"native-modifier-error", "", diagnostics.CategoryError, 1042, true},
		{"native-empty-declaration", "", diagnostics.CategoryError, 1123, true},
		{"native-empty-declaration-warning", "", diagnostics.CategoryWarning, 1123, false},
		{"external-empty-code-collision", "other", diagnostics.CategoryError, 1123, false},
		{"native-modifier-warning", "", diagnostics.CategoryWarning, 1042, false},
		{"external-modifier-code-collision", "other", diagnostics.CategoryError, 1042, false},
		{"ek-modifier-code-collision", "EK", diagnostics.CategoryError, 1042, false},
		{"native-duplicate-modifier", "", diagnostics.CategoryError, 1030, true},
		{"native-modifier-order", "", diagnostics.CategoryError, 1029, true},
		{"native-modifier-placement", "", diagnostics.CategoryError, 1184, true},
		{"native-module-element-context", "", diagnostics.CategoryError, 1231, true},
		{"native-module-element-context-warning", "", diagnostics.CategoryWarning, 1231, false},
		{"native-esm-export-assignment", "", diagnostics.CategoryError, 1203, true},
		{"native-esm-export-assignment-warning", "", diagnostics.CategoryWarning, 1203, false},
		{"native-module-reference-not-literal", "", diagnostics.CategoryError, 1141, true},
		{"native-module-reference-not-literal-warning", "", diagnostics.CategoryWarning, 1141, false},
		{"ek-module-reference-code-collision", "EK", diagnostics.CategoryError, 1141, false},
		{"class-pattern-type-error", "EK", diagnostics.CategoryError, 702, false},
		{"data-member-not-field", "EK", diagnostics.CategoryError, 1606, true},
		{"data-member-not-field-warning", "EK", diagnostics.CategoryWarning, 1606, false},
		{"native-data-member-code-collision", "", diagnostics.CategoryError, 1606, false},
		{"schema-member-not-field", "EK", diagnostics.CategoryError, 1505, true},
		{"schema-member-not-field-warning", "EK", diagnostics.CategoryWarning, 1505, false},
		{"native-regexp-incomplete-quantifier", "", diagnostics.CategoryError, 1505, true},
		{"ek-esm-export-assignment-code-collision", "EK", diagnostics.CategoryError, 1203, false},
		{"external-module-element-code-collision", "other", diagnostics.CategoryError, 1231, false},
		{"ek-module-element-code-collision", "EK", diagnostics.CategoryError, 1231, false},
		{"native-arrow-line-terminator", "", diagnostics.CategoryError, 1200, true},
		{"native-arrow-line-terminator-warning", "", diagnostics.CategoryWarning, 1200, false},
		{"native-throw-line-break", "", diagnostics.CategoryError, 1142, true},
		{"native-throw-line-break-warning", "", diagnostics.CategoryWarning, 1142, false},
		{"native-destructuring-initializer", "", diagnostics.CategoryError, 1182, true},
		{"native-destructuring-initializer-warning", "", diagnostics.CategoryWarning, 1182, false},
		{"external-destructuring-initializer-code-collision", "other", diagnostics.CategoryError, 1182, false},
		{"ek-destructuring-initializer-code-collision", "EK", diagnostics.CategoryError, 1182, false},
		{"native-cover-initialized-name", "", diagnostics.CategoryError, 1312, true},
		{"native-trailing-bang", "", diagnostics.CategoryError, 17019, true},
		{"native-const-initializer", "", diagnostics.CategoryError, 1155, true},
		{"native-parameter-property", "", diagnostics.CategoryError, 2369, true},
		{"native-parameter-property-warning", "", diagnostics.CategoryWarning, 2369, false},
		{"ek-parameter-property-code-collision", "EK", diagnostics.CategoryError, 2369, false},
		{"foreign-parameter-property-code-collision", "other", diagnostics.CategoryError, 2369, false},
		{"native-strict-reserved", "", diagnostics.CategoryError, 1214, true},
		{"native-strict-reserved-warning", "", diagnostics.CategoryWarning, 1214, false},
		{"ek-strict-reserved-code-collision", "EK", diagnostics.CategoryError, 1214, false},
		{"for-try-head", "EK", diagnostics.CategoryError, 2005, true},
		{"schema-field-type-error", "EK", diagnostics.CategoryError, 2109, false},
		{"schema-field-type-warning", "EK", diagnostics.CategoryWarning, 2109, false},
		{"data-field-no-type", "EK", diagnostics.CategoryError, 2125, true},
		{"error-rejected-element", "EK", diagnostics.CategoryError, 1304, true},
		{"native-readonly-operator", "", diagnostics.CategoryError, 1354, true},
		{"native-definite-initializer", "", diagnostics.CategoryError, 1263, true},
		{"native-optional-object-member", "", diagnostics.CategoryError, 1162, true},
		{"native-missing-body", "", diagnostics.CategoryError, 1005, true},
		{"native-return-placement", "", diagnostics.CategoryError, 1108, true},
		{"native-for-await-placement", "", diagnostics.CategoryError, 1103, true},
		{"native-for-await-placement-warning", "", diagnostics.CategoryWarning, 1103, false},
		{"external-for-await-code-collision", "other", diagnostics.CategoryError, 1103, false},
		{"ek-for-await-code-collision", "EK", diagnostics.CategoryError, 1103, false},
		{"native-rest-not-last", "", diagnostics.CategoryError, 1014, true},
		{"native-rest-optional", "", diagnostics.CategoryError, 1047, true},
		{"native-rest-initializer", "", diagnostics.CategoryError, 1048, true},
		{"native-rest-initializer-warning", "", diagnostics.CategoryWarning, 1048, false},
		{"ek-rest-initializer-code-collision", "EK", diagnostics.CategoryError, 1048, false},
		{"native-binding-rest-trailing-comma", "", diagnostics.CategoryError, 1013, true},
		{"native-binding-rest-initializer", "", diagnostics.CategoryError, 1186, true},
		{"native-binding-rest-not-last", "", diagnostics.CategoryError, 2462, true},
		{"native-binding-rest-property-name", "", diagnostics.CategoryError, 2566, true},
		{"native-binding-rest-not-last-warning", "", diagnostics.CategoryWarning, 2462, false},
		{"ek-binding-rest-code-collision", "EK", diagnostics.CategoryError, 2462, false},
		{"effect-for-await-placement", "EK", diagnostics.CategoryError, 102, true},
		{"effect-for-await-placement-warning", "EK", diagnostics.CategoryWarning, 102, false},
		{"native-effect-await-code-collision", "", diagnostics.CategoryError, 102, false},
		{"native-member-definite", "", diagnostics.CategoryError, 1255, true},
		{"native-labeled-declaration", "", diagnostics.CategoryError, 1344, true},
		{"native-assignment-target", "", diagnostics.CategoryError, 2364, true},
		{"native-empty-type-arguments", "", diagnostics.CategoryError, 1099, true},
		{"native-definite-no-type", "", diagnostics.CategoryError, 1264, true},
		{"native-for-of-target", "", diagnostics.CategoryError, 2487, true},
		{"native-module-namespace", "", diagnostics.CategoryError, 1540, true},
		{"native-type-member-initializer", "", diagnostics.CategoryError, 1247, true},
		{"module-export-assignment", "EK", diagnostics.CategoryError, 4008, true},
		{"module-placement", "EK", diagnostics.CategoryError, 4001, true},
		{"module-export", "EK", diagnostics.CategoryError, 4002, true},
		{"module-expression", "EK", diagnostics.CategoryError, 4003, true},
		{"throw-expression-punctuator", "EK", diagnostics.CategoryError, 1010, true},
		{"throw-expression-punctuator-warning", "EK", diagnostics.CategoryWarning, 1010, false},
		{"native-for-in-target", "", diagnostics.CategoryError, 2406, true},
		{"native-for-of-target-warning", "", diagnostics.CategoryWarning, 2487, false},
		{"service-member-separator", "EK", diagnostics.CategoryError, 908, true},
		{"error-field-separator", "EK", diagnostics.CategoryError, 1306, true},
		{"service-member-separator-warning", "EK", diagnostics.CategoryWarning, 908, false},
		{"service-member-rule", "EK", diagnostics.CategoryError, 901, true},
		{"service-rejected-member", "EK", diagnostics.CategoryError, 902, true},
		{"service-static-key", "EK", diagnostics.CategoryError, 901, true},
		{"service-rejected-member-warning", "EK", diagnostics.CategoryWarning, 902, false},
		{"match-combined-early-error", "EK", diagnostics.CategoryError, 707, true},
		{"native-assignment-target-warning", "", diagnostics.CategoryWarning, 2364, false},
		{"service-implementation", "EK", diagnostics.CategoryError, 9207, true},
		{"layer-retired", "EK", diagnostics.CategoryError, 2121, true},
		{"layer-retired-warning", "EK", diagnostics.CategoryWarning, 2121, false},
		{"service-class-retired", "EK", diagnostics.CategoryError, 909, true},
		{"service-class-retired-warning", "EK", diagnostics.CategoryWarning, 909, false},
		{"control-class-warning", "EK", diagnostics.CategoryWarning, 2120, false},
		{"native-generator-signature", "", diagnostics.CategoryError, 1222, true},
		{"pipe-missing-topic", "EK", diagnostics.CategoryError, 2301, true},
		{"provide-expression", "EK", diagnostics.CategoryError, 1017, true},
		{"native-jsdoc-type", "", diagnostics.CategoryError, 8020, true},
		{"external-jsdoc-type-code-collision", "other", diagnostics.CategoryError, 8020, false},
		{"native-readonly-operator-warning", "", diagnostics.CategoryWarning, 1354, false},
		{"match-field-list", "EK", diagnostics.CategoryError, 707, true},
		{"native-leading-bang", "", diagnostics.CategoryError, 17020, true},
		{"native-leading-bang-warning", "", diagnostics.CategoryWarning, 17020, false},
		{"ek-leading-bang-code-collision", "EK", diagnostics.CategoryError, 17020, false},
		{"native-cover-initialized-name-warning", "", diagnostics.CategoryWarning, 1312, false},
		{"external-cover-initialized-name-code-collision", "other", diagnostics.CategoryError, 1312, false},
		{"ek-cover-initialized-name-code-collision", "EK", diagnostics.CategoryError, 1312, false},
		{"native-module-type-error", "", diagnostics.CategoryError, 1192, false},
		{"native-return-type-error", "", diagnostics.CategoryError, 1064, false},
		{"native-name-error", "", diagnostics.CategoryError, 2304, false},
		{"native-type-error", "", diagnostics.CategoryError, 2322, false},
		{"operand-error", "EK", diagnostics.CategoryError, 502, false},
		{"fiber-type-error", "EK", diagnostics.CategoryError, 1704, false},
		{"trailing-block-error", "EK", diagnostics.CategoryError, 1101, true},
		{"trailing-block-warning", "EK", diagnostics.CategoryWarning, 1101, false},
		{"native-with-statement", "", diagnostics.CategoryError, 1101, true},
		{"native-with-statement-warning", "", diagnostics.CategoryWarning, 1101, false},
		{"native-quoted-module-name", "", diagnostics.CategoryError, 1035, true},
		{"native-decorator-parentheses", "", diagnostics.CategoryError, 1497, true},
		{"native-decorator-position", "", diagnostics.CategoryError, 1206, true},
		{"native-for-of-type-annotation", "", diagnostics.CategoryError, 2483, true},
		{"native-type-predicate-position", "", diagnostics.CategoryError, 1228, true},
		{"ek-for-of-type-annotation-code-collision", "EK", diagnostics.CategoryError, 2483, false},
		{"foreign-with-statement-code-collision", "other", diagnostics.CategoryError, 1101, false},
		{"topic-outside-pipe-error", "EK", diagnostics.CategoryError, 2301, true},
		{"topic-outside-pipe-warning", "EK", diagnostics.CategoryWarning, 2301, false},
		{"native-topic-code-collision", "", diagnostics.CategoryError, 2301, false},
		{"provide-placement", "EK", diagnostics.CategoryError, 1201, true},
		{"for-concurrent-placement", "EK", diagnostics.CategoryError, 1902, true},
		{"for-try-placement", "EK", diagnostics.CategoryError, 2001, true},
		{"interruption-placement", "EK", diagnostics.CategoryError, 2201, true},
		{"provide-line-recovery", "EK", diagnostics.CategoryError, 1202, true},
		{"match-arm-semicolon", "EK", diagnostics.CategoryError, 701, true},
		{"match-early-error", "EK", diagnostics.CategoryError, 707, true},
		{"match-early-error-warning", "EK", diagnostics.CategoryWarning, 707, false},
		{"native-provide-code-collision", "", diagnostics.CategoryError, 1201, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := ast.NewExternalDiagnostic(nil, core.TextRange{}, tc.source, tc.category, tc.code, tc.name)
			if got := grammarAdmissionSyntaxDiagnostic(d); got != tc.want {
				t.Fatalf("syntax rejection = %v; want %v", got, tc.want)
			}
		})
	}
}

// The or-binding-reserved-name family is exactly a strict-reserved pattern
// binding with or or not in the same pattern; and keeps TS1214, so it stays
// outside the family, as do ordinary names.
func TestGrammarAdmissionOrBindingReservedNameForm(t *testing.T) {
	for source, want := range map[string]bool{
		"const b = x is [let let or a];":                                    true,
		"const b = x is [ let yield or a ] ;":                               true,
		"const b = x is let let or a;":                                      true,
		"const b = x is not let let;":                                       true,
		"const b = x is not [let interface];":                               true,
		"const b = x is { k: let static or a };":                            true,
		"const x = match (v) { when let let or 1: 1; default: 0; };":        true,
		"const b = x is [let let and a];":                                   false,
		"const b = x is [let let];":                                         false,
		"const b = x is [let a or b];":                                      false,
		"const b = x is [a or b]; const let_ = 1;":                          false,
		"const x = match (v) { when let a or 1: 1; default: let static; };": false,
	} {
		if got := grammarOrBindingReservedName(grammarLexSource(source)); got != want {
			t.Errorf("%s: or-binding-reserved-name = %v, want %v", source, got, want)
		}
	}
}

// The is-operand-precedence family is a tighter-binding operator after an
// is pattern at its own depth; relational, logical and pipe operators after
// it, and signs inside the pattern, are derivable and stay outside it.
func TestGrammarAdmissionIsOperandPrecedenceForm(t *testing.T) {
	for source, want := range map[string]bool{
		"const b = x is 1 + 1;":                true,
		"const b = x is 1 * 2;":                true,
		"const b = x is a << 2;":               true,
		"const b = x is a >> 2;":               true,
		"const n = 1 |> % is 1 + 1 |> % * 2 ;": true,
		"const b = f(x is [1] - 1);":           true,
		"const b = x is 1;":                    false,
		"const b = x is -1;":                   false,
		"const b = x is < 5;":                  false,
		"const b = x is 1 < 2;":                false,
		"const b = x is 1 && y + 1;":           false,
		"const b = x is [1 + 1];":              false,
		"const b = (x is 1) + 1;":              false,
		"const n = 1 |> % is 1 |> % * 2;":      false,
		"const b = x is 1 ? y + 1 : z - 1;":    false,
	} {
		if got := grammarIsOperandPrecedence(grammarLexSource(source)); got != want {
			t.Errorf("%s: is-operand-precedence = %v, want %v", source, got, want)
		}
	}
}

// An effect that starts no Effect form is an identifier: a try beside it in
// a plain generator is still the try-in-generator family, while each Effect
// form keeps its body out of plain code.
func TestGrammarAdmissionEffectIdentifierStaysPlain(t *testing.T) {
	for source, want := range map[string]string{
		"function * g ( ) { effect % try 1 ; }":                      "admission:try-in-generator",
		"function* g() { effect + try 1; }":                          "admission:try-in-generator",
		"function* g() { effect\n{ try 1; } }":                       "admission:try-in-generator",
		"function* g() { const p = effect { return try 1; }; }":      "",
		"function* g() { const f = effect (p) => try p; }":           "",
		"function* g() { const f = effect p => try p; }":             "",
		"function* g() { const f = effect function () { try 1; }; }": "",
	} {
		if got := grammarAdmissionForm(source); got != want {
			t.Errorf("%q: form %q, want %q", source, got, want)
		}
	}
}

// grammarThrowCommaWarning reports a throw expression whose unary operand is
// followed directly by a comma: an array element, call argument or object
// property such as [throw e, 1]. This identifies the historical migration
// neighborhood; the current parser rejects it under VIP-41.
func grammarThrowCommaWarning(ts []grammarToken) bool {
	for i, tok := range ts {
		if tok.kind != 'w' || tok.text != "throw" || i == 0 {
			continue
		}
		if !grammarThrowExpressionPosition(ts[i-1]) {
			continue // a ThrowStatement takes an Expression, commas included
		}
		depth, first := 0, true
	operand:
		for _, next := range ts[i+1:] {
			switch {
			case next.text == "(" || next.text == "[" || next.text == "{":
				depth++
			case next.text == ")" || next.text == "]" || next.text == "}":
				if depth == 0 {
					break operand
				}
				depth--
			case depth > 0:
			case next.text == ",":
				return !first
			case next.kind != 'p', next.text == "." || next.text == "?." || next.text == "!":
			case first && (next.text == "-" || next.text == "+" || next.text == "~"):
			default:
				break operand
			}
			first = false
		}
	}
	return false
}

// grammarThrowExpressionPosition reports whether a throw after prev is a
// throw expression: after an operator or an opening punctuator, or after a
// word that takes an operand, as in [join throw e, 1]. After ; { } ) ] or any
// other word it starts a ThrowStatement: no object literal starts with throw.
func grammarThrowExpressionPosition(prev grammarToken) bool {
	if prev.kind == 'p' {
		switch prev.text {
		case ")", "]", "{", "}", ";":
			return false
		}
		return true
	}
	if prev.kind != 'w' {
		return false
	}
	switch prev.text {
	case "return", "join", "fork", "try", "await", "typeof", "void", "delete", "yield", "in", "instanceof", "case":
		return true
	}
	return false
}

// grammarMutableMemberMarker reports a `mutable` word that opens a type
// member: the first token of a member (after "{", ";", "," or a line break)
// followed on the same line by a member name, a computed key or a private
// name, as Parser.parseVibeLangMutable reads it. A property named mutable
// (`{ mutable: 1 }`) or a binding (`const mutable = 1`) is not one.
func grammarMutableMemberMarker(ts []grammarToken) bool {
	for i, tok := range ts {
		if tok.kind != 'w' || tok.text != "mutable" || i+1 >= len(ts) {
			continue
		}
		if i > 0 && !tok.nl && ts[i-1].text != "{" && ts[i-1].text != ";" && ts[i-1].text != "," {
			continue
		}
		next := ts[i+1]
		if next.nl {
			continue
		}
		switch {
		case next.kind == 'w' || next.kind == 's' || next.kind == 'n' || next.text == "[" || next.text == "#":
			return true
		}
	}
	return false
}

// grammarAmbientCustomDeclaration reports `declare` followed on its line by
// a custom declaration word: error, schema (schema error included), data or
// service. The chapters reject the explicit ambient form statically
// (EK1307, EK1506, EK1607); Appendix A's DeclareDeclaration lists only
// TypeScript's declarations.
func grammarAmbientCustomDeclaration(ts []grammarToken) bool {
	for i, tok := range ts {
		if tok.kind != 'w' || tok.text != "declare" || i+2 >= len(ts) || ts[i+1].nl {
			continue
		}
		switch ts[i+1].text {
		case "error", "schema", "data", "service":
			if ts[i+2].kind == 'w' && !ts[i+2].nl {
				return true
			}
		}
	}
	return false
}

// grammarPatternSuperElement reports `when super [`: the pinned draft's
// PatternMatchingMemberExpression has `super . IdentifierName` only.
func grammarPatternSuperElement(ts []grammarToken) bool {
	for i := 0; i+2 < len(ts); i++ {
		if ts[i].text == "when" && ts[i+1].text == "super" && ts[i+2].text == "[" {
			return true
		}
	}
	return false
}

// grammarPatternNameObject reports a `when` arm whose pattern is a member
// chain (a name, `this` or `super`, with `.` members) directly followed by
// `{`: a class pattern written as a name and an object pattern, which the
// pinned draft does not define (MemberExpressionPattern is a chain or an
// extractor call; ObjectPattern stands alone). `when { … }` and
// `when Name({ … })` are not this form.
func grammarPatternNameObject(ts []grammarToken) bool {
	for i, tok := range ts {
		if tok.text != "when" || i+1 >= len(ts) {
			continue
		}
		j := i + 1
		if ts[j].kind != 'w' || ts[j].text == "{" {
			continue
		}
		j++
		for j+1 < len(ts) && ts[j].text == "." && ts[j+1].kind == 'w' {
			j += 2
		}
		if j < len(ts) && ts[j].text == "{" {
			return true
		}
	}
	return false
}
