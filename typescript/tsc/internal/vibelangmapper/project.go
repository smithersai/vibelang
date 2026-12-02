// Package vibelangmapper gives stock TypeScript 7 a view of VibeLang (.vibe)
// files. Project turns one file's text into virtual TypeScript plus a span
// map back to the original; Serve answers TypeScript's content mapper
// protocol (see internal/contentmapper) with that projection.
//
// Project is the only definition of what a .vibe file means to a host
// that is not the VibeLang fork: tsc, the TypeScript 7 language server, and
// later a bundler or a Volar shim all call it. It is a pure function of the
// file's text and its FileContext, the file's name and module key, because
// TypeScript caches a transform by the file's name and content and never
// tells a mapper about other files. The module key comes from package.json
// files, which the server reports as watched files.
//
// The projection builds one lowering plan per file (plan.go) and renders it.
// Its rules, in dependency order:
//
//  1. Names (names.go): the prelude names the file uses, and helper names
//     that collide with no identifier of the file.
//  2. Declarations and contracts (declarations.go): errors, services,
//     controls, D1 abstract classes, layers, readonly members (D134), and
//     A!E!R contracts, D57's infer included.
//  3. Function bodies (this file): a function, method or lambda is an
//     Effect function only when written effect (VIP-1), and effect { … } is
//     a program (VIP-2). One with no modifier is plain: its text passes
//     through, whatever it returns and wherever it stands.
//  4. A call is a value. Only try runs one (VIP-5), with the forms that run
//     by their own syntax: catch, fork, join, the try operations and the
//     loops over Effects. A try statement in effect code is EK0503, and
//     using is TypeScript's (VIP-8).
//
// Some of the forms, as written and as projected:
//
//	error NotFound { id: string }   class NotFound extends TaggedError("NotFound")<{ readonly id: string }> {}
//	service Users { find(...) }     interface Users { find(...); brand } abstract class Users extends $service<Users>(key) {}
//	User!NotFound!Db                Effect.Effect<User, NotFound, Db>
//	function f(p) { body }          function f(p) { body }
//	effect function f(p) { body }   function f(p) { return $gen(function* () { body }) }
//	c(...)  in an Effect body       c(...)
//	try c(...) in an Effect body    (yield* $run($try(c(...))))
//	throw x in an Effect body       return yield* $fail(x)
//
// Everything else passes through as verbatim text, and VibeLang syntax with no
// rule yet draws an EK9001 diagnostic. The helpers come from the prelude,
// prelude.d.ts in the vibelang-ts-mapper package, which every projected file
// imports.
package vibelangmapper

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// PreludeModule is the experimental content mapper's default prelude.
const PreludeModule = "vibelang-ts-mapper/prelude"

const inlineModuleProjectionMessage = "The TypeScript mapper cannot project inline modules with their ECMAScript module semantics; build with vibelang."

// Diagnostic codes the projector reports, under the source EK.
const (
	// CodePlainContractEffect marks an Effect call, or a throw that can escape, under a plain contract (D282).
	CodePlainContractEffect = 9203
	// CodeUnprojectedForm marks VibeLang syntax the projector does not lower yet.
	CodeUnprojectedForm = 9001
	// CodeVersionMismatch marks a project whose effect or @effect packages
	// differ from the versions the forms table pins (module.go). (9002 is
	// CodeExecSyntax, emit.go.)
	CodeVersionMismatch = 9004
	// CodeTryPlacement marks a try written outside effect code, where nothing
	// can run its operand. It is a placement rule, not a form choice (9005).
	CodeTryPlacement = 9007
	// CodeInvalidOption marks an invalid option of the mapper's tsconfig
	// entry (server.go, Options).
	CodeInvalidOption = 9003
)

// projectedFileName is the default parser name. JSX projections use
// /projected.vibex so both VibeLang syntax and TypeScript JSX parsing apply.
// The parser name itself never reaches the output.
var projectedFileName = tspath.RootedFilePathFromAbsolute("/projected.vibe")

func virtualExtension(ctx FileContext) string {
	if tspath.VibeLangSourceExtension(ctx.FileName) == tspath.ExtensionVibex {
		return ".tsx"
	}
	return VirtualExtension
}

// FileContext is what a projection knows about its file besides the text.
type FileContext struct {
	// FileName is the file's absolute name, as TypeScript gives it.
	FileName string
	// ModuleKey names the file's module in the keys of the services it
	// declares, as the fork computes it (module.go): "app/src/users" for
	// src/users.vibe in the package app.
	ModuleKey string
	// PreludeModule overrides the default for hosts that ship their own prelude.
	PreludeModule string
	// Lint asks for a projection a syntax tool reads, not one a checker
	// checks (vibelang --ts-projection): a form the mapper cannot decide
	// without types takes its value reading instead of staying as VibeLang
	// syntax no TypeScript parser reads, and the prelude import comes last.
	Lint bool
}

// SupplementalProjection is one unnamed supplemental virtual TypeScript file
// emitted alongside a canonical Projection, such as the type-checking view
// of VIP-43 proof syntax (proofs.go).
type SupplementalProjection struct {
	// Extension tells the host which TypeScript parser to use.
	Extension string
	// Text is the supplemental virtual TypeScript source.
	Text string
	// Segments map Text back to the original, ordered by virtual start. Text
	// outside every segment is synthesized.
	Segments []spanmap.Segment
	// DiagnosticDirectives control TypeScript diagnostics produced in virtual ranges.
	DiagnosticDirectives []contentmapper.MappedDiagnosticDirective
}

// Projection is the virtual TypeScript or TSX for one VibeLang file.
type Projection struct {
	// Extension tells the host which TypeScript parser to use.
	Extension string
	// Text is the virtual TypeScript source.
	Text string
	// Segments map Text back to the original, ordered by virtual start. Text
	// outside every segment is synthesized.
	Segments []spanmap.Segment
	// Diagnostics are the projector's own errors, in original coordinates.
	Diagnostics []Diagnostic
	// Purity says, for each top-level Effect function, whether its body is
	// provably pure or only looks plain, from syntax (purity.go).
	Purity []FunctionPurity
	// Supplemental holds additional unnamed virtual TypeScript files associated
	// with this projection (e.g., VIP-43 proofs type-checked out-of-band).
	Supplemental []SupplementalProjection
}

