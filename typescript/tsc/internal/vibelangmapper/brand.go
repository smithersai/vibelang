package vibelangmapper

import (
	"cmp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
)

// VIP-83 diagnostic codes reported by the brand pre-projection pass, under EK.
const (
	// CodeBrandNominalIs marks `x is Name` where Name is a nominal brand with no runtime predicate.
	CodeBrandNominalIs = 8301
	// CodeBrandExportDefault marks `export default brand Name = ...`.
	CodeBrandExportDefault = 8302
	// CodeBrandInvalidDecl marks an incomplete or generic `brand` declaration.
	CodeBrandInvalidDecl = 8303
	// CodeBrandImpurePredicate marks `try`, `await`, or `throw` inside a `where` predicate.
	CodeBrandImpurePredicate = 8304
	// CodeBrandIncompatibleComposition marks `brand Name = A & B` whose local operands have different base types.
	CodeBrandIncompatibleComposition = 8306
)

// brandKind classifies a VIP-83 `brand` declaration.
type brandKind uint8

const (
	brandKindNominal brandKind = iota
	brandKindSubtype
	brandKindRefined
	brandKindComposed
)

// brandToken is one lexical token scanned by TypeScript's scanner with
// precomputed delimiter matching so the pre-projection pass runs in O(N).
type brandToken struct {
	kind                 ast.Kind
	start                int
	end                  int
	text                 string
	lineBreak            bool
	matchIdx             int
	isControlHeaderParen bool
}

// brandOperand is one operand of a composed `brand Name = A & B` declaration.
type brandOperand struct {
	name  string
	start int
	end   int
}

// brandDecl records a parsed `[export] [global] brand Name = ...` declaration.
type brandDecl struct {
	startPos int
	endPos   int

	startTokIdx int
	endTokIdx   int // exclusive

	exported    bool
	exportStart int
	exportEnd   int

	defaultExport bool
	global        bool

	name      string
	nameStart int
	nameEnd   int

	baseStart int
	baseEnd   int
	baseText  string

	hasWhere     bool
	predStart    int
	predEnd      int
	predStartIdx int
	predEndIdx   int // inclusive

	operands []brandOperand
	kind     brandKind
	invalid  bool
}

// brandIsRewrite records a single `expr is Name` narrowing expression to rewrite
// into `Name.is(expr)`.
type brandIsRewrite struct {
	startPos  int // start byte offset of expr
	endPos    int // end byte offset of Name
	lhsStart  int // start byte offset of expr
	lhsEnd    int // end byte offset of expr
	nameStart int // start byte offset of Name
	nameEnd   int // end byte offset of Name
}

// brandRewrite is the result of the VIP-83 pre-projection pass over one file.
type brandRewrite struct {
	text        string
	segments    []spanmap.Segment
	diagnostics []Diagnostic
	changed     bool
	spanMap     *spanmap.SpanMap
}

// mapPos maps a byte offset in the rewritten text back to the original text.
func (r *brandRewrite) mapPos(pos int) int {
	if !r.changed || len(r.segments) == 0 {
		return pos
	}
	if r.spanMap == nil {
		r.spanMap = spanmap.New(r.segments)
	}
	orig, _ := r.spanMap.VirtualToOriginalPosition(core.TextPos(pos))
	return int(orig)
}

// mapDiagnostic maps a diagnostic in rewritten-text coordinates back to
// original-source coordinates.
func (r *brandRewrite) mapDiagnostic(d Diagnostic) Diagnostic {
	if !r.changed || len(r.segments) == 0 {
		return d
	}
	if r.spanMap == nil {
		r.spanMap = spanmap.New(r.segments)
	}
	mapped, _ := r.spanMap.VirtualToOriginalSpan(core.NewTextRange(d.Start, d.Start+d.Length))
	d.Start = mapped.Pos()
	d.Length = max(0, mapped.End()-mapped.Pos())
	return d
}

// mapPurity maps FunctionPurity offsets from rewritten-text coordinates back to
// original-source coordinates.
func (r *brandRewrite) mapPurity(entries []FunctionPurity) []FunctionPurity {
	if !r.changed || len(r.segments) == 0 || len(entries) == 0 {
		return entries
	}
	out := slices.Clone(entries)
	for i := range out {
		out[i].Start = r.mapPos(out[i].Start)
		out[i].End = r.mapPos(out[i].End)
		out[i].NameStart = r.mapPos(out[i].NameStart)
		out[i].NameEnd = r.mapPos(out[i].NameEnd)
	}
	return out
}

// rewriteBrands runs the VIP-83 token pre-projection pass over text.
// It uses TypeScript's scanner so strings, comments, template literals, and
// regular expressions are never corrupted, and builds an exact span map from
// the rewritten text back to text.
func rewriteBrands(text string, ctx FileContext) brandRewrite {
	if !strings.Contains(text, "brand") {
		return brandRewrite{text: text}
	}
	jsx := virtualExtension(ctx) == ".tsx"
	tokens := scanBrandTokens(text, jsx)
	if len(tokens) == 0 {
		return brandRewrite{text: text}
	}

	var diagnostics []Diagnostic
	var decls []brandDecl
	brands := map[string]*brandDecl{}

	// Pass 1: locate all `[export] [global] brand Name = ...` declarations.
	parenDepth, bracketDepth := 0, 0
	for i := 0; i < len(tokens); {
		if parenDepth == 0 && bracketDepth == 0 && isBrandDeclStart(tokens, i) {
			if decl, next, diags, ok := parseBrandDecl(tokens, i, text); ok {
				diagnostics = append(diagnostics, diags...)
				decls = append(decls, decl)
				i = next
				continue
			}
		}
		switch tokens[i].kind {
		case ast.KindOpenParenToken:
			parenDepth++
		case ast.KindCloseParenToken:
			if parenDepth > 0 {
				parenDepth--
			}
		case ast.KindOpenBracketToken:
			bracketDepth++
		case ast.KindCloseBracketToken:
			if bracketDepth > 0 {
				bracketDepth--
			}
		}
		i++
	}

	if len(decls) == 0 && len(diagnostics) == 0 {
		return brandRewrite{text: text}
	}

	// Register valid brands in declaration order for subtype/composition/narrowing lookup.
	for i := range decls {
		if !decls[i].invalid {
			brands[decls[i].name] = &decls[i]
		}
	}

	// Classify each brand declaration now that all local brands are known.
	for i := range decls {
		d := &decls[i]
		if d.invalid {
			continue
		}
		switch {
		case d.hasWhere:
			d.kind = brandKindRefined
		case len(d.operands) >= 2:
			d.kind = brandKindComposed
			checkComposedBaseCompatibility(d, brands, &diagnostics)
		case isKnownLocalBrand(d.baseText, brands, d.name):
			d.kind = brandKindSubtype
		default:
			d.kind = brandKindNominal
		}
	}

	// Pass 2: locate `expr is Name` narrowing expressions referencing local brands.
	// Build a lookup of token ranges occupied by brand declaration heads (everything
	// except `where` predicate bodies, which may contain `expr is OtherBrand`).
	inBrandHead := make([]bool, len(tokens))
	for _, d := range decls {
		headEnd := d.endTokIdx
		if d.hasWhere && d.predStartIdx > 0 {
			headEnd = d.predStartIdx
		}
		for k := d.startTokIdx; k < headEnd && k < len(tokens); k++ {
			inBrandHead[k] = true
		}
	}

	var isRewrites []brandIsRewrite
	if len(brands) > 0 {
		typeCtx := markTypeContextTokens(tokens)
		for i := 1; i+1 < len(tokens); i++ {
			if inBrandHead[i] || typeCtx[i] {
				continue
			}
			tok := tokens[i]
			if tok.kind != ast.KindIsKeyword || tok.lineBreak {
				continue
			}
			next := tokens[i+1]
			if next.kind != ast.KindIdentifier || next.lineBreak {
				continue
			}
			// Do not match constructor pattern `x is Name(...)`.
			if i+2 < len(tokens) && tokens[i+2].kind == ast.KindOpenParenToken {
				continue
			}
			if tokens[i-1].kind == ast.KindDotToken || tokens[i-1].kind == ast.KindQuestionDotToken {
				continue
			}
			brandInfo, known := brands[next.text]
			if !known {
				continue
			}
			lhsIdx, ok := findIsExpressionLHSStart(tokens, i)
			if !ok {
				continue
			}
			if isTypeScriptTypePredicate(tokens, lhsIdx, typeCtx) {
				continue
			}
			if jsx && lhsIdx > 0 && tokens[lhsIdx-1].kind == ast.KindGreaterThanToken {
				continue
			}
			if isNominalOnlyBrand(brandInfo, brands) {
				diagnostics = append(diagnostics, Diagnostic{
					Start:   tokens[lhsIdx].start,
					Length:  next.end - tokens[lhsIdx].start,
					Code:    CodeBrandNominalIs,
					Message: "Cannot narrow with `is` on nominal brand `" + brandInfo.name + "`; nominal brands have no runtime predicate — construct explicitly with `" + brandInfo.name + "(x)`.",
				})
				continue
			}
			isRewrites = append(isRewrites, brandIsRewrite{
				startPos:  tokens[lhsIdx].start,
				endPos:    next.end,
				lhsStart:  tokens[lhsIdx].start,
				lhsEnd:    tokens[i-1].end,
				nameStart: next.start,
				nameEnd:   next.end,
			})
		}
	}

	// Render the rewritten text and exact span map.
	words := wordsOf(text)
	usedHelpers := map[string]bool{}
	freshHelper := func(base string) string {
		candidate := "__" + base
		if !words[candidate] && !usedHelpers[candidate] {
			usedHelpers[candidate] = true
			return candidate
		}
		for n := 1; ; n++ {
			c := "__" + base + "_" + strconv.Itoa(n)
			if !words[c] && !usedHelpers[c] {
				usedHelpers[c] = true
				return c
			}
		}
	}

	// Sort rewrites by startPos ascending, outer (longer) first when sharing startPos.
	slices.SortFunc(isRewrites, func(a, b brandIsRewrite) int {
		if c := cmp.Compare(a.startPos, b.startPos); c != 0 {
			return c
		}
		return cmp.Compare(b.endPos, a.endPos)
	})

	// Build top-level rewrite items (brand decls and non-nested `is` rewrites).
	emitter := &brandEmitter{
		orig:        text,
		ctx:         ctx,
		brands:      brands,
		isRewrites:  isRewrites,
		freshHelper: freshHelper,
	}
	emitter.emitDocument(decls)

	slices.SortFunc(diagnostics, func(a, b Diagnostic) int {
		return cmp.Compare(a.Start, b.Start)
	})

	return brandRewrite{
		text:        emitter.out.String(),
		segments:    emitter.segments,
		diagnostics: diagnostics,
		changed:     true,
	}
}

