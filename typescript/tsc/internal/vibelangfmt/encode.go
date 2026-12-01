// Package vibelangfmt formats .vibe and .vibex files with a TypeScript formatter.
//
// A .vibe file is TypeScript plus VibeLang's forms (D276). Format
// writes the file as TypeScript that keeps every VibeLang form's shape, has
// the TypeScript formatter format it, and writes the result back as VibeLang,
// so a .vibe file follows exactly the style its .ts neighbors follow.
//
// The TypeScript form of each VibeLang form is chosen so that the formatter
// lays it out as the form should look:
//
//	A!E!R, mutable x, try, %, a pattern    an identifier of the same width
//	f(args) { ... }, do { ... }, fork { }  f(args)(($v) => { ... })
//	effect { ... }                         $v(($v) => { ... })
//	effect function f(), effect m()        async function f(), async m()
//	effect f(), async f()                  async function f()
//	match (x) { when P: v; default: w; }   ({ $v1: x, $v2: v, default: w })
//	x catch y                              x.$v3(y)
//	x |> f(%)                              x || f($v4)
//	fork x, join x, throw x, await.all x   void x
//	x is P                                 x >= $v5
//	provide X { }, uninterruptible { }     $v6: { }
//	error E { f: T }, schema S { f: T }    type $v7 = { f: T }
//	schema S = T                           type $v7 = T
//	data D { A; B { f: T } }               type $v7 = { A; B: { f: T } }
//	service S { m(): A!E }                 class $v8 { m(): $v9 }
//	service S: T, service S: T { static }  class $v8 {}, class $v8 { static }
//	for concurrent(n) (const x of xs)      for (const x of xs)
//	finally (exit) { }                     finally { }
//	try { } handle A.b(x) { } catch (e) { } try { } catch ($v10) { } $v11: { }
//	module text { ... }                    module text { ... }, the body formatted first
//	from text, import text                 from "./$vtext", import "./$vtext"
//
// $v stands for a prefix the file does not contain. Identifiers carry an
// index into a table of the text they stand for; the void, ||, for, and
// finally tokens are matched by their order, which a formatter keeps.
// A module declaration's body is TypeScript and holds no VibeLang forms;
// Format formats it as a .ts file of its own first (modules.go). Format
// checks that the result parses to the same program as the source, module
// bodies included, so a formatter that moves a token it should not fails the
// file instead of changing it.
package vibelangfmt

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// placeholderKind says what a placeholder identifier stands for, and so how
// decoding finds the tokens around it.
type placeholderKind int

const (
	placeholderText                 placeholderKind = iota // the identifier is the text
	placeholderComparisonType                              // parenthesized type before a comparison
	placeholderIsPattern                                   // a pattern; the >= before it is is
	placeholderMatchHead                                   // the property that holds a match's subject
	placeholderMatchArm                                    // when and a pattern, as an arm's property name
	placeholderBlockHead                                   // a label for a block statement's header
	placeholderClauseHead                                  // a label for a try clause after the first
	placeholderHandleHead                                  // a catch variable for a handle clause
	placeholderTypeHead                                    // a type alias name for an error or schema header
	placeholderClassHead                                   // a class name for a service or control header
	placeholderCatch                                       // a method name for catch
	placeholderMutableIndex                                // [ and the key name after mutable
	placeholderModuleName                                  // a temporary name for a recovered unnamed module
	placeholderGenericComma                                // a temporary second arrow type parameter
	placeholderEmptyClassElement                           // a JSDoc-owning empty class element
	placeholderEmptyStatement                              // a JSDoc-owning empty statement
	placeholderDocumentedExpression                        // an expression whose JSDoc an ASI guard would take
	placeholderDocumentedGroup                             // parentheses that keep an identifier apart from JSDoc
	placeholderClassMemberSeparator                        // a temporary method standing for a service comma
)

type placeholder struct {
	kind placeholderKind
	// text is the source text the placeholder stands for.
	text string
	// indent is the indentation of the source line where text starts, so
	// text that spans lines can be indented as its new line is.
	indent string
	// parenthesized marks a catch whose left side the encoding parenthesized
	// for the property access it projects to; decoding removes them.
	parenthesized bool
	// doExpression identifies a call projection of a do expression.
	doExpression bool
	// doStatement marks a do expression at the start of an expression statement.
	// Its call projection must not lose the grouping the restored keyword needs.
	doStatement bool
	// doWholeStatement retains parentheses around the entire source expression.
	doWholeStatement bool
	// doAfterSemicolon marks a do statement whose previous statement ends with
	// a semicolon. A formatter that drops it lets the restored ( continue that
	// statement, so decoding writes it back.
	doAfterSemicolon bool
	// noBody marks an error declaration written without fields or, for one
	// written as a class, without a body, and a service of any shape (D281)
	// written without a body.
	noBody bool
	// alias marks a schema alias, schema Name = Type (D280), whose = and type
	// the type alias keeps as written.
	alias bool
	// typeSeparator marks a separator added only to the projected alias.
	typeSeparator bool
	// data marks a data declaration (D307), whose variants with fields the
	// type literal writes with a colon before the fields.
	data bool
	// taggedCatch marks a VIP-75 `e catch { when ... }` expression.
	taggedCatch bool
	// trailingSemi records whether the last arm of a tagged catch ended with `;`.
	trailingSemi bool
	// commaArms marks tagged catch arms whose comma expression was parenthesized
	// so the TypeScript formatter can parse them as object-literal values.
	commaArms map[int]bool
	// bodyKinds records the source bodies of an is condition before lowering.
	bodyKinds []ast.Kind
	// nested marks a placeholder whose edit an opaque edit swallowed, such as
	// an Effect type in the shape of service Format: (s: string) => string!!:
	// the enclosing placeholder keeps its text, so decoding never sees it.
	nested bool
}

// edit replaces source[pos:end] with text. An edit with pos == end inserts.
type edit struct {
	pos, end int
	text     string
	// order sorts edits that start at the same position: insertions before
	// replacements, and among insertions the outer form's first.
	order int
	// opaque marks an edit whose replaced text is kept in a placeholder, so
	// comments in it survive and forms inside it are not edited.
	opaque bool
	// token is the void or || token the edit writes at the start of text,
	// or the for or finally keyword at keyword whose following text the edit
	// removes, and stands is what the token stands for or the removed text.
	token   string
	keyword int
	stands  string
	// seq is the order the edit was made in: an inner form's edits come
	// before its enclosing form's.
	seq int
}

// encoding is a .vibe file written as TypeScript, with what decoding needs.
type encoding struct {
	jsxText      []jsxTextLayout
	scriptKind   core.ScriptKind
	source       string
	text         string
	sentinel     string
	placeholders []placeholder
	// voids, pipes, fors, and finallys hold one entry for each void
	// expression, || operator, for statement, and finally clause of text, in
	// order: the word a void stands for (empty for a void of the source),
	// what a || stands for (empty for a || of the source; |> for a pipe,
	// followed by L and R when the encoding parenthesized its left side or
	// its body), and the text to insert after a for or finally keyword.
	voids []string
	// wrappedVoids holds, for each entry of voids, whether the encoding's own
	// text parenthesizes that void expression alone, as (try x) does.
	wrappedVoids []bool
	pipes        []string
	fors         []string
	finallys     []string
	// asyncs holds one entry for each async modifier of text, in order:
	// effect for one that stands for effect (VIP-1), empty for one of the
	// source.
	asyncs []string
	// functions holds one entry for each function keyword of a function
	// declaration of text, in order: non-empty for one the encoding wrote
	// before a shorthand declaration's name, empty for one of the source.
	functions []string
	// fieldCommas records payload separators by property order, so decoding
	// keeps the source comma even when TypeScript formatting removes semicolons.
	fieldCommas []string
	// modules are the file's module bodies, and references the number of
	// identifier module specifiers text writes as strings.
	modules     []moduleBody
	references  int
	returnTypes []returnTypeShape
	labels      []labelBody
}