// Diagnostic is an error the projector reports about the original text.
type Diagnostic struct {
	Start   int
	Length  int
	Code    int32
	Message string
}

// env is what the walk knows about the code around a node.
type env struct {
	// rawTry is the expression whose written try is being lowered.
	rawTry *ast.Node
	// trailingBlock reports that the node is in a retired trailing block
	// (VIP-11), which the parser rejects: its try draws no second diagnostic.
	trailingBlock bool
	// effect reports whether the node is in an Effect body, a projected
	// function's generator, where try runs and throw fails.
	effect bool
	// frame is the generator an Effect body's code is in.
	frame *frame
	// producer reports that the generator is a producer's (producers.go):
	// yield emits, and a try statement stays the generator's own.
	producer bool
	// voidFail reports that a throw must not make A never: the function is
	// a declaration or a method that returns no value, whose TypeScript
	// return type is void even when every path throws.
	voidFail bool
}

// projector holds the state of one Project call.
type projector struct {
	computedNameEnvs map[*ast.Node]env
	cacheWitnesses   map[string]bool

	file *ast.SourceFile
	text string
	// keywords are the VIP keywords lower writes over (vipKeywords).
	keywords []keyword
	// brandPre holds the VIP-83 brand pre-projection mapping back to the original text.
	brandPre brandRewrite
	ctx      FileContext
	names    *names
	plan     plan
	// forms answers the L1 form decisions (forms_resolve.go).
	forms formResolver
	// sources memoizes isSource (synth.go).
	sources map[*ast.Node]bool
	// loopRegion is the loop body scopeLoopStatement is lowering inside its
	// region, which visits it there as an ordinary statement.
	loopRegion *ast.Node
	// services are the services, controls, and D1 abstract classes the file
	// declares at its top level, by name.
	services map[string]*ast.Node
	// functions are the names of the functions the file declares at its top level.
	functions map[string]bool
	// statementStarts holds the start of each expression statement in an
	// Effect body that a statement list holds, so a run that begins one can
	// guard against ASI.
	statementStarts map[int]bool
	// lintEffectArrows holds the start of each arrow written with effect, for
	// a Lint projection, which has no types to tell its form by.
	lintEffectArrows map[int]bool
	// pipeTopics names the lexical value of each pipe's input (D154).
	pipeTopics map[*ast.Node]string
	// completions counts the completion records of region statements, for
	// their names.
	completions int
	// dataDefinitions tracks the $Name$Definition helper names already
	// allocated for generic data declarations in this file (VIP-28).
	dataDefinitions map[string]bool
	// statement is the top-level statement being walked; reported records
	// which statements already have an EK9001, so each gets at most one.
	statement   *ast.Node
	reported    map[*ast.Node]bool
	diagnostics []Diagnostic
	// rawFile is the initial parse before proof erasure, kept when proof
	// syntax was erased so Project can build the supplemental proof view.
	rawFile   *ast.SourceFile
	hasProofs bool
	// proofs is non-nil only while lowering the VIP-43 supplemental file.
	proofs *proofState
}

// Project returns the virtual TypeScript for the .vibe file whose text is
// text, in context ctx. It is a pure function of the two. It never fails:
// text it cannot lower passes through verbatim, and VibeLang syntax it does not
// lower yet draws an EK9001 diagnostic.
func Project(text string, ctx FileContext) Projection {
	origText := text
	if ctx.PreludeModule == "" {
		ctx.PreludeModule = PreludeModule
	}
	p := lower(origText, ctx)
	text = p.text // without the try keywords lower blanks
	importLine := func() string { return p.names.importLine(ctx.PreludeModule) }
	prefix := importLine
	if ctx.Lint {
		// Imports hoist, so a syntax tool can read the prelude line last. Every
		// source line then keeps its number, a leading /// directive stays
		// leading, and a file with no statements stays empty.
		prefix = func() string { return "" }
	}
	out, segments, overlap, ok := p.plan.render(checking{names: p.names}, text, prefix)
	if ctx.Lint && ok && len(p.file.Statements.Nodes) > 0 {
		out += "\n" + importLine()
	}
	if !ok {
		// Invalid or overlapping edits cannot render; pass the file through
		// unchanged rather than send TypeScript a broken map.
		var verbatim plan
		out, segments, _, _ = verbatim.render(checking{names: p.names}, origText, func() string { return "" })
		p.diagnostics = append(p.diagnostics, Diagnostic{
			Start:   p.brandPre.mapPos(overlap),
			Code:    CodeUnprojectedForm,
			Message: "The TypeScript 7 mapper produced invalid or overlapping edits here; the file is passed through unchanged.",
		})
		return Projection{Extension: virtualExtension(ctx), Text: out, Segments: segments, Diagnostics: p.diagnostics, Purity: p.brandPre.mapPurity(p.purity())}
	}
	var supplemental []SupplementalProjection
	if p.hasProofs && !ctx.Lint {
		supplemental = projectProofSupplemental(p.brandPre.text, p.rawFile, ctx)
	}
	return Projection{
		Extension:    virtualExtension(ctx),
		Text:         out,
		Segments:     composeSegments(withoutKeywords(segments, p.keywords), p.brandPre.segments),
		Diagnostics:  p.diagnostics,
		Purity:       p.brandPre.mapPurity(p.purity()),
		Supplemental: supplemental,
	}
}

// lower parses text and walks it in context ctx, recording the lowering
// plan that both renderings share: Project renders it for checking, and the
// executable rendering (emit) renders the same plan. It is the one place the
// walk is set up, so the two renderings never see different plans.
func lower(text string, ctx FileContext) *projector {
	brandPre := rewriteBrands(text, ctx)
	return lowerWithProofs(brandPre.text, ctx, nil, nil, brandPre)
}