// brandEmitter writes the pre-projected text and builds verbatim spanmap segments.
type brandEmitter struct {
	orig        string
	ctx         FileContext
	brands      map[string]*brandDecl
	isRewrites  []brandIsRewrite
	freshHelper func(string) string
	out         strings.Builder
	segments    []spanmap.Segment
}

func (e *brandEmitter) writeSynth(s string) {
	e.out.WriteString(s)
}

func (e *brandEmitter) writeSource(start, end int) {
	if end <= start {
		return
	}
	vStart := core.TextPos(e.out.Len())
	e.out.WriteString(e.orig[start:end])
	vEnd := core.TextPos(e.out.Len())
	if n := len(e.segments); n > 0 && e.segments[n-1].Kind == spanmap.KindVerbatim &&
		e.segments[n-1].VirtualEnd == vStart && e.segments[n-1].OriginalEnd == core.TextPos(start) {
		e.segments[n-1].VirtualEnd = vEnd
		e.segments[n-1].OriginalEnd = core.TextPos(end)
		return
	}
	e.segments = append(e.segments, spanmap.Segment{
		VirtualStart:  vStart,
		VirtualEnd:    vEnd,
		OriginalStart: core.TextPos(start),
		OriginalEnd:   core.TextPos(end),
		Kind:          spanmap.KindVerbatim,
		Features:      spanmap.FeatureAll,
	})
}

func (e *brandEmitter) emitDocument(decls []brandDecl) {
	cursor := 0
	for i := range decls {
		d := &decls[i]
		if d.startPos < cursor {
			continue
		}
		e.emitRange(cursor, d.startPos)
		e.emitBrandDecl(d)
		cursor = d.endPos
	}
	e.emitRange(cursor, len(e.orig))
}

// emitRange emits original text in [from, to), applying any `expr is Brand`
// rewrites wholly contained within [from, to), including nested ones.
func (e *brandEmitter) emitRange(from, to int) {
	if to <= from {
		return
	}
	cursor := from
	for _, rw := range e.isRewrites {
		if rw.startPos < cursor {
			continue
		}
		if rw.startPos >= to {
			break
		}
		if rw.endPos > to {
			continue
		}
		e.writeSource(cursor, rw.startPos)
		e.writeSource(rw.nameStart, rw.nameEnd)
		e.writeSynth(".is(")
		e.emitRange(rw.lhsStart, rw.lhsEnd)
		e.writeSynth(")")
		cursor = rw.endPos
	}
	e.writeSource(cursor, to)
}

func (e *brandEmitter) brandKey(name string) string {
	if e.ctx.ModuleKey == "" {
		return name
	}
	return e.ctx.ModuleKey + "#" + name
}

func (e *brandEmitter) emitBrandDecl(d *brandDecl) {
	if d.invalid {
		// Replace an invalid/incomplete brand declaration with spaces (keeping newlines)
		// so downstream parsing doesn't cascade confusing syntax errors on top of EK8303.
		e.writeSynth(erasedText(e.orig[d.startPos:d.endPos], false))
		return
	}

	exportValue := d.exported && !d.defaultExport
	emitExportPrefix := func(first bool) {
		if !exportValue {
			return
		}
		if first {
			e.writeSource(d.exportStart, d.exportEnd)
			e.writeSynth(" ")
		} else {
			e.writeSynth("export ")
		}
	}

	key := e.brandKey(d.name)

	switch d.kind {
	case brandKindNominal:
		// type Name = Brand.Branded<Base, "key">; const Name = Brand.nominal<Name>();
		emitExportPrefix(true)
		e.writeSynth("type ")
		e.writeSource(d.nameStart, d.nameEnd)
		e.writeSynth(" = Brand.Branded<")
		e.writeSource(d.baseStart, d.baseEnd)
		e.writeSynth(", " + strconv.Quote(key) + ">; ")
		emitExportPrefix(false)
		e.writeSynth("const ")
		e.writeSource(d.nameStart, d.nameEnd)
		e.writeSynth(" = Brand.nominal<" + d.name + ">();")

	case brandKindSubtype:
		// type Sub = Parent & Brand.Brand<"key">;
		// const __Sub = Brand.nominal<Sub>();
		// const Sub: { (value: Parent): Sub; readonly brand: Brand.Constructor<Sub> } =
		//   Object.assign((value: Parent): Sub => value as Sub, { brand: __Sub });
		helper := e.freshHelper(d.name)
		emitExportPrefix(true)
		e.writeSynth("type ")
		e.writeSource(d.nameStart, d.nameEnd)
		e.writeSynth(" = ")
		e.writeSource(d.baseStart, d.baseEnd)
		e.writeSynth(" & Brand.Brand<" + strconv.Quote(key) + ">; const " + helper + " = Brand.nominal<" + d.name + ">(); ")
		emitExportPrefix(false)
		e.writeSynth("const ")
		e.writeSource(d.nameStart, d.nameEnd)
		e.writeSynth(": { (value: " + d.baseText + "): " + d.name + "; readonly brand: Brand.Constructor<" + d.name + "> } = Object.assign((value: " + d.baseText + "): " + d.name + " => value as " + d.name + ", { brand: " + helper + " });")

	case brandKindRefined:
		// type Name = Brand.Branded<Base, "key">; (or Base & Brand.Brand<"key"> if Base is a local brand)
		// const __Name = Brand.make<Name>(pred);
		// const Name = Object.assign(
		//   (value: Base) => Effect.fromResult(__Name.result(value)),
		//   { is: __Name.is, option: __Name.option, result: __Name.result, unsafe: __Name, brand: __Name },
		// );
		helper := e.freshHelper(d.name)
		emitExportPrefix(true)
		e.writeSynth("type ")
		e.writeSource(d.nameStart, d.nameEnd)
		if isKnownLocalBrand(d.baseText, e.brands, d.name) {
			e.writeSynth(" = ")
			e.writeSource(d.baseStart, d.baseEnd)
			e.writeSynth(" & Brand.Brand<" + strconv.Quote(key) + ">; ")
		} else {
			e.writeSynth(" = Brand.Branded<")
			e.writeSource(d.baseStart, d.baseEnd)
			e.writeSynth(", " + strconv.Quote(key) + ">; ")
		}
		e.writeSynth("const " + helper + ": Brand.Constructor<" + d.name + "> = Brand.make<" + d.name + ">(")
		e.emitRange(d.predStart, d.predEnd)
		e.writeSynth("); ")
		emitExportPrefix(false)
		e.writeSynth("const ")
		e.writeSource(d.nameStart, d.nameEnd)
		e.writeSynth(" = Object.assign((value: " + d.baseText + ") => Effect.fromResult(" + helper + ".result(value)), { is: " + helper + ".is, option: " + helper + ".option, result: " + helper + ".result, unsafe: " + helper + ", brand: " + helper + " });")

	case brandKindComposed:
		// type Name = A & B;
		// const __Name: Brand.Constructor<Name> = Brand.all(A.brand, B.brand);
		// const Name = Object.assign(
		//   (value: <base>) => Effect.fromResult(__Name.result(value)),
		//   { is: __Name.is, option: __Name.option, result: __Name.result, unsafe: __Name, brand: __Name },
		// );
		helper := e.freshHelper(d.name)
		emitExportPrefix(true)
		e.writeSynth("type ")
		e.writeSource(d.nameStart, d.nameEnd)
		e.writeSynth(" = ")
		e.writeSource(d.baseStart, d.baseEnd)
		e.writeSynth("; const " + helper + ": Brand.Constructor<" + d.name + "> = Brand.all(")
		for i, op := range d.operands {
			if i > 0 {
				e.writeSynth(", ")
			}
			e.writeSource(op.start, op.end)
			if b, ok := e.brands[op.name]; !ok || b.kind != brandKindNominal {
				e.writeSynth(".brand")
			}
		}
		e.writeSynth("); ")
		emitExportPrefix(false)
		e.writeSynth("const ")
		e.writeSource(d.nameStart, d.nameEnd)
		paramType := composedParamType(d, e.brands)
		if isNominalOnlyBrand(d, e.brands) {
			e.writeSynth(" = Object.assign((value: " + paramType + "): " + d.name + " => value as " + d.name + ", { brand: " + helper + " });")
		} else {
			e.writeSynth(" = Object.assign((value: " + paramType + ") => Effect.fromResult(" + helper + ".result(value)), { is: " + helper + ".is, option: " + helper + ".option, result: " + helper + ".result, unsafe: " + helper + ", brand: " + helper + " });")
		}
	}
}