// sentinels are the prefixes placeholders may take; a file uses the first one
// its text does not contain.
var sentinels = []string{"$v", "$w", "$x", "$y", "$z", "$vl", "$vibe", "$vibelang"}

// typeScriptOptions are the options the TypeScript forms are parsed with.
var typeScriptOptions = ast.SourceFileParseOptions{FileName: "/vibelang-format.ts", PathKey: "/vibelang-format.ts"}

// vibeOptions are the options a .vibe file is parsed with. Only the
// extension matters to the parser.
var vibeOptions = ast.SourceFileParseOptions{FileName: "/vibelang-format.vibe", PathKey: "/vibelang-format.vibe"}

// sourceOptions selects JSX independently of the VibeLang dialect (VIP-39).
// Keep synthetic VibeLang names: callers historically supplied names for errors.
func sourceOptions(fileName string) ast.SourceFileParseOptions {
	if strings.HasSuffix(fileName, ".vibex") || strings.HasSuffix(fileName, ".tsx") {
		return ast.SourceFileParseOptions{FileName: "/vibelang-format.vibex", PathKey: "/vibelang-format.vibex"}
	}
	return vibeOptions
}

func projectionOptions(kind core.ScriptKind) ast.SourceFileParseOptions {
	if kind == core.ScriptKindTSX {
		return ast.SourceFileParseOptions{FileName: "/vibelang-format.tsx", PathKey: "/vibelang-format.tsx"}
	}
	return typeScriptOptions
}

// encoder builds an encoding.
type encoder struct {
	file     *ast.SourceFile
	source   string
	sentinel string
	edits    []edit
	holders  []placeholder
	// modules and references are those of the encoding.
	modules    []moduleBody
	references int
}

// encode writes source, a .vibe file, as TypeScript.
func encode(fileName, source string) (*encoding, error) {
	file, forms := parser.ParseVibeLangSyntax(sourceOptions(fileName), source)
	if diagnostics := file.Diagnostics(); len(diagnostics) != 0 {
		return nil, syntaxError(source, diagnostics[0])
	}
	if err := missingSeparator(file, source); err != nil {
		return nil, err
	}
	if err := checkModules(file, source); err != nil {
		return nil, err
	}
	if err := checkServiceCallSignatures(file, source); err != nil {
		return nil, err
	}
	if err := checkMatchArmSeparators(file, source); err != nil {
		return nil, err
	}
	sentinel := ""
	for _, candidate := range sentinels {
		if !strings.Contains(source, candidate) {
			sentinel = candidate
			break
		}
	}
	if sentinel == "" {
		return nil, fmt.Errorf("vibelang format: the file contains every placeholder prefix (%s)", strings.Join(sentinels, ", "))
	}
	e := &encoder{file: file, source: source, sentinel: sentinel}
	e.keepJSDocExpressions()
	e.keepJSDocEmptyStatements()
	e.keepJSDocEmptyClassElements()
	forms = uniqueForms(forms)
	for _, form := range forms {
		if err := e.form(form); err != nil {
			return nil, err
		}
	}
	e.protectComputedFieldKeys()
	if err := e.clauses(forms); err != nil {
		return nil, err
	}
	e.normalizeErrorFieldCommas()
	e.encodeTSXArrows()
	return e.finish()
}

// normalizeErrorFieldCommas adapts payload commas to TypeScript separators.
// Decoding restores each recorded comma, preserving diagnostics as well as
// commas in method bodies and tuple types.
func (e *encoder) normalizeErrorFieldCommas() {
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Kind == ast.KindSemicolonClassElement &&
			node.Flags&ast.NodeFlagsVibeLang != 0 &&
			node.Flags&ast.NodeFlagsHasJSDoc == 0 {
			start := scanner.SkipTrivia(e.source, node.Pos())
			if e.source[start:node.End()] == "," {
				// Declaration projections may already replace this separator
				// with a placeholder that preserves its adjacent comments.
				// Do not also encode that byte as a separate field token.
				if slices.ContainsFunc(e.edits, func(ed edit) bool {
					return ed.pos <= start && node.End() <= ed.end
				}) {
					return false
				}
				e.add(edit{pos: start, end: node.End(), text: ";", token: "fieldComma", stands: ","})
			}
		}
		return node.ForEachChild(visit)
	}
	e.file.AsNode().ForEachChild(visit)
}

// missingSeparator refuses a file with two members of an error, schema
// error, service or control body on one line and no separator between them
// (EK1306, EK0908; decided detail 241). The parser reads the gap as an empty
// member of no width flagged NodeFlagsVibeLang (parser/vibelang_errors.go)
// instead of reporting a syntax error; inserting the separator is the
// diagnostic's quick fix, never formatting's.
func missingSeparator(file *ast.SourceFile, source string) error {
	var gap *ast.Node
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if ast.IsSemicolonClassElement(node) && node.Flags&ast.NodeFlagsVibeLang != 0 && node.Pos() == node.End() {
			gap = node
			return true
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
	if gap == nil {
		return nil
	}
	line, column := lineColumn(source, scanner.SkipTrivia(source, gap.Pos()))
	return fmt.Errorf("vibelang format: %d:%d: two members need a separator: write ; or a line break before this one", line, column)
}

// keepJSDocExpressions prevents an ASI guard from taking an expression's
// documentation. A temporary call starts with an identifier, so no guard
// is needed. Its argument still formats; decode removes only the call, preserving
// the written expression grouping and its JSDoc attachment.
func (e *encoder) keepJSDocExpressions() {
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Kind == ast.KindExpressionStatement {
			documented := false
			var factory ast.NodeFactory
			for comment := range scanner.GetLeadingCommentRanges(&factory, e.source, node.Pos()) {
				if strings.HasPrefix(e.source[comment.Pos():comment.End()], "/**") {
					documented = true
				}
			}
			start := scanner.SkipTrivia(e.source, node.Pos())
			if documented && start < len(e.source) && (e.source[start] == '(' || e.source[start] == '[') {
				var protect func(*ast.Node) bool
				protect = func(inner *ast.Node) bool {
					if ast.IsFunctionLike(inner) {
						return false
					}
					if inner.Kind == ast.KindParenthesizedExpression && inner.Expression().Kind == ast.KindIdentifier {
						at := scanner.SkipTrivia(e.source, inner.Pos())
						if strings.TrimSpace(e.source[at+1:inner.End()-1]) == inner.Expression().Text() {
							marker := e.hold(placeholderDocumentedGroup, "", at, 0)
							e.add(edit{pos: inner.End() - 1, end: inner.End() - 1, text: " as " + marker})
						}
					}
					return inner.ForEachChild(protect)
				}
				protect(node.Expression())
				name := e.hold(placeholderDocumentedExpression, "", start, 0)
				prefix, suffix := name+"(", ")"
				expression := node.Expression()
				if expression.Kind == ast.KindBinaryExpression && expression.AsBinaryExpression().OperatorToken.Kind == ast.KindCommaToken {
					prefix, suffix = name+"((", "))"
					e.holders[len(e.holders)-1].parenthesized = true
				}
				e.add(edit{pos: start, end: start, text: prefix})
				end := expression.End()
				e.add(edit{pos: end, end: end, text: suffix})
			}
		}
		return node.ForEachChild(visit)
	}
	e.file.AsNode().ForEachChild(visit)
}

// keepJSDocEmptyClassElements protects comment attachment. Removing such
// an element can move @internal or @throws onto the following member.
// A temporary property survives the TypeScript formatter; decode restores ;.
func (e *encoder) keepJSDocEmptyClassElements() {
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Kind == ast.KindSemicolonClassElement && node.Flags&ast.NodeFlagsHasJSDoc != 0 {
			start := scanner.SkipTrivia(e.source, node.Pos())
			name := e.hold(placeholderEmptyClassElement, ";", start, 0)
			e.add(edit{pos: start, end: node.End(), text: name + ";"})
		}
		return node.ForEachChild(visit)
	}
	e.file.AsNode().ForEachChild(visit)
}