func lowerWithProofs(text string, ctx FileContext, initialBlanks []keyword, proofMode *proofState, brandPre brandRewrite) *projector {
	fileName, kind := projectedFileName, core.ScriptKindTS
	if virtualExtension(ctx) == ".tsx" {
		fileName = tspath.RootedFilePathFromAbsolute("/projected.vibex")
		kind = core.ScriptKindTSX
	}
	var rawFile *ast.SourceFile
	var erasedProofs []keyword
	var file *ast.SourceFile
	if proofMode == nil {
		rawFile = parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: fileName, VibeLangDoAsFunction: true}, text, kind)
		// Proof syntax (VIP-43) erases before every other mark is taken, so no
		// mark points into it.
		erasedProofs = proofErasures(rawFile, text)
		if len(erasedProofs) > 0 {
			text = blank(text, erasedProofs)
			file = parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: fileName, VibeLangDoAsFunction: true}, text, kind)
		} else {
			file = rawFile
		}
	} else {
		erasedProofs = initialBlanks
		if len(erasedProofs) > 0 {
			text = blank(text, erasedProofs)
		}
		file = parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: fileName, VibeLangDoAsFunction: true}, text, kind)
	}
	fiberOperations := fiberOperationPositions(file, text)
	effectDeclarations := writtenEffectDeclarationMarks(file)
	operandTries := writtenTryMarks(file, text)
	effectLambdas := writtenEffectLambdaMarks(file)
	effectBlocks := writtenEffectBlockMarks(file)
	keywords := vipKeywords(file, text, ctx.Lint)
	if !ctx.Lint {
		operandTries = append(operandTries, tryBlockMarks(file, text, keywords)...)
	}
	if len(keywords) > 0 {
		methods := producerCallableMarks(file)
		text = blank(text, keywords)
		file = parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: fileName, VibeLangDoAsFunction: true, VibeLangFiberOperations: fiberOperations}, text, kind)
		restoreProducerCallableMarks(file, methods)
	}
	restoreWrittenEffectLambdaMarks(file, effectLambdas)
	restoreWrittenEffectBlockMarks(file, effectBlocks)
	restoreTryOperandMarks(file, text, operandTries)
	restoreWrittenEffectDeclarationMarks(file, effectDeclarations)
	names := newNames(file, text)
	if proofMode != nil {
		proofMode.initHelpers(names)
	}
	p := &projector{
		file:            file,
		text:            text,
		keywords:        withProofErasures(keywords, erasedProofs),
		brandPre:        brandPre,
		ctx:             ctx,
		names:           names,
		forms:           newFormResolver(file),
		sources:         map[*ast.Node]bool{},
		services:        map[string]*ast.Node{},
		functions:       map[string]bool{},
		statementStarts: map[int]bool{},
		reported:        map[*ast.Node]bool{},
		rawFile:         rawFile,
		hasProofs:       proofMode == nil && len(erasedProofs) > 0,
		proofs:          proofMode,
	}
	p.forms.(*Resolver).effectBlocks = effectBlocks
	if ctx.Lint {
		p.lintEffectArrows = lintEffectArrows(text, keywords)
	}
	p.checkSourceCatchPlacement()
	for _, statement := range file.Statements.Nodes {
		if isServiceClass(statement) || isServiceShapeClass(statement) {
			p.services[statement.Name().Text()] = statement
		}
		if statement.Kind == ast.KindFunctionDeclaration && statement.Name() != nil {
			p.functions[statement.Name().Text()] = true
		}
	}
	for _, statement := range file.Statements.Nodes {
		p.statement = statement
		p.visit(statement, env{})
	}
	if ctx.Lint {
		p.lintSweep()
	}
	p.checkSyntaxDiagnostics()
	p.checkDoControlFlow()
	p.checkCatchExpressionHatches()
	p.normalizeRegionResults()
	if p.brandPre.changed {
		for i := range p.diagnostics {
			p.diagnostics[i] = p.brandPre.mapDiagnostic(p.diagnostics[i])
		}
	}
	if len(p.brandPre.diagnostics) > 0 {
		p.diagnostics = append(p.brandPre.diagnostics, p.diagnostics...)
	}
	return p
}