// isKnownLocalBrand reports whether baseText names another brand declared in this file.
func isKnownLocalBrand(baseText string, brands map[string]*brandDecl, self string) bool {
	if baseText == self {
		return false
	}
	_, ok := brands[baseText]
	return ok
}

// rootBaseType resolves the underlying non-brand base type of a locally declared brand.
func rootBaseType(d *brandDecl, brands map[string]*brandDecl, seen map[string]bool) string {
	if d == nil || seen[d.name] {
		return ""
	}
	seen[d.name] = true
	if d.kind == brandKindComposed {
		var common string
		for _, op := range d.operands {
			b, ok := brands[op.name]
			if !ok {
				return ""
			}
			r := rootBaseType(b, brands, seen)
			if r == "" {
				return ""
			}
			if common == "" {
				common = r
			} else if common != r {
				return ""
			}
		}
		return common
	}
	if parent, ok := brands[d.baseText]; ok {
		return rootBaseType(parent, brands, seen)
	}
	return strings.TrimSpace(d.baseText)
}

// composedParamType returns the constructor parameter type for a composed brand:
// the shared concrete base type when all operands are locally known, or
// Brand.Unbranded<Name> when any operand is imported/external.
func composedParamType(d *brandDecl, brands map[string]*brandDecl) string {
	if base := rootBaseType(d, brands, map[string]bool{}); base != "" {
		return base
	}
	return "Brand.Unbranded<" + d.name + ">"
}

// checkComposedBaseCompatibility reports EK8306 when two locally declared
// operands of `brand Name = A & B` resolve to different known base types.
func checkComposedBaseCompatibility(d *brandDecl, brands map[string]*brandDecl, diagnostics *[]Diagnostic) {
	var firstBase string
	var firstName string
	for _, op := range d.operands {
		b, ok := brands[op.name]
		if !ok {
			continue
		}
		base := rootBaseType(b, brands, map[string]bool{})
		if base == "" {
			continue
		}
		if firstBase == "" {
			firstBase = base
			firstName = op.name
		} else if base != firstBase {
			*diagnostics = append(*diagnostics, Diagnostic{
				Start:   d.baseStart,
				Length:  d.baseEnd - d.baseStart,
				Code:    CodeBrandIncompatibleComposition,
				Message: "Composed brand `" + d.name + "` combines `" + firstName + "` (base `" + firstBase + "`) and `" + op.name + "` (base `" + base + "`), which do not share a common base type.",
			})
			return
		}
	}
}

// isNominalOnlyBrand reports whether b has no runtime refinement predicate
// (neither directly nor through any locally-known composed operand or parent).
func isNominalOnlyBrand(b *brandDecl, brands map[string]*brandDecl) bool {
	return isNominalOnlyBrandRec(b, brands, map[string]bool{})
}

func isNominalOnlyBrandRec(b *brandDecl, brands map[string]*brandDecl, seen map[string]bool) bool {
	if b == nil || seen[b.name] {
		return true
	}
	seen[b.name] = true
	switch b.kind {
	case brandKindRefined:
		return false
	case brandKindNominal:
		return true
	case brandKindSubtype:
		return true
	case brandKindComposed:
		for _, op := range b.operands {
			child, ok := brands[op.name]
			if !ok {
				// External operand may be refined; allow `is` narrowing.
				return false
			}
			if !isNominalOnlyBrandRec(child, brands, seen) {
				return false
			}
		}
		return true
	}
	return false
}

// scanBrandTokens tokenizes text with TypeScript's scanner, properly handling
// strings, comments, nested template literals, and regular expression literals.
func scanBrandTokens(text string, jsx bool) []brandToken {
	s := scanner.NewScanner()
	s.SetScriptTarget(core.ScriptTargetESNext)
	if jsx {
		s.SetLanguageVariant(core.LanguageVariantJSX)
	}
	s.SetText(text)

	type templateEntry struct {
		braceDepth int
		headIdx    int
	}

	var tokens []brandToken
	var parenStack []int
	var parenIsCtrl []bool
	var bracketStack []int
	var braceStack []int
	var braceIsBlock []bool
	var templateStack []templateEntry

	for {
		kind := s.Scan()
		if kind == ast.KindEndOfFile {
			break
		}

		// Continue a template literal when closing its ${ ... } interpolation.
		if kind == ast.KindCloseBraceToken && len(templateStack) > 0 && len(braceStack) == templateStack[len(templateStack)-1].braceDepth {
			kind = s.ReScanTemplateToken(false)
			idx := len(tokens)
			tok := brandToken{
				kind:      kind,
				start:     s.TokenStart(),
				end:       s.TokenEnd(),
				text:      text[s.TokenStart():s.TokenEnd()],
				lineBreak: s.HasPrecedingLineBreak(),
				matchIdx:  -1,
			}
			if kind == ast.KindTemplateTail {
				entry := templateStack[len(templateStack)-1]
				templateStack = templateStack[:len(templateStack)-1]
				tokens[entry.headIdx].matchIdx = idx
				tok.matchIdx = entry.headIdx
			}
			tokens = append(tokens, tok)
			continue
		}

		// Disambiguate regular expression literals from division operators.
		if (kind == ast.KindSlashToken || kind == ast.KindSlashEqualsToken) && canStartRegex(tokens, braceIsBlock) {
			mark := s.Mark()
			reKind := s.ReScanSlashToken(false)
			if reKind == ast.KindRegularExpressionLiteral && s.TokenFlags()&ast.TokenFlagsUnterminated == 0 {
				kind = reKind
			} else {
				s.Rewind(mark)
			}
		}

		idx := len(tokens)
		tok := brandToken{
			kind:      kind,
			start:     s.TokenStart(),
			end:       s.TokenEnd(),
			text:      text[s.TokenStart():s.TokenEnd()],
			lineBreak: s.HasPrecedingLineBreak(),
			matchIdx:  -1,
		}

		switch kind {
		case ast.KindOpenParenToken:
			isCtrl := isControlParenOpen(tokens)
			tok.isControlHeaderParen = isCtrl
			parenStack = append(parenStack, idx)
			parenIsCtrl = append(parenIsCtrl, isCtrl)
		case ast.KindCloseParenToken:
			if n := len(parenStack); n > 0 {
				openIdx := parenStack[n-1]
				isCtrl := parenIsCtrl[n-1]
				parenStack = parenStack[:n-1]
				parenIsCtrl = parenIsCtrl[:n-1]
				tokens[openIdx].matchIdx = idx
				tok.matchIdx = openIdx
				tok.isControlHeaderParen = isCtrl
			}
		case ast.KindOpenBracketToken:
			bracketStack = append(bracketStack, idx)
		case ast.KindCloseBracketToken:
			if n := len(bracketStack); n > 0 {
				openIdx := bracketStack[n-1]
				bracketStack = bracketStack[:n-1]
				tokens[openIdx].matchIdx = idx
				tok.matchIdx = openIdx
			}
		case ast.KindOpenBraceToken:
			braceStack = append(braceStack, idx)
			braceIsBlock = append(braceIsBlock, isBlockBraceOpen(tokens))
		case ast.KindCloseBraceToken:
			if n := len(braceStack); n > 0 {
				openIdx := braceStack[n-1]
				braceStack = braceStack[:n-1]
				braceIsBlock = braceIsBlock[:n-1]
				tokens[openIdx].matchIdx = idx
				tok.matchIdx = openIdx
			}
		case ast.KindTemplateHead:
			templateStack = append(templateStack, templateEntry{braceDepth: len(braceStack), headIdx: idx})
		}

		tokens = append(tokens, tok)
	}
	return tokens
}