// keepJSDocEmptyStatements retains the target of a standalone JSDoc
// comment. A label keeps a required empty body through formatting;
// decoding removes the label and leaves the original semicolon.
func (e *encoder) keepJSDocEmptyStatements() {
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Kind == ast.KindEmptyStatement && node.Flags&ast.NodeFlagsHasJSDoc != 0 {
			start := scanner.SkipTrivia(e.source, node.Pos())
			name := e.hold(placeholderEmptyStatement, "", start, 0)
			e.add(edit{pos: start, end: node.End(), text: name + ":;"})
		}
		return node.ForEachChild(visit)
	}
	e.file.AsNode().ForEachChild(visit)
}

// checkServiceCallSignatures refuses a service body's call signature, which
// parses so that the checker can report EK0902 but has no TypeScript class
// form to format.
func checkServiceCallSignatures(file *ast.SourceFile, source string) error {
	var found *ast.Node
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if ast.IsCallSignatureDeclaration(node) && node.Parent != nil && ast.IsClassLike(node.Parent) {
			found = node
			return true
		}
		return node.ForEachChild(visit)
	}
	if !file.AsNode().ForEachChild(visit) {
		return nil
	}
	line, column := lineColumn(source, scanner.SkipTrivia(source, found.Pos()))
	return fmt.Errorf("vibelang format: %d:%d: a call signature cannot be a service member (EK0902); declare a named method instead", line, column)
}

// checkMatchArmSeparators refuses a match arm without its ;. The parser keeps
// the arm so the checker can report EK0701, but printing supplies the missing
// separator, which would remove the error from the program.
func checkMatchArmSeparators(file *ast.SourceFile, source string) error {
	var found *ast.Node
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if ast.IsCallExpression(node) && node.Expression().Flags&ast.NodeFlagsVibeLangIntrinsic != 0 &&
			node.Expression().Text() == "$patternError" {
			if arguments := node.Arguments(); len(arguments) > 0 && arguments[0].Text() == "701" {
				found = node
				return true
			}
		}
		return node.ForEachChild(visit)
	}
	if !file.AsNode().ForEachChild(visit) {
		return nil
	}
	line, column := lineColumn(source, parser.VibeLangMatchSeparatorRange(found).Pos())
	return fmt.Errorf("vibelang format: %d:%d: each match arm ends in ;, the last one included (EK0701)", line, column)
}

// syntaxError reports a parse diagnostic with its line and column.
func syntaxError(source string, diagnostic *ast.Diagnostic) error {
	line, column := lineColumn(source, diagnostic.Pos())
	return fmt.Errorf("vibelang format: %d:%d: %s", line, column, diagnostic.String())
}

// sourceLine returns the line of text that holds pos.
func sourceLine(text string, pos int) string {
	pos = min(max(pos, 0), len(text))
	start := strings.LastIndexByte(text[:pos], '\n') + 1
	end := strings.IndexByte(text[pos:], '\n')
	if end < 0 {
		return text[start:]
	}
	return text[start : pos+end]
}

// lineColumn returns the one-based line and column of pos.
func lineColumn(text string, pos int) (int, int) {
	pos = min(max(pos, 0), len(text))
	line := strings.Count(text[:pos], "\n") + 1
	column := pos - strings.LastIndex(text[:pos], "\n")
	return line, column
}

// uniqueForms drops forms recorded twice, which a statement the parser
// reparses records. A form is its kind, name, range, and word, since a module
// specifier records only its word.
func uniqueForms(forms []parser.VibeSyntax) []parser.VibeSyntax {
	type key struct {
		kind     parser.VibeSyntaxKind
		pos, end int
		word     int
		name     string
	}
	seen := map[key]bool{}
	var unique []parser.VibeSyntax
	for _, form := range forms {
		k := key{form.Kind, form.Range.Pos(), form.Range.End(), form.Word.Pos(), form.Name}
		if !seen[k] {
			seen[k] = true
			unique = append(unique, form)
		}
	}
	return unique
}

func (e *encoder) text(r core.TextRange) string { return e.source[r.Pos():r.End()] }

// hold adds a placeholder for text standing at pos, and returns its name,
// padded with underscores to width.
func (e *encoder) hold(kind placeholderKind, text string, pos int, width int) string {
	e.holders = append(e.holders, placeholder{kind: kind, text: text, indent: lineIndent(e.source, pos)})
	name := e.sentinel + strconv.Itoa(len(e.holders)-1)
	if width > len(name) {
		name += strings.Repeat("_", width-len(name))
	}
	return name
}

// firstLineWidth is the width of text's first line.
func firstLineWidth(text string) int {
	if i := strings.IndexByte(text, '\n'); i >= 0 {
		return len(strings.TrimRight(text[:i], " \t\r"))
	}
	return len(text)
}

// lineIndent returns the spaces and tabs that start the line holding pos.
func lineIndent(text string, pos int) string {
	start := strings.LastIndexByte(text[:pos], '\n') + 1
	end := start
	for end < len(text) && (text[end] == ' ' || text[end] == '\t') {
		end++
	}
	return text[start:end]
}

// parenthesized returns r, a contract's range, with the parentheses written
// right around it, which its placeholder then keeps as written. A contract
// alone in parentheses would otherwise become ($v1), which TypeScript reads
// as a parameter list before =>: in (ok): (void!never!never) | (never!E!never)
// => …, the return type ($v1) | ($v2) => … does not parse.
func (e *encoder) parenthesized(r core.TextRange) core.TextRange {
	for r.Pos() > 0 && r.End() < len(e.source) && e.source[r.Pos()-1] == '(' && e.source[r.End()] == ')' {
		r = core.NewTextRange(r.Pos()-1, r.End()+1)
	}
	return r
}

// opaque replaces r with a placeholder of kind for its text.
func (e *encoder) opaque(kind placeholderKind, r core.TextRange, prefix, suffix string, width int) {
	text := e.text(r)
	name := e.hold(kind, text, r.Pos(), width)
	e.add(edit{pos: r.Pos(), end: r.End(), text: prefix + name + suffix, opaque: true})
}

// add adds an edit.
func (e *encoder) add(ed edit) {
	ed.seq = len(e.edits)
	e.edits = append(e.edits, ed)
}

// replace adds an edit that writes text over r, whose source text holds only
// the form's own tokens.
func (e *encoder) replace(pos, end int, text string) {
	e.add(edit{pos: pos, end: end, text: text})
}

// insert adds an insertion at pos. Insertions at one position go in order;
// among those with the same negative order, which open parentheses, the
// enclosing form's goes first, and otherwise the inner form's.
func (e *encoder) insert(pos int, text string, order int) {
	e.add(edit{pos: pos, end: pos, text: text, order: order})
}