// visit walks node and records the edits that lower it.
func (p *projector) visit(node *ast.Node, e env) {
	if defining, ok := p.computedNameEnvs[node]; ok {
		e = defining
	}
	if ast.IsClassLike(node) || ast.IsObjectLiteralExpression(node) {
		p.rememberComputedNames(node, e)
	}
	if p.proofs != nil && p.visitProofNode(node, e) {
		return
	}
	if p.rejectRetiredControlSyntax(node) {
		return
	}
	if p.ctx.Lint && p.lintForm(node, e) {
		return
	}
	if node != e.rawTry && node.Flags&ast.NodeFlagsVibeLangTry != 0 {
		// try is the only form that runs a call (VIP-5).
		p.tryOperandExpression(node, e)
		return
	}
	if node.Kind == ast.KindForOfStatement && node.Flags&ast.NodeFlagsVibeLang != 0 && !e.effect {
		p.syntaxDiagnostic(node, 2001, "for try consumes a Stream inside effect code; move this loop into an effect function or block.")
		p.plan.replace(p.tokenStart(node)+len("for"), p.tokenStart(node.AsForInOrOfStatement().Initializer), " (")
		p.visitChildren(node, e)
		return
	}
	switch {
	case ast.IsPropertyAccessExpression(node) && node.Name().Text() == "pipe" && node.Name().Flags&ast.NodeFlagsReparsed != 0 && ast.IsCallExpression(node.Parent):
		// D272: the parser contextualizes x |> g(%) as x.pipe(g).
		// Keep its source children mapped while replacing only the pipe syntax.
		call := node.Parent
		stage := call.Arguments()[0]
		p.plan.insert(p.tokenStart(node.Expression()), "(")
		p.visit(node.Expression(), e)
		p.plan.replace(node.Expression().End(), p.tokenStart(stage), ").pipe(")
		p.plan.replace(stage.End(), call.End(), ")")
		return
	case parser.IsVibeLangModuleDeclaration(node) || parser.IsVibeLangModuleReference(node):
		// D364/D366: a text-only projection cannot preserve separate-module
		// evaluation and live bindings. Refuse rather than guess a lowering.
		p.formChoice(node, inlineModuleProjectionMessage)
		return
	case isSchemaDeclaration(node) || isSchemaInterface(node) || isSchemaAliasType(node):
		p.schemaDeclaration(node)
		return
	case parser.IsDataDeclaration(node) || parser.IsDataConstructors(node) || isDataDefinition(node):
		p.dataDeclaration(node)
		return
	case durableDeclarationKind(node) != "":
		p.durableDeclaration(node, durableDeclarationKind(node))
		return
	case isErrorDeclaration(node):
		p.errorDeclaration(node)
		return
	case isServiceShapeClass(node):
		p.serviceShapeDeclaration(node)
		return
	case hasInterleavedServiceMembers(node):
		p.interleavedServiceDeclaration(node)
		return
	case isServiceClass(node):
		p.serviceDeclaration(node)
		return
	case isServiceKeywordClass(node):
		p.serviceKeywordClass(node)
		return
	case isLayerDeclaration(node):
		p.layerDeclaration(node)
		return
	case isInferReturnContract(node):
		// f(n: number): infer _ { ... } is a plain function whose return type
		// TypeScript infers from its body; TypeScript has no infer annotation
		// outside a conditional type (TS1338), so the annotation goes.
		colon := p.colonBefore(node)
		if colon < 0 {
			p.unprojected(node)
			return
		}
		p.plan.replace(colon, node.End(), "")
		return
	case isEffectType(node):
		p.effectType(node, false /*slotsOnly*/)
		return
	case node.Kind == ast.KindTypeReference && ast.IsIdentifier(node.AsTypeReferenceNode().TypeName) &&
		p.names.shadowsPreludeType(node.AsTypeReferenceNode().TypeName.Text()):
		// import { Effect } from "effect" binds a namespace; Effect<A, E, R>
		// as a type is still the prelude's (D4).
		name := node.AsTypeReferenceNode().TypeName
		p.plan.replace(p.tokenStart(name), name.End(), p.names.prelude(name.Text()))
		p.visitList(node.TypeArguments(), e)
		return
	case p.isEffectQualifiedModule(node):
		// VIP-14: Effect.Array is effect's Array module through the implicit
		// Effect, which effect/Effect does not export.
		var module *ast.Node
		if node.Kind == ast.KindQualifiedName {
			module = node.AsQualifiedName().Right
		} else {
			module = node.Name()
		}
		p.plan.replace(p.tokenStart(node), node.End(), p.names.qualifiedModule(module.Text()))
		return
	case node.Kind == ast.KindPropertySignature || node.Kind == ast.KindIndexSignature:
		p.readonlyMember(node, e)
		return
	}
	if lower := p.spannedForm(node); lower != nil {
		lower(e)
		return
	}
	switch {
	case p.isMatchForm(node):
		p.synthesized(node, p.tokenStart(node), node.End(), e)
		return
	case p.isPlainHatchFunction(node):
		p.visitChildren(node, env{})
		return
	case isLambda(node):
		p.lambda(node, e)
		return
	case node.Kind == ast.KindCallExpression && e.effect && isKeywordFork(node):
		// fork x starts its operand as a fiber where it stands.
		p.forkCall(node, e)
		return
	case node.Kind == ast.KindCallExpression:
		// A call is a value wherever it stands: only try runs it (VIP-5).
		p.moduleCall(node, e)
		return
	case isProducer(node):
		p.producerDeclaration(node)
		return
	case isProjectedFunction(node):
		p.functionDeclaration(node)
		return
	case node.Kind == ast.KindMethodDeclaration && ast.IsClassLike(node.Parent) && node.Body() != nil && node.Flags&ast.NodeFlagsVibeLangEffect == 0 && contractOf(node.Type()) == contractPlain:
		p.functionLike(node, node.Body())
		return
	case node.Kind == ast.KindMethodDeclaration && ast.IsClassLike(node.Parent) && p.isEffectMethod(node):
		p.functionLike(node, node.Body())
		return
	case node.Flags&ast.NodeFlagsReparsed != 0:
		p.unprojected(node)
		return
	}
	if e.effect {
		switch {
		case node.Kind == ast.KindReturnStatement && e.frame.region != nil:
			p.returnStatement(node, e)
			return
		case node.Kind == ast.KindVariableDeclarationList && e.frame.region != nil && node.Flags&ast.NodeFlagsBlockScoped == 0:
			p.regionVar(node, e)
			return
		case node.Kind == ast.KindReturnStatement && p.isCompletionReturn(node):
			// A do expression's completion value, which the parser returns.
			p.plan.insert(p.tokenStart(node.Expression()), "return ")
			p.visit(node.Expression(), e)
			return
		case node.Kind == ast.KindBreakStatement || node.Kind == ast.KindContinueStatement:
			p.jumpStatement(node, e)
			return
		case node.Kind == ast.KindYieldExpression && e.producer:
			p.yieldExpression(node, e)
			return
		case node.Kind == ast.KindForOfStatement && node.Flags&ast.NodeFlagsReparsed == 0:
			p.forOfStatement(node, e)
			return
		case isJumpTarget(node):
			p.jumpTarget(node, e)
			return
		case isProvideBlock(node) && !e.producer:
			p.provideBlock(node, e)
			return
		case maskWord(node) != "" && !e.producer:
			p.maskBlock(node, maskWord(node), e)
			return
		case !e.producer && node != p.loopRegion && p.isLoopStatementRegion(node):
			p.scopeLoopStatement(node, e)
			return
		case node.Kind == ast.KindBlock && node.Flags&ast.NodeFlagsVibeLang == 0 && maskWord(node) == "" && !e.producer &&
			ownsForks(node) && p.holdsScope(node.Statements()):
			p.scopeStatement(node, e)
			return
		}
		switch node.Kind {
		case ast.KindExpressionStatement:
			if isStatementListItem(node) {
				p.statementStarts[p.tokenStart(node)] = true
			}
		case ast.KindThrowStatement:
			if node.Expression() != nil {
				p.throwStatement(node, e)
				return
			}
		}
		// A nested function or class body is not part of the generator, so
		// yield* is not valid there. Only nested function declarations are
		// projected, as Effects of their own.
		if ast.IsFunctionLike(node) || ast.IsClassLike(node) {
			e.effect = false
		}
	}
	p.visitChildren(node, e)
}