func isControlHeaderKeyword(k ast.Kind) bool {
	switch k {
	case ast.KindIfKeyword, ast.KindWhileKeyword, ast.KindForKeyword, ast.KindWithKeyword, ast.KindSwitchKeyword, ast.KindCatchKeyword:
		return true
	}
	return false
}

func isControlParenOpen(tokens []brandToken) bool {
	n := len(tokens)
	if n == 0 {
		return false
	}
	prev := tokens[n-1]
	if isControlHeaderKeyword(prev.kind) {
		return true
	}
	// Handle `for await (` and `for try (`
	if n >= 2 && (prev.kind == ast.KindAwaitKeyword || prev.kind == ast.KindTryKeyword) && tokens[n-2].kind == ast.KindForKeyword {
		return true
	}
	return false
}

func isBlockBraceOpen(tokens []brandToken) bool {
	if len(tokens) == 0 {
		return true
	}
	prev := tokens[len(tokens)-1]
	switch prev.kind {
	case ast.KindEqualsToken, ast.KindOpenParenToken, ast.KindOpenBracketToken,
		ast.KindCommaToken, ast.KindColonToken, ast.KindQuestionToken,
		ast.KindReturnKeyword, ast.KindThrowKeyword, ast.KindYieldKeyword,
		ast.KindAmpersandAmpersandToken, ast.KindBarBarToken, ast.KindQuestionQuestionToken,
		ast.KindPlusToken, ast.KindMinusToken, ast.KindExclamationToken:
		return false
	}
	return true
}

func canStartRegex(tokens []brandToken, _ []bool) bool {
	if len(tokens) == 0 {
		return true
	}
	prev := tokens[len(tokens)-1]
	switch prev.kind {
	case ast.KindCloseParenToken:
		return prev.isControlHeaderParen
	case ast.KindCloseBraceToken:
		if prev.matchIdx >= 0 && prev.matchIdx > 0 {
			before := tokens[prev.matchIdx-1].kind
			if before == ast.KindEqualsToken || before == ast.KindOpenParenToken || before == ast.KindOpenBracketToken ||
				before == ast.KindCommaToken || before == ast.KindReturnKeyword || before == ast.KindColonToken {
				return false
			}
		}
		return true
	case ast.KindIdentifier, ast.KindPrivateIdentifier,
		ast.KindNumericLiteral, ast.KindBigIntLiteral, ast.KindStringLiteral,
		ast.KindNoSubstitutionTemplateLiteral, ast.KindTemplateTail, ast.KindRegularExpressionLiteral,
		ast.KindTrueKeyword, ast.KindFalseKeyword, ast.KindNullKeyword,
		ast.KindThisKeyword, ast.KindSuperKeyword,
		ast.KindCloseBracketToken, ast.KindPlusPlusToken, ast.KindMinusMinusToken:
		return false
	case ast.KindReturnKeyword, ast.KindThrowKeyword, ast.KindCaseKeyword,
		ast.KindDeleteKeyword, ast.KindVoidKeyword, ast.KindTypeOfKeyword,
		ast.KindYieldKeyword, ast.KindAwaitKeyword, ast.KindInKeyword,
		ast.KindInstanceOfKeyword, ast.KindOfKeyword, ast.KindNewKeyword,
		ast.KindElseKeyword, ast.KindDoKeyword, ast.KindTryKeyword,
		ast.KindIsKeyword:
		return true
	}
	// Contextual keywords that are identifiers in expression position cannot start regex.
	if prev.kind >= ast.KindFirstContextualKeyword && prev.kind <= ast.KindLastContextualKeyword {
		return false
	}
	return true
}

// isBrandDeclStart reports whether token index i is at a valid statement start
// for a contextual `brand` declaration.
func isBrandDeclStart(tokens []brandToken, i int) bool {
	if i == 0 {
		return true
	}
	if tokens[i].lineBreak {
		return true
	}
	switch tokens[i-1].kind {
	case ast.KindSemicolonToken, ast.KindOpenBraceToken, ast.KindCloseBraceToken:
		return true
	}
	return false
}