// form adds the edits that write one recorded form as TypeScript.
func (e *encoder) form(form parser.VibeSyntax) error {
	block := "((" + e.sentinel + ") => {"
	switch form.Kind {
	case parser.VibeSyntaxEffectType, parser.VibeSyntaxTopic:
		r := form.Range
		if form.Kind == parser.VibeSyntaxEffectType {
			r = e.parenthesized(r)
			// A bare placeholder identifier would absorb a following comparison
			// as a native type argument list. Close the projected type explicitly.
			next := scanner.SkipTrivia(e.source, r.End())
			if next < len(e.source) && e.source[next] == '<' {
				var assertion *ast.Node
				var visit func(*ast.Node) bool
				visit = func(node *ast.Node) bool {
					if (node.Kind == ast.KindAsExpression || node.Kind == ast.KindSatisfiesExpression) && node.End() == r.End() {
						assertion = node
						return true
					}
					return node.ForEachChild(visit)
				}
				e.file.AsNode().ForEachChild(visit)
				if assertion != nil {
					e.insert(scanner.SkipTrivia(e.source, assertion.Pos()), "(", -1)
					e.opaque(placeholderComparisonType, r, "", ")", firstLineWidth(e.text(r)))
					break
				}
			}
		}
		e.opaque(placeholderText, r, "", "", firstLineWidth(e.text(r)))
	case parser.VibeSyntaxMutable:
		if form.Index {
			e.opaque(placeholderMutableIndex, form.Range, "[", "", firstLineWidth(e.text(form.Range))-1)
		} else {
			e.opaque(placeholderText, form.Range, "", "", firstLineWidth(e.text(form.Range)))
		}
	case parser.VibeSyntaxDeclaration:
		return e.declaration(form)
	case parser.VibeSyntaxBlockParam:
		e.replace(form.Head.End(), form.Open.End(), block)
		e.replace(form.Close.Pos(), form.Close.End(), "})")
	case parser.VibeSyntaxEffect:
		if form.Open.End() == 0 {
			// effect/ef before a function or method: async, which TypeScript allows
			// in each of effect's positions, matched by order. For VIP-82 `ef`/`ef*`
			// declarations, insert a virtual `function` keyword that decode removes.
			word := e.text(form.Word)
			if form.Name == "ef" || form.Name == "ef*" {
				e.add(edit{pos: form.Word.Pos(), end: form.Word.End(), text: "async ", token: "async", stands: word})
				e.add(edit{pos: form.Word.End(), end: form.Word.End(), text: "function", token: "function", stands: form.Name})
				break
			}
			e.add(edit{pos: form.Word.Pos(), end: form.Word.End(), text: "async", token: "async", stands: word})
			break
		}
		e.expressionBlock(form, block)
	case parser.VibeSyntaxSpec:
		// spec before a function (VIP-43): async, which TypeScript allows
		// where spec stands, matched by order as for effect.
		e.add(edit{pos: form.Word.Pos(), end: form.Word.End(), text: "async", token: "async", stands: e.text(form.Word)})
	case parser.VibeSyntaxShorthand:
		e.add(edit{pos: form.Word.Pos(), end: form.Word.Pos(), text: "function ", token: "function", stands: "shorthand"})
	case parser.VibeSyntaxDo, parser.VibeSyntaxForkBlock:
		e.expressionBlock(form, block)
	case parser.VibeSyntaxPrefix:
		text := "void"
		// A named owner's closing parenthesis can touch its operand. Keep
		// the projected keyword separate from an identifier or number.
		if end := form.Word.End(); end < len(e.source) && (isIdentifierByte(e.source[end]) || e.source[end] == '\\') {
			text += " "
		}
		e.add(edit{pos: form.Word.Pos(), end: form.Word.End(), text: text, token: "void", stands: e.text(form.Word)})
	case parser.VibeSyntaxCatch:
		return e.catch(form)
	case parser.VibeSyntaxPipe:
		stands := "|>"
		if e.parenthesizeNullish(form.Left) {
			stands += "L"
		}
		if e.parenthesizeNullish(form.Right) {
			stands += "R"
		}
		e.add(edit{pos: form.Word.Pos(), end: form.Word.End(), text: "||", token: "||", stands: stands})
	case parser.VibeSyntaxIs:
		// Use a relational operator permitted in a classic for initializer.
		// "in" has the right precedence but NoIn makes it a for-in head.
		// >= has the same precedence and two-character width as is.
		e.replace(form.Word.Pos(), form.Word.End(), ">=")
		e.opaque(placeholderIsPattern, form.Right, "", "", firstLineWidth(e.text(form.Right)))
	case parser.VibeSyntaxMatch:
		return e.match(form)
	case parser.VibeSyntaxBlockStatement:
		e.opaque(placeholderBlockHead, form.Head, "", ":", firstLineWidth(e.text(form.Head))-1)
	case parser.VibeSyntaxForConcurrent, parser.VibeSyntaxForTry:
		// The head keeps the comments that follow it: decoding puts the head back
		// before the loop's ( and after any comments there, so a comment left in
		// the TypeScript text would move in front of concurrent or try (D372).
		end := scanner.SkipTrivia(e.source, form.Head.End())
		// The saved head already contains nested prefixes; do not encode them twice.
		e.add(edit{pos: form.Head.Pos(), end: end, opaque: true, token: "for", keyword: form.Word.Pos(), stands: e.source[form.Head.Pos():end]})
	case parser.VibeSyntaxStatement, parser.VibeSyntaxSchemaRefinement:
		// A VIP-77 brand or where clause is kept as written: the type it
		// refines stands as one identifier of the same width.
		e.opaque(placeholderText, form.Range, "", "", firstLineWidth(e.text(form.Range)))
	case parser.VibeSyntaxClause:
		// Written with the try statement's other clauses (clauses).
	case parser.VibeSyntaxModule:
		// Supply only the projection's missing name. Decoding restores the
		// empty identifier, so formatting retains EK4003 rather than repairing it.
		if form.Name == "" {
			e.opaque(placeholderModuleName, core.NewTextRange(form.Open.Pos(), form.Open.Pos()), " ", "", 0)
		}
		// TypeScript syntax too; the body is TypeScript (modules.go).
		e.modules = append(e.modules, moduleBody{name: form.Name, body: core.NewTextRange(form.Open.End(), form.Close.Pos()), kind: core.GetScriptKindFromFileName(e.file.FileName())})
	case parser.VibeSyntaxModuleReference:
		e.replace(form.Word.Pos(), form.Word.End(), moduleSpecifierString(e.sentinel, e.text(form.Word)))
		e.references++
	default:
		return fmt.Errorf("vibelang format: no TypeScript form for VibeLang syntax kind %d", form.Kind)
	}
	return nil
}

// declaration writes error and schema as a type alias, a schema alias as the
// type alias it is written as, service and control as a class, and layer as
// a placeholder statement. An error written with a class's features (D278)
// is a class too, given an empty body when it has none: error Timeout
// extends AppError.
func (e *encoder) declaration(form parser.VibeSyntax) error {
	head := declarationKeywordSpacing(e.text(form.Head))
	if form.Class {
		e.classMemberSeparators(form)
		// A constructor payload is a field, but TypeScript's class parser
		// reserves its unquoted name for constructor methods. Preserve the
		// source name through an ordinary identifier while formatting.
		for _, name := range form.FieldNames {
			e.opaque(placeholderText, name, "", "", firstLineWidth(e.text(name)))
		}
		name := e.hold(placeholderClassHead, head, form.Head.Pos(), firstLineWidth(head)-len("class "))
		e.add(edit{pos: form.Head.Pos(), end: form.Head.End(), text: "class " + name, opaque: true})
		if form.Open.Pos() == form.Open.End() {
			e.holders[len(e.holders)-1].noBody = true
			e.insert(form.Range.End(), " {}", 0)
		}
		return nil
	}
	switch form.Name {
	case "error", "schema", "schema error":
		name := e.hold(placeholderTypeHead, head, form.Head.Pos(), firstLineWidth(head)-len("type  ="))
		e.add(edit{pos: form.Head.Pos(), end: form.Head.End(), text: "type " + name, opaque: true})
		if form.Open.Pos() == form.Open.End() {
			e.holders[len(e.holders)-1].noBody = true
			e.insert(form.Range.End(), " = {}", 0)
		} else {
			e.typeBody(form)
		}
	case parser.VibeSyntaxData, parser.VibeSyntaxSchemaData:
		// data D { A; B { f: T } } is type $v = { A; B: { f: T } }: a variant
		// is a property, and its fields, if any, its type.
		name := e.hold(placeholderTypeHead, head, form.Head.Pos(), firstLineWidth(head)-len("type  ="))
		e.holders[len(e.holders)-1].data = true
		e.add(edit{pos: form.Head.Pos(), end: form.Head.End(), text: "type " + name, opaque: true})
		if form.Open.Pos() == form.Open.End() {
			e.holders[len(e.holders)-1].noBody = true
			e.insert(form.Range.End(), " = {}", 0)
		} else {
			e.typeBody(form)
		}
		for _, variant := range form.Variants {
			if variant.Open.Pos() != variant.Open.End() {
				e.insert(variant.Name.End(), ":", 0)
			}
		}
	case parser.VibeSyntaxSchemaAlias:
		// schema Code = "a" | "b" is type $v = "a" | "b": only the head changes.
		name := e.hold(placeholderTypeHead, head, form.Head.Pos(), firstLineWidth(head)-len("type "))
		e.holders[len(e.holders)-1].alias = true
		e.add(edit{pos: form.Head.Pos(), end: form.Head.End(), text: "type " + name, opaque: true})
	case "service", "control":
		if form.Name == "service" {
			e.classMemberSeparators(form)
			for _, name := range form.FieldNames {
				e.opaque(placeholderText, name, "", "", firstLineWidth(e.text(name)))
			}
		}
		// The head of service Prefix: string runs through the shape (D281),
		// which the placeholder keeps as written, with one space after the colon.
		head = declarationKeywordSpacing(e.shapeHead(form, head))
		name := e.hold(placeholderClassHead, head, form.Head.Pos(), firstLineWidth(head)-len("class "))
		e.add(edit{pos: form.Head.Pos(), end: form.Head.End(), text: "class " + name, opaque: true})
		if form.Open.Pos() == form.Open.End() {
			// service Prefix: string, written without a body.
			e.holders[len(e.holders)-1].noBody = true
			e.insert(form.Range.End(), " {}", 0)
		}
	case parser.VibeSyntaxTask, parser.VibeSyntaxWorkflow:
		// task T { … } and workflow W { … } are a class: an effect call
		// method and static readonly members (VIP-55).
		name := e.hold(placeholderClassHead, head, form.Head.Pos(), firstLineWidth(head)-len("class "))
		e.add(edit{pos: form.Head.Pos(), end: form.Head.End(), text: "class " + name, opaque: true})
	default:
		text := declarationKeywordSpacing(e.text(form.Range))
		name := e.hold(placeholderText, text, form.Range.Pos(), firstLineWidth(text))
		e.add(edit{pos: form.Range.Pos(), end: form.Range.End(), text: name, opaque: true})
	}
	return nil
}