// Computed names execute where their object or class is defined, while
// member bodies and initializers keep their separate source environments.
func (p *projector) rememberComputedNames(node *ast.Node, e env) {
	node.ForEachChild(func(member *ast.Node) bool {
		name := member.Name()
		if name != nil && name.Kind == ast.KindComputedPropertyName {
			if p.computedNameEnvs == nil {
				p.computedNameEnvs = make(map[*ast.Node]env)
			}
			if _, found := p.computedNameEnvs[name]; !found {
				p.computedNameEnvs[name] = e
			}
		}
		return false
	})
}

// spannedForm returns the lowering of node when node is a form the parser
// writes as a helper call or a marked statement over the form's own source
// span: join, fork, try and its operations, a concurrent for, a hatch call, a
// catch expression, a pipe, and a pipe topic. Such a node is not source text,
// yet only its own lowering renders it, so visit and the pattern printer
// (synth.go) both ask here: a form added to this list is lowered wherever it
// stands, including beside an is test that binds names.
func (p *projector) spannedForm(node *ast.Node) func(e env) {
	switch {
	case isFiberHelper(node, "$join", 1):
		return func(e env) { p.join(node, e) }
	case isForkOwner(node):
		return func(e env) { p.forkOwner(node, e) }
	case isFiberHelper(node, "$try", 1):
		return func(e env) { p.tryValue(node, e) }
	case isFiberHelper(node, "$forConcurrent", 3):
		return func(e env) { p.forConcurrent(node, e) }
	case tryOperationHelper(node) != "":
		return func(e env) { p.tryOperation(node, e) }
	case awaitOperationHelper(node) != "":
		return func(env) { p.retiredAwaitOperation(node) }
	case p.isHatchCall(node):
		return func(e env) { p.hatchCall(node, e) }
	case isRetiredCatchStatement(node):
		return func(env) { p.retiredCatchStatement(node) }
	case isCatchExpression(node):
		return func(e env) { p.catchExpression(node, e) }
	case isPipeExpression(node):
		return func(e env) { p.pipeExpression(node, e) }
	case formsIsTopic(node):
		return func(env) { p.pipeTopic(node) }
	case isDurableHandoffCall(node):
		return func(e env) { p.durableHandoff(node, e) }
	}
	return nil
}

// visitChildren walks node's children in order.
func (p *projector) visitChildren(node *ast.Node, e env) {
	if ast.IsObjectLiteralExpression(node) {
		p.rememberComputedNames(node, e)
	}
	if node.Kind == ast.KindBlock {
		p.visitList(node.Statements(), e)
		return
	}
	node.ForEachChild(func(child *ast.Node) bool {
		p.visit(child, e)
		return false
	})
}

// visitList walks nodes in order.
func (p *projector) visitList(nodes []*ast.Node, e env) {
	for _, node := range nodes {
		if parser.VibeLangMatchCacheDeclaration(node) == nil && !isPatternHoist(node) {
			continue
		}
		owner := node.Parent
		if owner == nil || owner.Kind != ast.KindBlock || len(nodes) != len(owner.Statements()) {
			break
		}
		start := p.tokenStart(owner)
		if start >= len(p.text) || p.text[start] != '{' {
			break
		}
		w := &printer{p: p, names: map[string]string{}}
		w.blockContents(owner, nodes, e)
		p.synthesizedChunks(owner, w.chunks, start+1, owner.End()-1)
		return
	}
	for _, node := range nodes {
		p.visit(node, e)
	}
}

// Pattern declarations share their source span with the later is expression.
// Render their block once, as for match-cache declarations, so the binding
// declaration cannot replace text inside the call that contains its pattern.
func isPatternHoist(node *ast.Node) bool {
	if !ast.IsVariableStatement(node) {
		return false
	}
	for _, declaration := range node.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes {
		if declaration.Flags&ast.NodeFlagsVibeLangPatternHoist != 0 {
			return true
		}
	}
	return false
}

// formResolver answers the form decisions the projection needs from the
// file's syntax alone: a lambda's or method's form, a block param's
// placement, and whether an argument passes by name (L1). *Resolver
// (forms_resolve.go) implements it over the generated forms table.
type formResolver interface {
	Lambda(fn *ast.Node) Decision
	Block(call *ast.Node) Decision
	Argument(expr *ast.Node) Decision
}

// newFormResolver returns the resolver for file over the embedded forms
// table, or over an empty table if the embedded one does not read, so every
// decision falls back to L1's defaults.
func newFormResolver(file *ast.SourceFile) formResolver {
	table, err := DefaultTable()
	if err != nil {
		table = NewTable(Header{}, nil, nil)
	}
	return NewResolver(file, table)
}

// isEffectMethod reports whether method, a method of a class with a body,
// is an Effect function: one written effect (VIP-1). A method with no
// modifier is plain, whatever its class implements and whatever it returns.
func (p *projector) isEffectMethod(method *ast.Node) bool {
	m := method.AsMethodDeclaration()
	if method.Body() == nil || m.AsteriskToken != nil || ast.HasSyntacticModifier(method, ast.ModifierFlagsAsync) {
		return false
	}
	return method.Flags&ast.NodeFlagsVibeLangEffect != 0
}

// isStatementListItem reports whether statement sits in a list of
// statements, where a statement that starts with ( continues the previous
// line unless it starts with a semicolon. The body of an if, a loop, or a
// label follows a ) or a keyword, which ends no statement, and there a
// semicolon would end the body as an empty statement (TS1313).
func isStatementListItem(statement *ast.Node) bool {
	switch statement.Parent.Kind {
	case ast.KindBlock, ast.KindSourceFile, ast.KindCaseClause, ast.KindDefaultClause, ast.KindModuleBlock:
		return true
	}
	return false
}

// isProjectedFunction reports whether node is a function declaration the
// projector lowers itself, as an Effect function when written effect and as
// a plain one otherwise: one with a braced body that is neither async nor a
// generator.
func isProjectedFunction(node *ast.Node) bool {
	if node.Kind != ast.KindFunctionDeclaration || node.Flags&ast.NodeFlagsReparsed != 0 {
		return false
	}
	fn := node.AsFunctionDeclaration()
	return fn.Body != nil && fn.AsteriskToken == nil && !ast.HasSyntacticModifier(node, ast.ModifierFlagsAsync)
}