// parseBrandDecl attempts to parse `[export [default]] [global] brand Name = Base [where pred]`
// starting at token index i.
func parseBrandDecl(tokens []brandToken, i int, text string) (brandDecl, int, []Diagnostic, bool) {
	n := len(tokens)
	pos := i
	var decl brandDecl
	decl.startTokIdx = i
	decl.startPos = tokens[i].start

	if pos < n && tokens[pos].kind == ast.KindExportKeyword {
		decl.exported = true
		decl.exportStart = tokens[pos].start
		decl.exportEnd = tokens[pos].end
		pos++
		if pos < n && tokens[pos].kind == ast.KindDefaultKeyword && !tokens[pos].lineBreak {
			decl.defaultExport = true
			pos++
		}
	}

	if pos < n && (tokens[pos].kind == ast.KindGlobalKeyword || (tokens[pos].kind == ast.KindIdentifier && tokens[pos].text == "global")) {
		if pos+1 < n && tokens[pos+1].kind == ast.KindIdentifier && tokens[pos+1].text == "brand" && !tokens[pos+1].lineBreak {
			if pos == i || !tokens[pos].lineBreak {
				decl.global = true
				pos++
			}
		}
	}

	if pos >= n || tokens[pos].kind != ast.KindIdentifier || tokens[pos].text != "brand" {
		return brandDecl{}, i, nil, false
	}
	if pos > i && tokens[pos].lineBreak {
		return brandDecl{}, i, nil, false
	}
	brandTokIdx := pos
	pos++

	// Contextual rule: Name must be an identifier on the SAME line as `brand`.
	if pos >= n || tokens[pos].kind != ast.KindIdentifier || tokens[pos].lineBreak {
		return brandDecl{}, i, nil, false
	}
	decl.name = tokens[pos].text
	decl.nameStart = tokens[pos].start
	decl.nameEnd = tokens[pos].end
	pos++

	var diags []Diagnostic

	// Detect unsupported generic brand declarations: `brand Name<T> = ...` (EK8303).
	if pos < n && tokens[pos].kind == ast.KindLessThanToken && !tokens[pos].lineBreak {
		afterAngle, ok := skipBalancedAngle(tokens, pos)
		if !ok || afterAngle >= n || tokens[afterAngle].kind != ast.KindEqualsToken {
			return brandDecl{}, i, nil, false
		}
		diags = append(diags, Diagnostic{
			Start:   tokens[pos].start,
			Length:  tokens[afterAngle-1].end - tokens[pos].start,
			Code:    CodeBrandInvalidDecl,
			Message: "Generic `brand` declarations are not supported yet.",
		})
		decl.invalid = true
		pos = afterAngle
	}

	if pos >= n || tokens[pos].kind != ast.KindEqualsToken {
		return brandDecl{}, i, nil, false
	}
	if decl.defaultExport {
		diags = append(diags, Diagnostic{
			Start:   tokens[i].start,
			Length:  tokens[brandTokIdx].end - tokens[i].start,
			Code:    CodeBrandExportDefault,
			Message: "`export default brand` is not allowed; declare `brand " + decl.name + " = ...` and `export { " + decl.name + " as default }`.",
		})
	}
	pos++ // consume '='

	// Parse base type expression until `where`, `;`, `}`, EOF, or statement newline.
	baseStartIdx := pos
	parenD, brackD, braceD, angleD := 0, 0, 0, 0
	var topAmps []int
	for pos < n {
		tok := tokens[pos]
		if parenD == 0 && brackD == 0 && braceD == 0 && angleD == 0 {
			if pos > baseStartIdx {
				if tok.kind == ast.KindIdentifier && tok.text == "where" {
					break
				}
				if tok.kind == ast.KindSemicolonToken || tok.kind == ast.KindCloseBraceToken {
					break
				}
				if tok.lineBreak && !isTypePrevContinuation(tokens[pos-1].kind) && !isTypeNextContinuation(tok.kind) {
					break
				}
				if tok.kind == ast.KindAmpersandToken {
					topAmps = append(topAmps, pos)
				}
			} else {
				if tok.kind == ast.KindSemicolonToken || tok.kind == ast.KindCloseBraceToken ||
					(tok.lineBreak && (isStatementKeywordNotType(tok.kind) || (tok.kind == ast.KindIdentifier && tok.text == "where"))) {
					break
				}
			}
		}
		switch tok.kind {
		case ast.KindOpenParenToken:
			parenD++
		case ast.KindCloseParenToken:
			if parenD > 0 {
				parenD--
			}
		case ast.KindOpenBracketToken:
			brackD++
		case ast.KindCloseBracketToken:
			if brackD > 0 {
				brackD--
			}
		case ast.KindOpenBraceToken:
			braceD++
		case ast.KindCloseBraceToken:
			if braceD > 0 {
				braceD--
			}
		case ast.KindLessThanToken:
			angleD++
		case ast.KindGreaterThanToken:
			if angleD > 0 {
				angleD--
			}
		case ast.KindGreaterThanGreaterThanToken:
			angleD = max(0, angleD-2)
		case ast.KindGreaterThanGreaterThanGreaterThanToken:
			angleD = max(0, angleD-3)
		}
		pos++
	}

	baseEndIdx := pos - 1
	if baseEndIdx < baseStartIdx {
		diags = append(diags, Diagnostic{
			Start:   tokens[i].start,
			Length:  tokens[pos-1].end - tokens[i].start,
			Code:    CodeBrandInvalidDecl,
			Message: "Incomplete `brand` declaration: expected a base type after `=`.",
		})
		decl.invalid = true
	} else {
		decl.baseStart = tokens[baseStartIdx].start
		decl.baseEnd = tokens[baseEndIdx].end
		decl.baseText = text[decl.baseStart:decl.baseEnd]
		if len(topAmps) > 0 {
			if ops, ok := parseComposedOperands(tokens, baseStartIdx, baseEndIdx, topAmps, text); ok {
				decl.operands = ops
			}
		}
	}

	// Optional `where` refinement predicate.
	if pos < n && tokens[pos].kind == ast.KindIdentifier && tokens[pos].text == "where" {
		decl.hasWhere = true
		whereIdx := pos
		pos++
		predStartIdx := pos
		predEndIdx, nextPos, ok := scanWherePredicate(tokens, predStartIdx)
		if !ok {
			diags = append(diags, Diagnostic{
				Start:   tokens[whereIdx].start,
				Length:  tokens[whereIdx].end - tokens[whereIdx].start,
				Code:    CodeBrandInvalidDecl,
				Message: "Incomplete `brand` declaration: expected a refinement predicate after `where`.",
			})
			decl.invalid = true
		} else {
			decl.predStartIdx = predStartIdx
			decl.predEndIdx = predEndIdx
			decl.predStart = tokens[predStartIdx].start
			decl.predEnd = tokens[predEndIdx].end
			pos = nextPos
			// VIP-83 EK8304: predicate must be pure (no try, await, or throw).
			for k := predStartIdx; k <= predEndIdx; k++ {
				if k > predStartIdx && (tokens[k-1].kind == ast.KindDotToken || tokens[k-1].kind == ast.KindQuestionDotToken) {
					continue
				}
				switch tokens[k].kind {
				case ast.KindTryKeyword, ast.KindAwaitKeyword, ast.KindThrowKeyword:
					diags = append(diags, Diagnostic{
						Start:   tokens[k].start,
						Length:  tokens[k].end - tokens[k].start,
						Code:    CodeBrandImpurePredicate,
						Message: "A `brand` `where` predicate must be synchronous and pure: `" + tokens[k].text + "` is not allowed here.",
					})
				}
			}
		}
	}

	// Consume an optional trailing semicolon as part of the declaration span.
	if pos < n && tokens[pos].kind == ast.KindSemicolonToken {
		decl.endPos = tokens[pos].end
		pos++
	} else {
		decl.endPos = tokens[pos-1].end
	}
	decl.endTokIdx = pos
	return decl, pos, diags, true
}

func skipBalancedAngle(tokens []brandToken, start int) (int, bool) {
	depth := 0
	for i := start; i < len(tokens); i++ {
		switch tokens[i].kind {
		case ast.KindLessThanToken:
			depth++
		case ast.KindGreaterThanToken:
			depth--
			if depth == 0 {
				return i + 1, true
			}
		case ast.KindGreaterThanGreaterThanToken:
			depth -= 2
			if depth <= 0 {
				return i + 1, depth == 0
			}
		case ast.KindGreaterThanGreaterThanGreaterThanToken:
			depth -= 3
			if depth <= 0 {
				return i + 1, depth == 0
			}
		case ast.KindSemicolonToken, ast.KindOpenBraceToken, ast.KindCloseBraceToken:
			return 0, false
		}
	}
	return 0, false
}

func isTypePrevContinuation(k ast.Kind) bool {
	switch k {
	case ast.KindAmpersandToken, ast.KindBarToken, ast.KindCommaToken,
		ast.KindEqualsToken, ast.KindQuestionToken, ast.KindColonToken,
		ast.KindExtendsKeyword, ast.KindReadonlyKeyword, ast.KindKeyOfKeyword,
		ast.KindTypeOfKeyword, ast.KindUniqueKeyword, ast.KindInferKeyword,
		ast.KindInKeyword, ast.KindOutKeyword, ast.KindNewKeyword,
		ast.KindAssertsKeyword, ast.KindIsKeyword, ast.KindDotToken:
		return true
	}
	return false
}

func isTypeNextContinuation(k ast.Kind) bool {
	switch k {
	case ast.KindAmpersandToken, ast.KindBarToken, ast.KindExtendsKeyword,
		ast.KindQuestionToken, ast.KindColonToken:
		return true
	}
	return false
}

func isStatementKeywordNotType(k ast.Kind) bool {
	switch k {
	case ast.KindConstKeyword, ast.KindLetKeyword, ast.KindVarKeyword,
		ast.KindFunctionKeyword, ast.KindClassKeyword, ast.KindInterfaceKeyword,
		ast.KindEnumKeyword, ast.KindExportKeyword, ast.KindImportKeyword,
		ast.KindIfKeyword, ast.KindForKeyword, ast.KindWhileKeyword,
		ast.KindDoKeyword, ast.KindSwitchKeyword, ast.KindReturnKeyword,
		ast.KindThrowKeyword, ast.KindTryKeyword, ast.KindBreakKeyword,
		ast.KindContinueKeyword, ast.KindDebuggerKeyword:
		return true
	}
	return false
}

// parseComposedOperands splits `A & B & C` into operands when every operand is
// a value-level identifier or dotted property chain (`Foo` or `Mod.Foo`).
func parseComposedOperands(tokens []brandToken, baseStartIdx, baseEndIdx int, amps []int, text string) ([]brandOperand, bool) {
	bounds := make([][2]int, 0, len(amps)+1)
	lo := baseStartIdx
	for _, a := range amps {
		bounds = append(bounds, [2]int{lo, a - 1})
		lo = a + 1
	}
	bounds = append(bounds, [2]int{lo, baseEndIdx})

	ops := make([]brandOperand, 0, len(bounds))
	for _, b := range bounds {
		if b[1] < b[0] {
			return nil, false
		}
		// Must be Identifier ('.' Identifier)*
		for k := b[0]; k <= b[1]; k++ {
			if (k-b[0])%2 == 0 {
				if tokens[k].kind != ast.KindIdentifier {
					return nil, false
				}
			} else {
				if tokens[k].kind != ast.KindDotToken {
					return nil, false
				}
			}
		}
		if (b[1]-b[0])%2 != 0 {
			return nil, false
		}
		start, end := tokens[b[0]].start, tokens[b[1]].end
		ops = append(ops, brandOperand{
			name:  text[start:end],
			start: start,
			end:   end,
		})
	}
	return ops, len(ops) >= 2
}