// classMemberSeparators projects contract and payload commas to
// temporary class members before handing the source to a TypeScript formatter. Only the
// outer member separators change: commas inside types and expressions stay.
func (e *encoder) classMemberSeparators(form parser.VibeSyntax) {
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if ast.IsClassLike(node) && node.Name() != nil && node.Name().Pos() >= form.Head.Pos() && node.Name().End() <= form.Head.End() {
			seen := map[int]bool{} // a property comma is also an empty class element
			for _, member := range node.Members() {
				end := member.End()
				pos := end - 1
				if pos < 0 || pos >= len(e.source) || e.source[pos] != ',' {
					pos = scanner.SkipTrivia(e.source, end)
				}
				if pos >= 0 && pos < len(e.source) && e.source[pos] == ',' && !seen[pos] {
					seen[pos] = true
					name := e.hold(placeholderClassMemberSeparator, ",", pos, 0)
					e.replace(pos, pos+1, ";"+name+"();")
				}
			}
			return true
		}
		return node.ForEachChild(visit)
	}
	e.file.AsNode().ForEachChild(visit)
}

// typeBody keeps the projected type alias on one line up to its opening
// brace. A newline before "=" adds a continuation indent that survives
// decoding the declaration back to VibeLang.
func (e *encoder) typeBody(form parser.VibeSyntax) {
	// A structural declaration ends at its brace. Its projected type alias
	// needs a separator before another statement on the same source line.
	end := form.Range.End()
	next := scanner.SkipTrivia(e.source, end)
	if next < len(e.source) && e.source[next] != ';' && e.source[next] != '}' &&
		(end == 0 || e.source[end-1] != ';') && !strings.ContainsAny(e.source[end:next], "\r\n\u2028\u2029") {
		e.holders[len(e.holders)-1].typeSeparator = true
		e.insert(end, ";", 0)
	}
	start := form.Open.Pos()
	if !hasComment(e.source[form.Head.End():start]) {
		for start > form.Head.End() && isSpace(e.source[start-1]) {
			start--
		}
		e.replace(start, form.Open.Pos(), " = ")
		return
	}
	e.insert(form.Open.Pos(), "= ", 0)
}

// declarationKeywordSpacing normalizes the gaps after declaration keywords.
// Headers are opaque to the TypeScript formatter; comments and line breaks
// must stay in place, as must whitespace inside a service's shape.
func declarationKeywordSpacing(head string) string {
	var out strings.Builder
	for {
		end := strings.IndexAny(head, " \t\r\n")
		if end < 0 {
			return out.String() + head
		}
		word := head[:end]
		switch word {
		case "error", "schema", "service", "class", "control", "data", "layer", "task", "workflow":
		default:
			return out.String() + head
		}
		next := end
		for next < len(head) && (head[next] == ' ' || head[next] == '\t') {
			next++
		}
		if next == end || next == len(head) || head[next] == '/' || head[next] == '\n' || head[next] == '\r' {
			return out.String() + head
		}
		out.WriteString(word)
		out.WriteByte(' ')
		head = head[next:]
	}
}

// shapeHead returns head, the head of a service declaration, with the
// colon of service Prefix:   string written as ": " (D281). A head with a
// comment or a line break around the colon stays as written.
func (e *encoder) shapeHead(form parser.VibeSyntax, head string) string {
	if form.Right.Pos() == form.Right.End() {
		return head
	}
	before := strings.TrimRight(e.source[form.Head.Pos():form.Right.Pos()], " \t")
	if !strings.HasSuffix(before, ":") {
		return head
	}
	name := strings.TrimRight(before[:len(before)-1], " \t")
	if strings.ContainsAny(before[len(name):], "\n/") {
		return head
	}
	return name + ": " + e.text(form.Right)
}

// expressionBlock keeps the keyword and its comments opaque while the host
// formatter formats the body as an arrow. Decoding restores the whole header.
func (e *encoder) expressionBlock(form parser.VibeSyntax, block string) {
	rawHead := e.source[form.Word.Pos():form.Open.Pos()]
	head := strings.TrimRight(rawHead, " \t\r\n\u2028\u2029")
	if hasComment(head) && strings.ContainsAny(rawHead[len(head):], "\r\n\u2028\u2029") {
		newline := "\n"
		if strings.Contains(rawHead[len(head):], "\r\n") {
			newline = "\r\n"
		}
		head += newline + lineIndent(e.source, form.Word.Pos())
	}
	name := e.hold(placeholderText, head, form.Word.Pos(), 0)
	if form.Kind == parser.VibeSyntaxDo {
		e.holders[len(e.holders)-1].doExpression = true
	}
	e.add(edit{pos: form.Word.Pos(), end: form.Open.End(), text: name + block, opaque: true})
	e.replace(form.Close.Pos(), form.Close.End(), "})")
}

// recordDoStatements uses the TypeScript projection before formatting. Unlike
// the lowered VibeLang tree, it keeps final do-body expressions as statements.
// Documentation wrappers are transparent when recovering that source context.
func (enc *encoding) recordDoStatements(file *ast.SourceFile) {
	d := decoder{enc: enc}
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Kind == ast.KindCallExpression {
			index := d.placeholderOf(node.Expression())
			if index >= 0 && enc.placeholders[index].doExpression {
				expression := enc.doStatementExpression(node)
				enc.placeholders[index].doStatement = expression != nil
				enc.placeholders[index].doWholeStatement = expression != nil && expression.Kind == ast.KindParenthesizedExpression
				if expression != nil {
					tail := asiTail(previousStatement(expressionStatement(expression)), true)
					enc.placeholders[index].doAfterSemicolon = tail != nil && enc.text[tail.End()-1] == ';'
				}
			}
		}
		node.ForEachChild(visit)
		return false
	}
	file.AsNode().ForEachChild(visit)
}

// expressionStatement returns the expression statement that contains node,
// across a documentation wrapper, or nil.
func expressionStatement(node *ast.Node) *ast.Node {
	for node != nil && node.Kind != ast.KindExpressionStatement {
		node = node.Parent
	}
	return node
}