// functionDeclaration lowers a function declaration with a body. Written
// effect, the body is an Effect: `function f(p) { return $gen(function* () {
// body }) }`, and stock TypeScript infers or checks f's Effect<A, E, R> from
// the generator. A contract with an infer channel (D57) wraps the generator
// in $contract instead of annotating. With no modifier the function is plain
// (VIP-1) and its body is the TypeScript written. Keep the declaration
// itself: nested and block-local Effect functions must hoist even when called
// before their line or declared after a return (S21-70), just as in the fork
// lowering.
func (p *projector) functionDeclaration(node *ast.Node) {
	p.functionLike(node, node.Body())
}

// functionLike lowers fn, a function declaration or a method with body, as
// functionDeclaration says.
func (p *projector) functionLike(fn *ast.Node, body *ast.Node) {
	writtenEffect := fn.Flags&ast.NodeFlagsVibeLangEffect != 0
	open := p.tokenStart(body)
	closing := body.End() - 1
	if open >= len(p.text) || p.text[open] != '{' || closing <= open || p.text[closing] != '}' {
		// An unterminated body; TypeScript reports the syntax error itself.
		return
	}
	returnType := fn.Type()
	kind := contractOf(returnType)
	// A named or imported return alias cannot erase a written kind (VIP-1).
	if writtenEffect && kind == contractPlain {
		kind = contractEffect
	}
	if !writtenEffect {
		// A function with no modifier is plain (VIP-1): its body is
		// TypeScript's, and an Effect return annotation is only its type.
		plain := kind == contractPlain
		kind = contractPlain
		if !plain {
			fn.ForEachChild(func(child *ast.Node) bool {
				if child != body {
					p.visit(child, env{})
				}
				return false
			})
			p.visitList(body.Statements(), env{})
			return
		}
	}
	fn.ForEachChild(func(child *ast.Node) bool {
		if child != body && child != returnType {
			p.visit(child, env{})
		}
		return false
	})
	switch kind {
	case contractPlain:
		p.checkPlainContractEffects(fn)
		p.visit(returnType, env{})
		p.visitList(body.Statements(), env{})
		return
	case contractInfer:
		// function f(p): A!infer E { body }
		// function f(p) { return $contract<A, $Infer, never>()($gen(function* () { body }))}
		colon := p.colonBefore(returnType)
		if colon < 0 {
			p.unprojected(returnType)
			return
		}
		self := selfArg(body)
		if fn.Kind == ast.KindArrowFunction {
			// The contract's edit runs up to the body, over the arrow's =>.
			self = lintArrowContract(self)
		}
		p.plan.mark(editContract, partOpen, colon, p.tokenStart(returnType), self)
		p.effectType(returnType, true /*slotsOnly*/)
		p.plan.mark(editContract, partMiddle, returnType.End(), open, self)
		p.visitList(body.Statements(), p.bodyEnv(fn, body))
		p.plan.mark(editContract, partClose, closing+1, closing+1, self)
		return
	}
	if returnType != nil {
		p.visit(returnType, env{})
	}
	p.plan.mark(editEffectBody, partOpen, open+1, open+1, selfArg(body))
	p.visitList(body.Statements(), p.bodyEnv(fn, body))
	p.plan.mark(editEffectBody, partClose, closing, closing, "")
}

// bodyEnv returns the env of fn's Effect body. A function declaration or a
// method without a return annotation whose body returns no value has the
// TypeScript return type void, even when every path throws, and the fork's
// A is that type; its throws must not make A never.
func (p *projector) bodyEnv(fn *ast.Node, body *ast.Node) env {
	e := newEffectEnv()
	if (fn.Kind == ast.KindFunctionDeclaration || fn.Kind == ast.KindMethodDeclaration) && fn.Type() == nil && !returnsValue(body) {
		e.voidFail = true
	}
	return e
}

// returnsValue reports whether body has a return statement with a value,
// outside the functions and classes nested in it.
func returnsValue(body *ast.Node) bool {
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		switch {
		case node.Kind == ast.KindReturnStatement:
			return node.Expression() != nil
		case ast.IsFunctionLike(node) || ast.IsClassLike(node):
			return false
		}
		return node.ForEachChild(visit)
	}
	return body.ForEachChild(visit)
}

// selfArg returns the arg of an Effect body whose code refers to this, so
// its generator receives the function's this: "self", or "".
func selfArg(body *ast.Node) string {
	if usesThis(body) {
		return "self"
	}
	return ""
}

// usesThis reports whether body refers to this, looking into arrow
// functions, which share their enclosing function's this, but not into
// other functions or classes.
func usesThis(body *ast.Node) bool {
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		switch {
		case node.Kind == ast.KindThisKeyword:
			return true
		case node.Kind == ast.KindArrowFunction:
		case ast.IsFunctionLike(node) || ast.IsClassLike(node):
			return false
		}
		return node.ForEachChild(visit)
	}
	return body.ForEachChild(visit)
}

// contractKind says what a function's return annotation makes of its body.
type contractKind uint8

const (
	// contractNone: no annotation; an effect function's A, E, R are inferred.
	contractNone contractKind = iota
	// contractEffect: an Effect contract that the body is checked against.
	contractEffect
	// contractInfer: an A!E!R contract with an infer channel (D57).
	contractInfer
	// contractPlain: a plain type.
	contractPlain
)

// contractOf classifies a function's return annotation.
func contractOf(returnType *ast.Node) contractKind {
	switch {
	case returnType == nil:
		return contractNone
	case isEffectType(returnType) || isWrittenEffectReference(returnType):
		for _, slot := range returnType.TypeArguments() {
			if slot.Kind == ast.KindInferType {
				return contractInfer
			}
		}
		return contractEffect
	}
	return contractPlain
}

// isInferReturnContract reports whether t is a function's whole return
// annotation `infer _`, which makes the function plain, with the return type
// TypeScript infers from its body.
func isInferReturnContract(t *ast.Node) bool {
	fn := t.Parent
	return t.Kind == ast.KindInferType && fn != nil && ast.IsFunctionLikeDeclaration(fn) && fn.Type() == t
}