// scanWherePredicate scans the predicate expression following `where`.
// Returns (predEndIdx inclusive, nextPos, ok).
func scanWherePredicate(tokens []brandToken, start int) (int, int, bool) {
	n := len(tokens)
	if start >= n {
		return 0, start, false
	}
	if tokens[start].kind == ast.KindSemicolonToken || tokens[start].kind == ast.KindCloseBraceToken {
		return 0, start, false
	}

	pos := start

	// Form 1: function(...) { ... }
	if tokens[pos].kind == ast.KindFunctionKeyword {
		pos++
		if pos < n && tokens[pos].kind == ast.KindIdentifier {
			pos++
		}
		if pos < n && tokens[pos].kind == ast.KindOpenParenToken && tokens[pos].matchIdx >= 0 {
			pos = tokens[pos].matchIdx + 1
		}
		// Skip optional return type annotation until '{'.
		for pos < n && tokens[pos].kind != ast.KindOpenBraceToken {
			if tokens[pos].kind == ast.KindSemicolonToken {
				return 0, start, false
			}
			pos++
		}
		if pos < n && tokens[pos].kind == ast.KindOpenBraceToken && tokens[pos].matchIdx >= 0 {
			endIdx := tokens[pos].matchIdx
			return endIdx, endIdx + 1, true
		}
		return 0, start, false
	}

	// Form 2: arrow function `(params) [: Ret] => body` or `ident => body`
	bodyStart := -1
	if tokens[pos].kind == ast.KindOpenParenToken && tokens[pos].matchIdx >= 0 {
		afterParen := tokens[pos].matchIdx + 1
		arrowIdx := findArrowAfterParams(tokens, afterParen)
		if arrowIdx >= 0 {
			bodyStart = arrowIdx + 1
		}
	} else if tokens[pos].kind == ast.KindIdentifier && pos+1 < n && tokens[pos+1].kind == ast.KindEqualsGreaterThanToken && !tokens[pos+1].lineBreak {
		bodyStart = pos + 2
	}

	if bodyStart >= 0 {
		if bodyStart >= n {
			return 0, start, false
		}
		if tokens[bodyStart].kind == ast.KindOpenBraceToken && tokens[bodyStart].matchIdx >= 0 {
			endIdx := tokens[bodyStart].matchIdx
			return endIdx, endIdx + 1, true
		}
		pos = bodyStart
	}

	// Expression body (either arrow expression body or direct predicate expression).
	parenD, brackD, braceD := 0, 0, 0
	for pos < n {
		tok := tokens[pos]
		if parenD == 0 && brackD == 0 && braceD == 0 && pos > start {
			if tok.kind == ast.KindSemicolonToken || tok.kind == ast.KindCloseBraceToken {
				break
			}
			if tok.lineBreak && !isExprPrevContinuation(tokens[pos-1].kind) && !isExprNextContinuation(tok.kind) {
				break
			}
		}
		switch tok.kind {
		case ast.KindOpenParenToken:
			parenD++
		case ast.KindCloseParenToken:
			if parenD == 0 {
				// Unmatched ')' belongs to an enclosing expression.
				if pos == start {
					return 0, start, false
				}
				return pos - 1, pos, true
			}
			parenD--
		case ast.KindOpenBracketToken:
			brackD++
		case ast.KindCloseBracketToken:
			if brackD == 0 {
				if pos == start {
					return 0, start, false
				}
				return pos - 1, pos, true
			}
			brackD--
		case ast.KindOpenBraceToken:
			braceD++
		case ast.KindCloseBraceToken:
			if braceD > 0 {
				braceD--
			}
		}
		pos++
	}

	if pos <= start {
		return 0, start, false
	}
	return pos - 1, pos, true
}

func findArrowAfterParams(tokens []brandToken, afterParen int) int {
	n := len(tokens)
	if afterParen >= n {
		return -1
	}
	if tokens[afterParen].kind == ast.KindEqualsGreaterThanToken && !tokens[afterParen].lineBreak {
		return afterParen
	}
	// Optional return type annotation `: Type =>`
	if tokens[afterParen].kind != ast.KindColonToken {
		return -1
	}
	parenD, brackD, braceD, angleD := 0, 0, 0, 0
	for i := afterParen + 1; i < n; i++ {
		tok := tokens[i]
		if parenD == 0 && brackD == 0 && braceD == 0 && angleD == 0 {
			if tok.kind == ast.KindEqualsGreaterThanToken {
				return i
			}
			if tok.kind == ast.KindSemicolonToken || tok.kind == ast.KindOpenBraceToken {
				return -1
			}
		}
		switch tok.kind {
		case ast.KindOpenParenToken:
			parenD++
		case ast.KindCloseParenToken:
			if parenD > 0 {
				parenD--
			}
		case ast.KindOpenBracketToken:
			brackD++
		case ast.KindCloseBracketToken:
			if brackD > 0 {
				brackD--
			}
		case ast.KindOpenBraceToken:
			braceD++
		case ast.KindCloseBraceToken:
			if braceD > 0 {
				braceD--
			}
		case ast.KindLessThanToken:
			angleD++
		case ast.KindGreaterThanToken:
			if angleD > 0 {
				angleD--
			}
		}
	}
	return -1
}

func isExprPrevContinuation(k ast.Kind) bool {
	switch k {
	case ast.KindEqualsGreaterThanToken,
		ast.KindAmpersandAmpersandToken, ast.KindBarBarToken, ast.KindQuestionQuestionToken,
		ast.KindPlusToken, ast.KindMinusToken, ast.KindAsteriskToken, ast.KindSlashToken,
		ast.KindPercentToken, ast.KindAsteriskAsteriskToken,
		ast.KindEqualsEqualsToken, ast.KindExclamationEqualsToken,
		ast.KindEqualsEqualsEqualsToken, ast.KindExclamationEqualsEqualsToken,
		ast.KindLessThanToken, ast.KindLessThanEqualsToken,
		ast.KindGreaterThanToken, ast.KindGreaterThanEqualsToken,
		ast.KindAmpersandToken, ast.KindBarToken, ast.KindCaretToken,
		ast.KindLessThanLessThanToken, ast.KindGreaterThanGreaterThanToken, ast.KindGreaterThanGreaterThanGreaterThanToken,
		ast.KindQuestionToken, ast.KindColonToken, ast.KindCommaToken,
		ast.KindDotToken, ast.KindQuestionDotToken,
		ast.KindExclamationToken, ast.KindTildeToken,
		ast.KindTypeOfKeyword, ast.KindVoidKeyword, ast.KindInstanceOfKeyword,
		ast.KindInKeyword, ast.KindIsKeyword:
		return true
	}
	return false
}

func isExprNextContinuation(k ast.Kind) bool {
	switch k {
	case ast.KindDotToken, ast.KindQuestionDotToken,
		ast.KindAmpersandAmpersandToken, ast.KindBarBarToken, ast.KindQuestionQuestionToken,
		ast.KindQuestionToken, ast.KindColonToken,
		ast.KindEqualsEqualsToken, ast.KindExclamationEqualsToken,
		ast.KindEqualsEqualsEqualsToken, ast.KindExclamationEqualsEqualsToken,
		ast.KindLessThanToken, ast.KindLessThanEqualsToken,
		ast.KindGreaterThanToken, ast.KindGreaterThanEqualsToken,
		ast.KindAmpersandToken, ast.KindBarToken, ast.KindCaretToken,
		ast.KindInstanceOfKeyword, ast.KindInKeyword:
		return true
	}
	return false
}