// previousStatement returns the statement before statement in its list, or nil.
func previousStatement(statement *ast.Node) *ast.Node {
	if statement == nil || statement.Parent == nil || !statement.Parent.CanHaveStatements() {
		return nil
	}
	statements := statement.Parent.Statements()
	for i, sibling := range statements {
		if sibling == statement && i > 0 {
			return statements[i-1]
		}
	}
	return nil
}

// asiTail returns the statement that a semicolon at the end of statement
// would end: the last branch of an if, or the body of a loop or label. It
// returns nil when statement ends with a block or a declaration body, after
// which ( starts a new statement. withBraces also follows a block's last
// statement, because a formatter may drop the braces of a single statement.
func asiTail(statement *ast.Node, withBraces bool) *ast.Node {
	for statement != nil {
		switch statement.Kind {
		case ast.KindIfStatement:
			if branch := statement.AsIfStatement().ElseStatement; branch != nil {
				statement = branch
			} else {
				statement = statement.AsIfStatement().ThenStatement
			}
		case ast.KindForStatement, ast.KindForInStatement, ast.KindForOfStatement,
			ast.KindWhileStatement, ast.KindWithStatement, ast.KindLabeledStatement:
			statement = statement.Statement()
		case ast.KindBlock:
			statements := statement.Statements()
			if !withBraces || len(statements) == 0 {
				return nil
			}
			statement = statements[len(statements)-1]
		case ast.KindExpressionStatement, ast.KindVariableStatement, ast.KindReturnStatement,
			ast.KindThrowStatement, ast.KindBreakStatement, ast.KindContinueStatement,
			ast.KindDebuggerStatement, ast.KindDoStatement, ast.KindImportDeclaration,
			ast.KindImportEqualsDeclaration, ast.KindExportDeclaration, ast.KindExportAssignment,
			ast.KindTypeAliasDeclaration:
			return statement
		default:
			return nil
		}
	}
	return nil
}

// doStatementExpression follows only expression edges whose first token
// is the child's. Parentheses are transparent: a TypeScript formatter can drop
// them around the call projection even when the restored do keyword needs them.
func (enc *encoding) doStatementExpression(node *ast.Node) *ast.Node {
	if node == nil {
		return nil
	}
	for parent := node.Parent; parent != nil; node, parent = parent, parent.Parent {
		switch parent.Kind {
		case ast.KindExpressionStatement:
			return node
		case ast.KindParenthesizedExpression, ast.KindNonNullExpression,
			ast.KindAsExpression, ast.KindSatisfiesExpression,
			ast.KindExpressionWithTypeArguments, ast.KindPropertyAccessExpression,
			ast.KindElementAccessExpression:
			if parent.Expression() != node {
				return nil
			}
		case ast.KindCallExpression:
			if parent.Expression() != node {
				d := decoder{enc: enc}
				index := d.placeholderOf(parent.Expression())
				if index < 0 || enc.placeholders[index].kind != placeholderDocumentedExpression {
					return nil
				}
				return node
			}
		case ast.KindBinaryExpression:
			if parent.AsBinaryExpression().Left != node {
				return nil
			}
		case ast.KindConditionalExpression:
			if parent.AsConditionalExpression().Condition != node {
				return nil
			}
		case ast.KindTaggedTemplateExpression:
			if parent.AsTaggedTemplateExpression().Tag != node {
				return nil
			}
		default:
			return nil
		}
	}
	return nil
}

// catch writes x catch y as x.$v(y), keeping the space before catch, so a
// line break there stays as a break in a member chain does. A left side whose
// last token cannot take a property access gets parentheses.
func (e *encoder) catch(form parser.VibeSyntax) error {
	left := e.nodeAt(form.Left)
	// The parser passes the left side as the body of an arrow that spans
	// it, () => left (vibelangProgramArrow): the left side itself decides.
	if left != nil && left.Kind == ast.KindArrowFunction && left.AsArrowFunction().Body != nil && left.AsArrowFunction().Body.Loc == left.Loc {
		left = left.AsArrowFunction().Body
	}
	parenthesized := left != nil && needsParenthesesForAccess(left)
	if parenthesized {
		open := form.Left.Pos()
		// A try that starts the left side projects to void, and void takes
		// the access: the parentheses go around try's operand,
		// void (x as T).$v(h), so a statement keeps its keyword start (a (
		// would continue the previous line).
		if operand := leadingTriedOperand(left); operand != nil {
			open = scanner.SkipTrivia(e.source, operand.Pos())
		}
		e.insert(open, "(", -1)
		e.insert(form.Left.End(), ")", -1)
	}
	name := e.hold(placeholderCatch, "catch", form.Word.Pos(), 0)
	holderIndex := len(e.holders) - 1
	e.holders[holderIndex].parenthesized = parenthesized
	e.replace(form.Word.Pos(), form.Word.End(), "."+name+"(")
	e.insert(form.Right.End(), ")", 1)
	if form.Open.End() > form.Open.Pos() {
		e.encodeTaggedCatchArms(holderIndex, form)
	}
	return nil
}

// encodeTaggedCatchArms projects VIP-75 `catch { when ... }` arms into valid
// object-literal properties so the TypeScript formatter preserves layout.
func (e *encoder) encodeTaggedCatchArms(holderIndex int, form parser.VibeSyntax) {
	e.holders[holderIndex].taggedCatch = true
	if len(form.Arms) > 0 {
		lastArm := form.Arms[len(form.Arms)-1]
		e.holders[holderIndex].trailingSemi = lastArm.Semicolon.End() > lastArm.Semicolon.Pos()
	}
	for i, arm := range form.Arms {
		if headText := e.text(arm.Head); strings.HasPrefix(headText, "when") {
			e.opaque(placeholderMatchArm, arm.Head, "", "", firstLineWidth(headText))
		}
		if arm.Comma {
			if e.holders[holderIndex].commaArms == nil {
				e.holders[holderIndex].commaArms = map[int]bool{}
			}
			e.holders[holderIndex].commaArms[i] = true
			e.insert(arm.Value.Pos(), "(", -1)
			e.insert(arm.Value.End(), ")", 0)
		}
		last := i == len(form.Arms)-1
		switch {
		case arm.Semicolon.Pos() != arm.Semicolon.End() && last:
			e.replace(arm.Semicolon.Pos(), arm.Semicolon.End(), "")
		case arm.Semicolon.Pos() != arm.Semicolon.End():
			e.replace(arm.Semicolon.Pos(), arm.Semicolon.End(), ",")
		case !last:
			e.insert(arm.Value.End(), ",", 1)
		}
	}
}

// parenthesizeNullish puts parentheses around a pipe's operand when it is a
// ?? expression, which TypeScript does not let || take without them, and
// reports whether it did; decoding removes them.
func (e *encoder) parenthesizeNullish(r core.TextRange) bool {
	node := e.nodeAt(r)
	if node != nil && node.Kind == ast.KindBinaryExpression && node.AsBinaryExpression().OperatorToken.Kind == ast.KindQuestionQuestionToken {
		e.insert(r.Pos(), "(", -1)
		e.insert(r.End(), ")", 2)
		return true
	}
	return false
}