// isWrittenEffectReference reports whether t is Effect<...> or
// Effect.Effect<...> written as a type reference: the prelude's Effect type.
func isWrittenEffectReference(t *ast.Node) bool {
	if t.Kind != ast.KindTypeReference {
		return false
	}
	name := t.AsTypeReferenceNode().TypeName
	switch name.Kind {
	case ast.KindIdentifier:
		if name.Text() != "Effect" {
			return false
		}
		decl := formsTypeBinding(name, name.Text())
		if decl == nil {
			return true
		}
		// A written Effect module import occupies the namespace/value meaning,
		// while the transitional bare type still names the prelude alias.
		if decl.Kind == ast.KindImportSpecifier {
			imported := name.Text()
			if property := decl.AsImportSpecifier().PropertyName; property != nil {
				imported = property.Text()
			}
			if formsModuleSpecifier(decl) == "effect" && imported == "Effect" {
				return true
			}
		}
		if decl.Kind == ast.KindNamespaceImport && formsModuleSpecifier(decl) == "effect/Effect" {
			return true
		}
		return (&Resolver{}).isEffectTypeNode(t, 0)
	case ast.KindQualifiedName:
		q := name.AsQualifiedName()
		return q.Right.Text() == "Effect" && q.Left.Kind == ast.KindIdentifier && q.Left.Text() == "Effect" && (&Resolver{}).isEffectTypeNode(t, 0)
	}
	return false
}

// colonBefore returns the position of the : that introduces annotation, or -1.
// Comments may stand between the two: the colon is the last one before the
// annotation from which only trivia leads to it, and it ends the annotation's
// leading trivia.
func (p *projector) colonBefore(annotation *ast.Node) int {
	start := p.tokenStart(annotation)
	for i := start - 1; i >= 0 && i >= annotation.Pos()-1; i-- {
		if p.text[i] == ':' && scanner.SkipTrivia(p.text, i+1) == start {
			return i
		}
	}
	return -1
}

// isRunnableCall reports whether call runs where it stands. Synthesized
// calls belong to VibeLang forms that have rules of their own, and import()
// and super() are not calls of a function.
func isRunnableCall(call *ast.Node) bool {
	if call.Flags&ast.NodeFlagsReparsed != 0 {
		return false
	}
	callee := call.Expression().Kind
	return callee != ast.KindImportKeyword && callee != ast.KindSuperKeyword
}

// forkCall lowers the keyword fork x in an Effect body to
// `(yield* $run($scoped(fork)(x)))`: the fiber starts where the keyword
// stands, and the region around it owns the fiber. The operand is the value
// written, so a call in it is the program the fiber runs. A fork that begins
// an expression statement in a statement list starts with a semicolon,
// because VibeLang code omits semicolons and a line that starts with ( would
// otherwise continue the previous one.
func (p *projector) forkCall(call *ast.Node, e env) {
	start := p.tokenStart(call)
	if p.statementStarts[start] {
		p.plan.insert(start, ";")
		delete(p.statementStarts, start)
	}
	p.plan.mark(editRun, partOpen, start, start, "")
	scoped := p.isBlockFork(call, e)
	if scoped {
		p.plan.mark(editScoped, partOpen, start, start, "")
		p.plan.witness(p.tokenStart(call.Expression()), helperRef("$scoped")+"(")
		p.plan.witness(call.Expression().End(), ")")
	}
	if p.names.declared["fork"] || p.names.topLevel["fork"] {
		// The keyword's callee is the prelude's fork whatever the file
		// declares (rule H5): reach it through the prelude's own import.
		callee := call.Expression()
		p.plan.replace(p.tokenStart(callee), callee.End(), p.names.prelude("fork"))
	} else {
		p.visit(call.Expression(), e)
	}
	// The parser represents `fork program` as a call without source
	// parentheses. Supply them around its operand.
	bare := len(call.Arguments()) == 1 && blockArgument(call) == nil &&
		scanner.SkipTrivia(p.text, call.Expression().End()) == p.tokenStart(call.Arguments()[0])
	if bare {
		p.plan.replace(call.Expression().End(), p.tokenStart(call.Arguments()[0]), "(")
	}
	p.callArguments(call, e)
	if bare {
		p.plan.insert(call.End(), ")")
	}
	if scoped {
		p.plan.mark(editScoped, partClose, call.End(), call.End(), "")
	}
	p.plan.mark(editRun, partClose, call.End(), call.End(), "")
}

// isBlockFork reports whether call, in an Effect body, is the prelude's fork:
// the region around it owns the fiber, so the fork's Scope leaves R (D19,
// D408). A lambda's expression body is such a region too (D353).
func (p *projector) isBlockFork(call *ast.Node, e env) bool {
	return e.frame != nil && p.isPreludeForkCall(call)
}

// isKeywordFork reports whether call is the keyword fork x or fork { … },
// whose callee the parser marks an intrinsic: the prelude's fork whatever a
// scope declares (rule H5, D391).
func isKeywordFork(call *ast.Node) bool {
	callee := call.Expression()
	return ast.IsIdentifier(callee) && callee.Text() == "fork" && callee.Flags&ast.NodeFlagsVibeLangIntrinsic != 0
}

// isPreludeForkCall reports whether call calls the prelude's fork: the
// keyword form always, and fork(x) where the name means the prelude's.
func (p *projector) isPreludeForkCall(call *ast.Node) bool {
	callee := call.Expression()
	return ast.IsIdentifier(callee) && callee.Text() == "fork" && (isKeywordFork(call) || p.isPreludeFork())
}

// isPreludeFork reports whether the name fork means the prelude's fork in
// this file, or the runtime's imported by name.
func (p *projector) isPreludeFork() bool {
	if from, ok := p.names.importedFrom["fork"]; ok {
		return from == "vibelang-runtime" && p.names.declarations["fork"] == 1
	}
	return !p.names.declared["fork"]
}