// markTypeContextTokens marks tokens inside type-only declarations (`type X = ...`
// and `interface X { ... }`) so TypeScript type predicates like
// `type Guard = (x: unknown) => x is Positive` are never rewritten.
func markTypeContextTokens(tokens []brandToken) []bool {
	n := len(tokens)
	inType := make([]bool, n)
	parenD, brackD := 0, 0
	for i := 0; i < n; {
		tok := tokens[i]
		if parenD == 0 && brackD == 0 && isBrandDeclStart(tokens, i) {
			pos := i
			if pos < n && tokens[pos].kind == ast.KindExportKeyword {
				pos++
			}
			if pos < n && tokens[pos].kind == ast.KindDeclareKeyword && !tokens[pos].lineBreak {
				pos++
			}
			// `interface Name ... { ... }`
			if pos < n && tokens[pos].kind == ast.KindInterfaceKeyword && (pos == i || !tokens[pos].lineBreak) {
				if pos+1 < n && tokens[pos+1].kind == ast.KindIdentifier && !tokens[pos+1].lineBreak {
					j := pos + 2
					for j < n && tokens[j].kind != ast.KindOpenBraceToken {
						if tokens[j].kind == ast.KindSemicolonToken {
							break
						}
						j++
					}
					if j < n && tokens[j].kind == ast.KindOpenBraceToken && tokens[j].matchIdx >= 0 {
						end := tokens[j].matchIdx
						for k := pos; k <= end; k++ {
							inType[k] = true
						}
						i = end + 1
						continue
					}
				}
			}
			// `type Name [<...>] = ...`
			if pos < n && tokens[pos].kind == ast.KindTypeKeyword && (pos == i || !tokens[pos].lineBreak) {
				if pos+1 < n && tokens[pos+1].kind == ast.KindIdentifier && !tokens[pos+1].lineBreak {
					j := pos + 2
					if j < n && tokens[j].kind == ast.KindLessThanToken {
						if after, ok := skipBalancedAngle(tokens, j); ok {
							j = after
						}
					}
					if j < n && tokens[j].kind == ast.KindEqualsToken {
						j++
						tParen, tBrack, tBrace, tAngle := 0, 0, 0, 0
						startRHS := j
						for j < n {
							t := tokens[j]
							if tParen == 0 && tBrack == 0 && tBrace == 0 && tAngle == 0 && j > startRHS {
								if t.kind == ast.KindSemicolonToken || t.kind == ast.KindCloseBraceToken {
									break
								}
								if t.lineBreak && !isTypePrevContinuation(tokens[j-1].kind) && !isTypeNextContinuation(t.kind) &&
									tokens[j-1].kind != ast.KindEqualsGreaterThanToken {
									break
								}
							}
							switch t.kind {
							case ast.KindOpenParenToken:
								tParen++
							case ast.KindCloseParenToken:
								if tParen > 0 {
									tParen--
								}
							case ast.KindOpenBracketToken:
								tBrack++
							case ast.KindCloseBracketToken:
								if tBrack > 0 {
									tBrack--
								}
							case ast.KindOpenBraceToken:
								tBrace++
							case ast.KindCloseBraceToken:
								if tBrace > 0 {
									tBrace--
								}
							case ast.KindLessThanToken:
								tAngle++
							case ast.KindGreaterThanToken:
								if tAngle > 0 {
									tAngle--
								}
							case ast.KindGreaterThanGreaterThanToken:
								tAngle = max(0, tAngle-2)
							case ast.KindGreaterThanGreaterThanGreaterThanToken:
								tAngle = max(0, tAngle-3)
							}
							j++
						}
						for k := pos; k < j; k++ {
							inType[k] = true
						}
						i = j
						continue
					}
				}
			}
		}

		switch tok.kind {
		case ast.KindOpenParenToken:
			parenD++
		case ast.KindCloseParenToken:
			if parenD > 0 {
				parenD--
			}
		case ast.KindOpenBracketToken:
			brackD++
		case ast.KindCloseBracketToken:
			if brackD > 0 {
				brackD--
			}
		}
		i++
	}
	return inType
}

// isTypeScriptTypePredicate reports whether `lhs is Brand` starting at lhsIdx
// is a TypeScript type predicate (`): x is Brand`, `: asserts x is Brand`,
// `const f: (x: unknown) => x is Brand = ...`, etc.) rather than a runtime
// narrowing expression.
func isTypeScriptTypePredicate(tokens []brandToken, lhsIdx int, typeCtx []bool) bool {
	if lhsIdx <= 0 {
		return false
	}
	prev := tokens[lhsIdx-1]
	// `asserts x is Brand`
	if prev.kind == ast.KindAssertsKeyword {
		return true
	}
	// `): x is Brand` (return type annotation, unless inside a ternary `cond ? (a) : x is Brand`)
	if prev.kind == ast.KindColonToken && lhsIdx >= 2 && tokens[lhsIdx-2].kind == ast.KindCloseParenToken {
		return !hasUnmatchedTernaryBefore(tokens, lhsIdx-1)
	}
	// `(x: unknown) => x is Brand` inside a variable/parameter type annotation or type argument
	if prev.kind == ast.KindEqualsGreaterThanToken && lhsIdx >= 2 && tokens[lhsIdx-2].kind == ast.KindCloseParenToken {
		openParen := tokens[lhsIdx-2].matchIdx
		if openParen < 0 {
			return false
		}
		before := openParen - 1
		// Skip optional generic parameter list `<T>(...) => ...`
		if before >= 0 && tokens[before].kind == ast.KindGreaterThanToken {
			if startAngle := findMatchingOpenAngleBackwards(tokens, before); startAngle >= 0 {
				before = startAngle - 1
			}
		}
		if before < 0 {
			return false
		}
		if typeCtx[before] {
			return true
		}
		switch tokens[before].kind {
		case ast.KindLessThanToken, ast.KindAsKeyword, ast.KindSatisfiesKeyword:
			return true
		case ast.KindColonToken:
			return isTypeAnnotationColon(tokens, before)
		}
	}
	return false
}

// isTypeAnnotationColon reports whether the `:` at colonIdx introduces a
// TypeScript type annotation (variable/parameter/return type), as opposed to
// an object literal property (`{ fn: (x) => ... }`) or ternary branch.
func isTypeAnnotationColon(tokens []brandToken, colonIdx int) bool {
	if colonIdx <= 0 {
		return false
	}
	if hasUnmatchedTernaryBefore(tokens, colonIdx) {
		return false
	}
	// Walk back over optional `?` and identifier (`const f:` or `(cb?:`).
	j := colonIdx - 1
	if j >= 0 && tokens[j].kind == ast.KindQuestionToken {
		j--
	}
	if j < 0 {
		return false
	}
	if tokens[j].kind == ast.KindCloseParenToken {
		return true // return type annotation `):`
	}
	if tokens[j].kind != ast.KindIdentifier {
		return false
	}
	// Check what precedes the identifier: `const`/`let`/`var` or parameter list `(` / `,`.
	if j == 0 {
		return false
	}
	switch tokens[j-1].kind {
	case ast.KindConstKeyword, ast.KindLetKeyword, ast.KindVarKeyword, ast.KindDotDotDotToken:
		return true
	case ast.KindOpenParenToken:
		// Inside a parameter list `(cb: (x) => x is B)`
		return true
	case ast.KindCommaToken:
		// Check whether this comma is inside `(...)` (param list) vs `{...}` (object literal).
		for k := j - 1; k >= 0; k-- {
			switch tokens[k].kind {
			case ast.KindCloseParenToken, ast.KindCloseBracketToken, ast.KindCloseBraceToken:
				if tokens[k].matchIdx >= 0 {
					k = tokens[k].matchIdx
				}
			case ast.KindOpenParenToken:
				return true
			case ast.KindOpenBraceToken, ast.KindOpenBracketToken, ast.KindSemicolonToken:
				return false
			}
		}
	}
	return false
}

// hasUnmatchedTernaryBefore reports whether colonIdx closes a `?` at the same
// nesting level.
func hasUnmatchedTernaryBefore(tokens []brandToken, colonIdx int) bool {
	nestedColons := 0
	for k := colonIdx - 1; k >= 0; k-- {
		switch tokens[k].kind {
		case ast.KindCloseParenToken, ast.KindCloseBracketToken, ast.KindCloseBraceToken:
			if tokens[k].matchIdx >= 0 {
				k = tokens[k].matchIdx
			}
		case ast.KindOpenParenToken, ast.KindOpenBracketToken, ast.KindOpenBraceToken,
			ast.KindSemicolonToken, ast.KindEqualsToken, ast.KindEqualsGreaterThanToken,
			ast.KindReturnKeyword, ast.KindCaseKeyword, ast.KindDefaultKeyword:
			return false
		case ast.KindColonToken:
			nestedColons++
		case ast.KindQuestionToken:
			// Ignore optional property/parameter `?` immediately before `:`.
			if k+1 < len(tokens) && tokens[k+1].kind == ast.KindColonToken {
				continue
			}
			if nestedColons == 0 {
				return true
			}
			nestedColons--
		}
	}
	return false
}

func findMatchingOpenAngleBackwards(tokens []brandToken, closeIdx int) int {
	depth := 0
	for i := closeIdx; i >= 0; i-- {
		switch tokens[i].kind {
		case ast.KindGreaterThanToken:
			depth++
		case ast.KindLessThanToken:
			depth--
			if depth == 0 {
				return i
			}
		case ast.KindSemicolonToken, ast.KindOpenBraceToken, ast.KindCloseBraceToken:
			return -1
		}
	}
	return -1
}