// match writes a match as an object literal whose first property holds the
// subject and whose other properties are the arms.
func (e *encoder) match(form parser.VibeSyntax) error {
	start := form.Word.Pos()
	asyncMatch := form.Head.End() > form.Head.Pos()
	if asyncMatch {
		start = form.Head.Pos()
	}
	separator := " "
	next := form.Close.Pos()
	if len(form.Arms) != 0 {
		next = form.Arms[0].Head.Pos()
	}
	if strings.Contains(e.source[form.Open.End():next], "\n") {
		separator = "\n"
	}
	// A statement match lowers to a labeled block. Give its projection a
	// unary head so an ASI boundary before match cannot become a call of
	// the preceding expression. Unlike a leading semicolon, void also works
	// when the match is the unbraced body of an if or loop.
	statement, groupedMatch := false, false
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Kind == ast.KindCallExpression && scanner.SkipTrivia(e.source, node.Pos()) == start {
			parent := node.Parent
			grouped := false
			for parent != nil && parent.Kind == ast.KindParenthesizedExpression {
				grouped = true
				parent = parent.Parent
			}
			// Removing the last group at a statement or after return changes
			// match lowering from an expression call to a statement block.
			groupedMatch = grouped && parent != nil && (parent.Kind == ast.KindReturnStatement || parent.Kind == ast.KindExpressionStatement)
			statement = asyncMatch && !grouped && parent != nil && parent.Kind == ast.KindExpressionStatement
			return true
		}
		if (node.Kind == ast.KindLabeledStatement || node.Kind == ast.KindBlock) && scanner.SkipTrivia(e.source, node.Pos()) == form.Word.Pos() {
			statement = true
			return true
		}
		return node.ForEachChild(visit)
	}
	e.file.AsNode().ForEachChild(visit)
	prefix, marker := "", ""
	if groupedMatch {
		marker = "grouped match"
	}
	if statement {
		prefix, marker = "void ", "statement match"
	}
	if asyncMatch {
		marker = "async match"
		if statement {
			marker = "statement async match"
		}
	}
	head := e.hold(placeholderMatchHead, marker, start, 0)
	e.replace(start, form.Left.Pos(), prefix+"({"+separator+head+": ")
	if len(form.Arms) == 0 {
		e.replace(form.Left.End(), form.Open.End(), "")
	} else {
		e.replace(form.Left.End(), form.Open.End(), ",")
	}
	for i, arm := range form.Arms {
		if headText := e.text(arm.Head); strings.HasPrefix(headText, "when") {
			e.opaque(placeholderMatchArm, arm.Head, "", "", firstLineWidth(headText))
		}
		last := i == len(form.Arms)-1
		switch {
		case arm.Semicolon.Pos() != arm.Semicolon.End() && last:
			e.replace(arm.Semicolon.Pos(), arm.Semicolon.End(), "")
		case arm.Semicolon.Pos() != arm.Semicolon.End():
			e.replace(arm.Semicolon.Pos(), arm.Semicolon.End(), ",")
		case !last:
			e.insert(arm.Value.End(), ",", 1)
		}
	}
	e.replace(form.Close.Pos(), form.Close.End(), "})")
	return nil
}

// tryClause is one clause of a try statement, as clauses chains them.
type tryClause struct {
	name  string
	head  core.TextRange // the keyword through the header, without trailing space
	close int            // the end of the clause's block
	// binding is a finally clause's (exit), with the space before it.
	binding core.TextRange
}

// clauses writes the catch, handle, and finally clauses of each try statement.
// TypeScript takes one catch and one finally; a try statement with more, or
// with a handle clause, keeps its first clause as a catch and writes each
// clause after it as a labeled block after the statement.
func (e *encoder) clauses(forms []parser.VibeSyntax) error {
	var all []tryClause
	for _, form := range forms {
		if form.Kind != parser.VibeSyntaxClause {
			continue
		}
		clause := tryClause{name: form.Name, head: trimRange(e.source, form.Head), close: form.Close.End()}
		if form.Name == "finally" {
			clause.binding = core.NewTextRange(form.Word.End(), form.Right.End())
		}
		all = append(all, clause)
	}
	slices.SortFunc(all, func(a, b tryClause) int { return a.head.Pos() - b.head.Pos() })
	for i := 0; i < len(all); {
		chain := []tryClause{all[i]}
		i++
		for i < len(all) && scanner.SkipTrivia(e.source, chain[len(chain)-1].close) == all[i].head.Pos() {
			chain = append(chain, all[i])
			i++
		}
		if last := chain[len(chain)-1]; last.name != "finally" {
			if pos := scanner.SkipTrivia(e.source, last.close); startsWithWord(e.source[pos:], "finally") {
				chain = append(chain, tryClause{name: "finally", head: core.NewTextRange(pos, pos+len("finally"))})
			}
		}
		if err := e.chain(chain); err != nil {
			return err
		}
	}
	return nil
}

// chain writes one try statement's clauses.
func (e *encoder) chain(chain []tryClause) error {
	native := len(chain) == 1 && chain[0].name != "handle" ||
		len(chain) == 2 && chain[0].name == "catch" && chain[1].name == "finally"
	if native {
		for _, clause := range chain {
			if clause.binding.Pos() != clause.binding.End() {
				e.add(edit{pos: clause.binding.Pos(), end: clause.binding.End(), token: "finally", keyword: clause.head.Pos(), stands: e.text(clause.binding)})
			}
		}
		return nil
	}
	if first := chain[0]; first.name == "handle" {
		text := e.text(first.head)
		e.opaque(placeholderHandleHead, first.head, "catch (", ")", firstLineWidth(text)-len("catch ()"))
	}
	for i := 1; i < len(chain); i++ {
		previous, clause := chain[i-1], chain[i]
		if gap := e.source[previous.close:clause.head.Pos()]; strings.TrimSpace(gap) != "" {
			line, column := lineColumn(e.source, previous.close)
			return fmt.Errorf("vibelang format: %d:%d: a comment between the clauses of a try statement cannot be formatted; move it into a clause's block", line, column)
		}
		text := e.text(clause.head)
		name := e.hold(placeholderClauseHead, text, clause.head.Pos(), firstLineWidth(text)-1)
		e.add(edit{pos: previous.close, end: clause.head.End(), text: "\n" + name + ":", opaque: true})
	}
	return nil
}

// finish orders and checks the edits, writes the TypeScript, and records the
// tokens decoding matches by order.
func (e *encoder) finish() (*encoding, error) {
	edits := dropNested(e.edits)
	e.markNested(edits)
	slices.SortStableFunc(edits, compareEdits)
	var out strings.Builder
	// marks holds, for each kind of token matched by order, the TypeScript
	// offset of each token an edit wrote or kept and what it stands for.
	marks := map[string]map[int]string{"void": {}, "||": {}, "for": {}, "finally": {}, "async": {}, "function": {}, "fieldComma": {}}
	written := map[string]int{}
	var keywords []edit // for and finally keywords, by source position
	for _, ed := range edits {
		if ed.token == "for" || ed.token == "finally" {
			keywords = append(keywords, ed)
		}
	}
	slices.SortFunc(keywords, func(a, b edit) int { return a.keyword - b.keyword })
	cursor := 0
	copySource := func(to int) {
		for _, ed := range keywords {
			if ed.keyword >= cursor && ed.keyword < to {
				marks[ed.token][out.Len()+ed.keyword-cursor] = ed.stands
			}
		}
		out.WriteString(e.source[cursor:to])
		cursor = to
	}
	for _, ed := range edits {
		if ed.pos < cursor {
			line, column := lineColumn(e.source, ed.pos)
			return nil, fmt.Errorf("vibelang format: internal error: overlapping edits at %d:%d", line, column)
		}
		copySource(ed.pos)
		if !ed.opaque {
			if replaced := e.source[ed.pos:ed.end]; hasComment(replaced) {
				line, column := lineColumn(e.source, ed.pos)
				return nil, fmt.Errorf("vibelang format: %d:%d: a comment inside VibeLang syntax cannot be formatted; move it before or after the form: %q", line, column, replaced)
			}
		}
		if ed.token != "" {
			written[ed.token]++
		}
		if ed.token == "void" || ed.token == "||" || ed.token == "async" || ed.token == "function" || ed.token == "fieldComma" {
			marks[ed.token][out.Len()] = ed.stands
		}
		out.WriteString(ed.text)
		cursor = ed.end
	}
	copySource(len(e.source))
	result := &encoding{scriptKind: e.file.ScriptKind, source: e.source, text: out.String(), sentinel: e.sentinel, placeholders: e.holders, modules: e.modules, references: e.references}

	file := parser.ParseSourceFile(projectionOptions(result.scriptKind), result.text, result.scriptKind)
	if diagnostics := file.Diagnostics(); len(diagnostics) != 0 {
		line, column := lineColumn(result.text, diagnostics[0].Pos())
		// Only the line that does not parse: the whole form is the file again.
		return nil, fmt.Errorf("vibelang format: internal error: the TypeScript form does not parse at %d:%d: %s\n%s", line, column, diagnostics[0].String(), sourceLine(result.text, diagnostics[0].Pos()))
	}
	if result.scriptKind == core.ScriptKindTSX {
		result.jsxText = jsxTextLayouts(file, result.text)
	}
	result.recordDoStatements(file)
	result.recordPatternBodies(file)
	result.recordLabels(file)
	result.recordReturnTypes(file)
	tokens := collectTokens(file, result.text)
	found := map[string]int{}
	match := func(token string, positions []int) []string {
		values := make([]string, len(positions))
		for i, pos := range positions {
			if stands, ok := marks[token][pos]; ok {
				values[i] = stands
				found[token]++
			}
		}
		return values
	}
	result.voids = match("void", tokens.voids)
	for _, pos := range tokens.voids {
		result.wrappedVoids = append(result.wrappedVoids, tokens.voidNodes[pos].Parent.Kind == ast.KindParenthesizedExpression)
	}
	result.pipes = match("||", tokens.ors)
	result.fors = match("for", tokens.fors)
	result.finallys = match("finally", tokens.finallys)
	result.asyncs = match("async", tokens.asyncs)
	result.functions = match("function", tokens.functions)
	fieldEnds := make([]int, len(tokens.fields))
	for i, field := range tokens.fields {
		fieldEnds[i] = field.End() - 1
	}
	result.fieldCommas = match("fieldComma", fieldEnds)
	for _, token := range []string{"void", "||", "for", "finally", "async", "function", "fieldComma"} {
		if written[token] != found[token] {
			return nil, fmt.Errorf("vibelang format: internal error: wrote %d %s tokens, found %d", written[token], token, found[token])
		}
	}
	return result, nil
}