// isCompletionReturn reports whether node is a return the parser wrote for
// a do expression's completion value (D187), which has no return keyword
// of its own in the source.
func (p *projector) isCompletionReturn(node *ast.Node) bool {
	expression := node.Expression()
	start := p.tokenStart(node)
	return expression != nil && !startsWord(p.text[start:], "return") && p.tokenStart(expression) == start
}

// isModuleMember reports whether callee is a member of one of effect's
// modules, such as Effect.currentSpan: a namespace's member is a function
// or a value, never a method, so a call of it with no arguments can go
// through $value, which runs an Effect value (D90).
func (p *projector) isModuleMember(callee *ast.Node) bool {
	if callee.Kind != ast.KindPropertyAccessExpression || callee.QuestionDotToken() != nil {
		return false
	}
	receiver := callee.Expression()
	if receiver.Kind != ast.KindIdentifier || receiver.Flags&ast.NodeFlagsReparsed != 0 {
		return false
	}
	name := receiver.Text()
	if from, ok := p.names.importedFrom[name]; ok {
		return (from == "effect" || strings.HasPrefix(from, "effect/")) && p.names.declarations[name] == 1
	}
	return preludeNames[name] && !builtinGlobals[name] && !p.names.declared[name] && name[0] >= 'A' && name[0] <= 'Z'
}

// isEffectQualifiedModule reports whether node, a member access or a
// qualified name, is Effect.<module> for one of effectQualifiedModules
// through the implicit Effect. A written Effect, imported or declared at any
// depth, keeps its TypeScript meaning, which has no such member (VIP-14).
func (p *projector) isEffectQualifiedModule(node *ast.Node) bool {
	var left, right *ast.Node
	switch node.Kind {
	case ast.KindPropertyAccessExpression:
		if node.QuestionDotToken() != nil {
			return false
		}
		left, right = node.Expression(), node.Name()
	case ast.KindQualifiedName:
		left, right = node.AsQualifiedName().Left, node.AsQualifiedName().Right
	default:
		return false
	}
	return ast.IsIdentifier(left) && left.Text() == "Effect" && left.Flags&ast.NodeFlagsReparsed == 0 &&
		ast.IsIdentifier(right) && right.Flags&ast.NodeFlagsReparsed == 0 && effectQualifiedModules[right.Text()] &&
		!p.names.declared["Effect"] && !p.names.topLevel["Effect"]
}

// mayBeServiceKey reports whether receiver, the object of a member call, is
// a pinned Context key export, or a name that may hold a key. The pinned
// table recognizes package keys through aliases, including namespace
// members. $use leaves other values unchanged by a structural type/runtime
// test; no name alone is taken as proof of a service lookup.
func (p *projector) mayBeServiceKey(receiver *ast.Node) bool {
	if p.pinnedContextKey(receiver) {
		return true
	}
	if receiver.Kind != ast.KindIdentifier || receiver.Flags&ast.NodeFlagsReparsed != 0 {
		return false
	}
	name := receiver.Text()
	if name == "" || name[0] < 'A' || name[0] > 'Z' {
		return false
	}
	if p.services[name] != nil {
		return true
	}
	if from, ok := p.names.importedFrom[name]; ok {
		// effect's modules are namespaces; a key from a package is a member of one.
		return from != "effect" && !strings.HasPrefix(from, "effect/")
	}
	return !(preludeNames[name] || builtinGlobals[name] || javaScriptGlobals[name]) || p.names.declared[name]
}

// javaScriptGlobals are global objects whose members are plain functions,
// never service keys.
var javaScriptGlobals = map[string]bool{
	"Math": true, "JSON": true, "Object": true, "Promise": true, "Date": true, "Reflect": true, "Proxy": true, "Map": true,
	"Set": true, "WeakMap": true, "WeakSet": true, "Error": true, "Intl": true, "Atomics": true, "ArrayBuffer": true,
	"Uint8Array": true, "TextEncoder": true, "TextDecoder": true, "URL": true, "Buffer": true,
}

// throwStatement lowers `throw x` in an Effect body to
// `return yield* $fail(x)`, which adds x's type to the function's errors,
// or, where A must stay void (env.voidFail), to
// `return (yield* $fail(x)) as void`.
func (p *projector) throwStatement(node *ast.Node, e env) {
	start := p.tokenStart(node)
	if p.text[start:min(start+len("throw"), len(p.text))] != "throw" {
		p.unprojected(node)
		return
	}
	expression := node.Expression()
	// Replace the space after throw too: `$fail(x)`, not `$fail( x)`.
	arg := ""
	if e.voidFail {
		arg = "void"
	}
	p.plan.mark(editFail, partOpen, start, p.tokenStart(expression), arg)
	p.visit(expression, e)
	p.plan.mark(editFail, partClose, expression.End(), expression.End(), arg)
}

// unprojected records that node, a node the parser synthesized for a VibeLang
// form, has no lowering here. Its source passes through unchanged, so stock
// TypeScript will usually report a syntax error there too; EK9001 says why.
func (p *projector) unprojected(node *ast.Node) {
	if node.Kind == ast.KindReadonlyKeyword || node.Kind == ast.KindAbstractKeyword || p.reported[p.statement] {
		return
	}
	p.reported[p.statement] = true
	start := scanner.SkipTrivia(p.text, node.Pos())
	end := max(node.End(), start)
	p.diagnostics = append(p.diagnostics, Diagnostic{
		Start:   start,
		Length:  end - start,
		Code:    CodeUnprojectedForm,
		Message: "The TypeScript 7 mapper does not lower this VibeLang form yet; TypeScript sees its source text unchanged.",
	})
}

// tokenStart returns the position of node's first token, after its leading
// trivia.
func (p *projector) tokenStart(node *ast.Node) int {
	return scanner.GetTokenPosOfNode(node, p.file, false /*includeJSDoc*/)
}

// writtenTryMarks records every expression written under try, so the mark
// survives the reparse that follows blanking the keyword: a call runs only
// where try was written (VIP-5).
func writtenTryMarks(file *ast.SourceFile, text string) []tryOperandMark {
	var marks []tryOperandMark
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Flags&ast.NodeFlagsVibeLangTry != 0 {
			marks = append(marks, tryOperandMark{node.Kind, scanner.SkipTrivia(text, node.Pos()), node.End()})
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
	return marks
}