// findIsExpressionLHSStart walks backwards from `isIdx` to locate the first
// token of the LHS expression of `expr is Brand` at relational precedence.
func findIsExpressionLHSStart(tokens []brandToken, isIdx int) (int, bool) {
	idx := isIdx - 1
	lhsStart := -1
	wantAtom := true

	for {
		if wantAtom {
			if idx < 0 {
				return lhsStart, lhsStart >= 0
			}
			tok := tokens[idx]
			switch tok.kind {
			case ast.KindIdentifier, ast.KindPrivateIdentifier,
				ast.KindNumericLiteral, ast.KindBigIntLiteral, ast.KindStringLiteral,
				ast.KindNoSubstitutionTemplateLiteral, ast.KindRegularExpressionLiteral,
				ast.KindTrueKeyword, ast.KindFalseKeyword, ast.KindNullKeyword,
				ast.KindThisKeyword, ast.KindSuperKeyword:
				lhsStart = idx
				idx--
				wantAtom = false
			case ast.KindCloseParenToken:
				if tok.matchIdx < 0 || tok.isControlHeaderParen {
					return lhsStart, lhsStart >= 0
				}
				lhsStart = tok.matchIdx
				idx = tok.matchIdx - 1
				wantAtom = false
			case ast.KindCloseBracketToken:
				if tok.matchIdx < 0 {
					return lhsStart, lhsStart >= 0
				}
				lhsStart = tok.matchIdx
				idx = tok.matchIdx - 1
				wantAtom = false
			case ast.KindTemplateTail:
				if tok.matchIdx < 0 {
					return lhsStart, lhsStart >= 0
				}
				lhsStart = tok.matchIdx
				idx = tok.matchIdx - 1
				wantAtom = false
			case ast.KindPlusPlusToken, ast.KindMinusMinusToken, ast.KindExclamationToken:
				// Postfix ++, --, or non-null ! on same line.
				if idx > 0 && !tok.lineBreak {
					idx--
					continue
				}
				return lhsStart, lhsStart >= 0
			default:
				// Contextual keywords can be variable identifiers (e.g. `type is Brand`, `from is Brand`).
				if tok.kind >= ast.KindFirstContextualKeyword && tok.kind <= ast.KindLastContextualKeyword &&
					tok.kind != ast.KindOfKeyword && tok.kind != ast.KindAsKeyword && tok.kind != ast.KindIsKeyword {
					lhsStart = idx
					idx--
					wantAtom = false
					continue
				}
				return lhsStart, lhsStart >= 0
			}
		} else {
			// We have a complete operand starting at lhsStart; check if tokens[idx] extends it.
			if idx < 0 {
				return lhsStart, true
			}
			tok := tokens[idx]
			nextTok := tokens[lhsStart]

			// Member access `.` or `?.`
			if tok.kind == ast.KindDotToken || tok.kind == ast.KindQuestionDotToken {
				idx--
				wantAtom = true
				continue
			}

			// Call `fn(...)`, index `arr[...]`, or tagged template `tag`...``
			if (nextTok.kind == ast.KindOpenParenToken || nextTok.kind == ast.KindOpenBracketToken ||
				nextTok.kind == ast.KindTemplateHead || nextTok.kind == ast.KindNoSubstitutionTemplateLiteral) &&
				canBeCalleeOrObjectEnd(tok) {
				// Prevent crossing a line break for index/call only when it's clearly a new statement
				// is not needed for calls on same expression, except disallowing control parens
				// (already rejected by canBeCalleeOrObjectEnd).
				wantAtom = true
				continue
			}

			// Binary operators with tighter precedence than relational `is`:
			// multiplicative (*, /, %, **), shift (<<, >>, >>>).
			switch tok.kind {
			case ast.KindAsteriskToken, ast.KindSlashToken, ast.KindPercentToken, ast.KindAsteriskAsteriskToken,
				ast.KindLessThanLessThanToken, ast.KindGreaterThanGreaterThanToken, ast.KindGreaterThanGreaterThanGreaterThanToken:
				idx--
				wantAtom = true
				continue
			case ast.KindPlusToken, ast.KindMinusToken:
				// Either binary additive (`a + b`) or unary (`-b`).
				if idx > 0 && canEndExpression(tokens[idx-1]) {
					idx--
					wantAtom = true
				} else {
					lhsStart = idx
					idx--
				}
				continue
			case ast.KindExclamationToken, ast.KindTildeToken, ast.KindPlusPlusToken, ast.KindMinusMinusToken,
				ast.KindTypeOfKeyword, ast.KindVoidKeyword, ast.KindDeleteKeyword,
				ast.KindAwaitKeyword, ast.KindNewKeyword, ast.KindTryKeyword:
				lhsStart = idx
				idx--
				continue
			}

			// Lower-precedence operator or delimiter: expression starts at lhsStart.
			return lhsStart, true
		}
	}
}

func canBeCalleeOrObjectEnd(tok brandToken) bool {
	if tok.kind == ast.KindCloseParenToken {
		return !tok.isControlHeaderParen
	}
	return canEndExpression(tok)
}

func canEndExpression(tok brandToken) bool {
	switch tok.kind {
	case ast.KindIdentifier, ast.KindPrivateIdentifier,
		ast.KindNumericLiteral, ast.KindBigIntLiteral, ast.KindStringLiteral,
		ast.KindNoSubstitutionTemplateLiteral, ast.KindTemplateTail, ast.KindRegularExpressionLiteral,
		ast.KindTrueKeyword, ast.KindFalseKeyword, ast.KindNullKeyword,
		ast.KindThisKeyword, ast.KindSuperKeyword,
		ast.KindCloseBracketToken, ast.KindExclamationToken:
		return true
	case ast.KindCloseParenToken:
		return !tok.isControlHeaderParen
	}
	if tok.kind >= ast.KindFirstContextualKeyword && tok.kind <= ast.KindLastContextualKeyword &&
		tok.kind != ast.KindOfKeyword && tok.kind != ast.KindAsKeyword && tok.kind != ast.KindIsKeyword {
		return true
	}
	return false
}

// composeSegments composes outer (mapping virtual -> mid) with inner (mapping
// mid -> orig) to produce segments mapping virtual -> orig.
func composeSegments(outer []spanmap.Segment, inner []spanmap.Segment) []spanmap.Segment {
	if len(inner) == 0 {
		return outer
	}
	if len(outer) == 0 {
		return nil
	}
	var innerMap *spanmap.SpanMap
	out := make([]spanmap.Segment, 0, len(outer))
	for _, o := range outer {
		if o.Kind == spanmap.KindVerbatim {
			idx := sort.Search(len(inner), func(i int) bool { return inner[i].VirtualEnd > o.OriginalStart })
			for ; idx < len(inner); idx++ {
				in := inner[idx]
				if in.VirtualStart >= o.OriginalEnd {
					break
				}
				lo := max(o.OriginalStart, in.VirtualStart)
				hi := min(o.OriginalEnd, in.VirtualEnd)
				if lo >= hi {
					continue
				}
				vStart := o.VirtualStart + (lo - o.OriginalStart)
				vEnd := o.VirtualStart + (hi - o.OriginalStart)
				features := o.Features & in.Features
				if in.Kind == spanmap.KindVerbatim {
					oStart := in.OriginalStart + (lo - in.VirtualStart)
					oEnd := in.OriginalStart + (hi - in.VirtualStart)
					out = appendComposedSegment(out, spanmap.Segment{
						VirtualStart:  vStart,
						VirtualEnd:    vEnd,
						OriginalStart: oStart,
						OriginalEnd:   oEnd,
						Kind:          spanmap.KindVerbatim,
						Features:      features,
					})
				} else {
					out = appendComposedSegment(out, spanmap.Segment{
						VirtualStart:  vStart,
						VirtualEnd:    vEnd,
						OriginalStart: in.OriginalStart,
						OriginalEnd:   in.OriginalEnd,
						Kind:          in.Kind,
						Features:      features,
					})
				}
			}
			continue
		}
		// Atom or alias segment: map its original span in mid through inner.
		if innerMap == nil {
			innerMap = spanmap.New(inner)
		}
		mapped, fidelity := innerMap.VirtualToOriginalSpan(core.NewTextRange(int(o.OriginalStart), int(o.OriginalEnd)))
		if fidelity.IsNone() || mapped.End() < mapped.Pos() {
			continue
		}
		out = appendComposedSegment(out, spanmap.Segment{
			VirtualStart:  o.VirtualStart,
			VirtualEnd:    o.VirtualEnd,
			OriginalStart: core.TextPos(mapped.Pos()),
			OriginalEnd:   core.TextPos(mapped.End()),
			Kind:          o.Kind,
			Features:      o.Features,
		})
	}
	return out
}

func appendComposedSegment(segments []spanmap.Segment, seg spanmap.Segment) []spanmap.Segment {
	if n := len(segments); n > 0 && seg.Kind == spanmap.KindVerbatim && segments[n-1].Kind == spanmap.KindVerbatim &&
		segments[n-1].Features == seg.Features &&
		segments[n-1].VirtualEnd == seg.VirtualStart && segments[n-1].OriginalEnd == seg.OriginalStart {
		segments[n-1].VirtualEnd = seg.VirtualEnd
		segments[n-1].OriginalEnd = seg.OriginalEnd
		return segments
	}
	return append(segments, seg)
}