// compareEdits orders edits by position; at one position insertions come
// first, by order.
func compareEdits(a, b edit) int {
	if a.pos != b.pos {
		return a.pos - b.pos
	}
	aInsert, bInsert := a.pos == a.end, b.pos == b.end
	switch {
	case aInsert && !bInsert:
		return -1
	case !aInsert && bInsert:
		return 1
	}
	if a.order != b.order {
		return a.order - b.order
	}
	if a.order < 0 {
		return b.seq - a.seq
	}
	return a.seq - b.seq
}

// dropNested removes the edits inside an opaque edit, whose text the
// placeholder keeps as written. An insertion at an opaque edit's edge is
// outside it.
func dropNested(edits []edit) []edit {
	var kept []edit
	for _, ed := range edits {
		nested := false
		for _, outer := range edits {
			if !outer.opaque || outer.seq == ed.seq {
				continue
			}
			if ed.pos == ed.end && outer.pos < ed.pos && ed.pos < outer.end ||
				ed.pos < ed.end && outer.pos <= ed.pos && ed.end <= outer.end && (outer.pos != ed.pos || outer.end != ed.end) {
				nested = true
				break
			}
		}
		if !nested {
			kept = append(kept, ed)
		}
	}
	return kept
}

// markNested marks the placeholders that only the edits dropNested dropped
// wrote: kept holds the edits it kept.
func (e *encoder) markNested(kept []edit) {
	written := map[int]bool{}
	for _, ed := range kept {
		written[ed.seq] = true
	}
	for _, ed := range e.edits {
		if written[ed.seq] {
			continue
		}
		for rest := ed.text; ; {
			at := strings.Index(rest, e.sentinel)
			if at < 0 {
				break
			}
			rest = rest[at+len(e.sentinel):]
			digits := 0
			for digits < len(rest) && rest[digits] >= '0' && rest[digits] <= '9' {
				digits++
			}
			if index, err := strconv.Atoi(rest[:digits]); err == nil && index < len(e.holders) {
				e.holders[index].nested = true
			}
		}
	}
}

// hasComment reports whether text, which holds no string literal, has a comment.
func hasComment(text string) bool {
	return strings.Contains(text, "//") || strings.Contains(text, "/*")
}

// trimRange returns r without the spaces that end it.
func trimRange(text string, r core.TextRange) core.TextRange {
	end := r.End()
	for end > r.Pos() && isSpace(text[end-1]) {
		end--
	}
	return core.NewTextRange(r.Pos(), end)
}

func isSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\n' || c == '\r' }

// skipSpaces returns the first position at or after pos that is not a space.
func skipSpaces(text string, pos int) int {
	for pos < len(text) && isSpace(text[pos]) {
		pos++
	}
	return pos
}

// startsWithWord reports whether text starts with word as a whole word.
func startsWithWord(text, word string) bool {
	return strings.HasPrefix(text, word) && (len(text) == len(word) || !isIdentifierByte(text[len(word)]))
}

func isIdentifierByte(c byte) bool {
	return c == '_' || c == '$' || c >= '0' && c <= '9' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= 0x80
}

// nodeAt returns the outermost node of the file whose range, without leading
// trivia, is r.
func (e *encoder) nodeAt(r core.TextRange) *ast.Node {
	var found *ast.Node
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if found != nil || node.End() < r.Pos() || node.Pos() > r.End() {
			return false
		}
		if scanner.SkipTrivia(e.source, node.Pos()) == r.Pos() && node.End() == r.End() && node.Flags&ast.NodeFlagsReparsed == 0 {
			found = node
			return true
		}
		node.ForEachChild(visit)
		return found != nil
	}
	e.file.AsNode().ForEachChild(visit)
	return found
}

// needsParenthesesForAccess reports whether node, a catch expression's left
// side, ends in a type or a postfix operator, after which .name does not
// continue the expression.
func needsParenthesesForAccess(node *ast.Node) bool {
	for {
		switch node.Kind {
		case ast.KindAsExpression, ast.KindSatisfiesExpression, ast.KindPostfixUnaryExpression, ast.KindExpressionWithTypeArguments:
			return true
		case ast.KindBinaryExpression:
			node = node.AsBinaryExpression().Right
		case ast.KindPrefixUnaryExpression:
			node = node.AsPrefixUnaryExpression().Operand
		case ast.KindTypeOfExpression, ast.KindVoidExpression, ast.KindDeleteExpression, ast.KindAwaitExpression:
			node = node.Expression()
		case ast.KindCallExpression:
			// try x, for an x that is not a call, parses to $try(x)
			// (parser/vibelang_try.go) and projects to void x: x decides.
			operand := triedOperand(node)
			if operand == nil {
				return false
			}
			node = operand
		default:
			return false
		}
	}
}

// leadingTriedOperand returns x when node starts with try x, for an x that
// is not a call (triedOperand), looking down node's leftmost operands, or nil.
func leadingTriedOperand(node *ast.Node) *ast.Node {
	for node != nil {
		switch node.Kind {
		case ast.KindBinaryExpression:
			node = node.AsBinaryExpression().Left
		case ast.KindAsExpression, ast.KindSatisfiesExpression, ast.KindNonNullExpression, ast.KindExpressionWithTypeArguments, ast.KindPropertyAccessExpression, ast.KindElementAccessExpression:
			node = node.Expression()
		case ast.KindPostfixUnaryExpression:
			node = node.AsPostfixUnaryExpression().Operand
		case ast.KindCallExpression:
			if operand := triedOperand(node); operand != nil {
				return operand
			}
			node = node.Expression()
		default:
			return nil
		}
	}
	return nil
}

// triedOperand returns x for $try(x), the call the parser writes for try x
// when x is not itself a call, or nil for any other call.
func triedOperand(call *ast.Node) *ast.Node {
	callee := call.Expression()
	if callee.Kind == ast.KindIdentifier && callee.Flags&ast.NodeFlagsReparsed != 0 && callee.Text() == "$try" && len(call.Arguments()) == 1 {
		return call.Arguments()[0]
	}
	return nil
}
