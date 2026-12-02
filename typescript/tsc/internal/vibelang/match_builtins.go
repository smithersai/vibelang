package vibelang

import (
	"strconv"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// Built-in matchers (D213). The parser writes `when String:` and
// `when Option.None:` as $is(String, subject) and $is(Option.None, subject),
// as it writes every variable pattern (parser.BuiltinMatchers). A matcher is
// the built-in one only when it resolves to it: String to the global String,
// Option to effect's Option module. Then the checker narrows the subject as
// typeof or the module's guard does, and the lowering writes that test; a
// parameter named String is a variable pattern, and a data type named Option
// has its own variants:
//
//	when String:         typeof $match1 === "string"
//	when Option.None:    Option.isNone($match1)
//
// effect's Option module exports no value named None, so in a pattern's $is
// call Option.None reads the guard that tests it, Option.isNone.

func init() {
	checker.RegisterMemberReceiverHook(builtinVariantReceiver)
	checker.RegisterFlowNarrowingHook(narrowBuiltinPattern)
	fileChecks = append(fileChecks, checkBuiltinPatterns)
	checker.RegisterCallExpressionTypeHook(builtinExtractionType)
	checker.RegisterFlowNarrowingHook(narrowBuiltinExtraction)
}

// checkBuiltinPatterns covers the checker's errors at the tests the parser
// writes for an extractor's arity.
func checkBuiltinPatterns(c *checker.Checker, file *ast.SourceFile) {
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		// An extractor's arity check deliberately permits a non-match,
		// including when its tuple length is known statically.
		if ast.IsBinaryExpression(node) {
			left := node.AsBinaryExpression().Left
			if ast.IsPropertyAccessExpression(left) && left.Name().Text() == "length" {
				if call := extractionCall(c, left.Expression()); call != nil {
					coverCodes(c, node, 2367)
				}
			}
		}
		if ast.IsElementAccessExpression(node) && extractionCall(c, node.Expression()) != nil {
			// Extra extractor arguments are unreachable after the arity test.
			// The parser's indexed reads must not leak tuple-bound errors.
			coverCodes(c, node, 2493)
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

// fixedErrorGuards is the settled Effect tagged-error inventory (detail 53).
// Resolve the namespace before consulting this table: aliases work and local
// objects with the same spelling retain their own matcher.
var fixedErrorGuards = map[string]map[string]string{
	"Cause": {
		"NoSuchElementError":    "isNoSuchElementError",
		"TimeoutError":          "isTimeoutError",
		"IllegalArgumentError":  "isIllegalArgumentError",
		"ExceededCapacityError": "isExceededCapacityError",
		"AsyncFiberError":       "isAsyncFiberError",
		"UnknownError":          "isUnknownError",
	},
	"Schema":                     {"SchemaError": "isSchemaError"},
	"Cron":                       {"CronParseError": "isCronParseError"},
	"PlatformError":              {"PlatformError": "isPlatformError"},
	"SemVer":                     {"SemVerError": "isSemVerError"},
	"Terminal":                   {"QuitError": "isQuitError"},
	"TextDiff":                   {"TextDiffError": "isTextDiffError"},
	"ai/AiError":                 {"AiError": "isAiError"},
	"ai/McpClientError":          {"McpClientError": "isMcpClientError"},
	"crypto/CryptoError":         {"CryptoError": "isCryptoError"},
	"encoding/Csv":               {"CsvError": "isCsvError"},
	"encoding/EncodingError":     {"EncodingError": "isEncodingError"},
	"encoding/JsonArray":         {"JsonArrayError": "isJsonArrayError"},
	"encoding/Ndjson":            {"NdjsonError": "isNdjsonError"},
	"encoding/Tar":               {"TarError": "isTarError"},
	"encoding/Xml":               {"XmlError": "isXmlError"},
	"encoding/Zip":               {"ZipError": "isZipError"},
	"graphql/GraphQLClientError": {"GraphQLClientError": "isGraphQLClientError"},
	"jose/JoseError":             {"JoseError": "isJoseError"},
	"http/Cookies":               {"CookiesError": "isCookiesError"},
	"http/Headers":               {"HeaderParseError": "isHeaderParseError"},
	"http/HttpBody":              {"HttpBodyError": "isHttpBodyError"},
	"http/HttpClientError":       {"HttpClientError": "isHttpClientError"},
	"http/HttpServerError":       {"HttpServerError": "isHttpServerError"},
	"http/Multipart":             {"MultipartError": "isMultipartError"},
	"socket/DatagramSocket":      {"DatagramSocketError": "isDatagramSocketError"},
	"socket/Socket":              {"SocketError": "isSocketError"},
	"sql/SqlError":               {"SqlError": "isSqlError"},
	"workers/WorkerError":        {"WorkerError": "isWorkerError"},
}

// builtinMatcherOf returns the built-in matcher that matcher, a pattern's
// matcher, resolves to, or false: the class of a primitive when matcher
// resolves to the global String, Number, Boolean, BigInt or Symbol, and a
// variant of effect's Option, Exit or Result when matcher is Module.Variant
// and Module resolves to that module.
func builtinMatcherOf(c *checker.Checker, matcher *ast.Node) (parser.BuiltinMatcher, bool) {
	// Immutable aliases retain the intrinsic value, including call-only
	// BigInt and Symbol, which ordinary predicate dispatch would reject.
	seen := map[*ast.Symbol]bool{}
	for ast.IsIdentifier(matcher) {
		symbol := c.GetSymbolAtLocation(matcher)
		if symbol == nil || seen[symbol] {
			break
		}
		seen[symbol] = true
		declaration := symbol.ValueDeclaration()
		if declaration == nil || !ast.IsVariableDeclaration(declaration) ||
			ast.GetCombinedNodeFlags(declaration)&ast.NodeFlagsConst == 0 || declaration.Initializer() == nil {
			break
		}
		matcher = ast.SkipParentheses(declaration.Initializer())
	}
	if ast.IsPropertyAccessExpression(matcher) {
		module := effectModuleNamed(c, matcher.Expression())
		if guard := fixedErrorGuards[module][matcher.Name().Text()]; guard != "" {
			return parser.BuiltinMatcher{Module: module, Guard: guard, Values: []string{""}}, true
		}
		builtin, ok := parser.BuiltinMatchers[module+"."+matcher.Name().Text()]
		if ok && module != "" {
			return builtin, true
		}
	}
	if ast.IsIdentifier(matcher) {
		symbol := c.GetSymbolAtLocation(matcher)
		if symbol != nil && symbol.Flags()&ast.SymbolFlagsAlias != 0 {
			symbol = c.GetAliasedSymbol(symbol)
		}
		if symbol != nil {
			for _, decl := range symbol.Declarations() {
				for module, guards := range fixedErrorGuards {
					if guard := guards[symbol.Name()]; guard != "" && isEffectModuleFile(c, ast.GetSourceFileOfNode(decl), module) {
						return parser.BuiltinMatcher{Module: module, Guard: guard, Values: []string{""}}, true
					}
				}
			}
		}
	}

	builtin, ok := parser.BuiltinMatcherNamed(matcher)
	if !ok || builtin.TypeOf == "" {
		return parser.BuiltinMatcher{}, false
	}
	if symbol := c.GetSymbolAtLocation(matcher); symbol == nil || symbol != c.GlobalSymbol(matcher.Text(), ast.SymbolFlagsValue) {
		return parser.BuiltinMatcher{}, false
	}
	return builtin, true
}

// effectModuleNamed returns the name of effect's module that expression
// resolves to, among the modules whose variants are built-in matchers, or "".
func effectModuleNamed(c *checker.Checker, expression *ast.Node) string {
	symbol := c.GetSymbolAtLocation(expression)
	if symbol != nil && symbol.Flags()&ast.SymbolFlagsAlias != 0 {
		symbol = c.GetAliasedSymbol(symbol)
	}
	if symbol == nil || symbol.Flags()&ast.SymbolFlagsValueModule == 0 {
		return ""
	}
	for _, declaration := range symbol.Declarations() {
		for _, module := range []string{"Option", "Exit", "Result"} {
			if isEffectModuleFile(c, ast.GetSourceFileOfNode(declaration), module) {
				return module
			}
		}
		for module := range fixedErrorGuards {
			if isEffectModuleFile(c, ast.GetSourceFileOfNode(declaration), module) {
				return module
			}
		}
	}
	return ""
}

// isBuiltinPatternTest reports whether node is a pattern's $is call whose
// matcher resolves to a built-in matcher.
func isBuiltinPatternTest(c *checker.Checker, node *ast.Node) bool {
	if !isPatternCall(node, "$is") {
		return false
	}
	_, ok := builtinMatcherOf(c, node.Arguments()[0])
	return ok
}

// builtinVariantReceiver is the checker's member receiver hook. In a
// pattern's $is call, Option.None, a variant of effect's Option, Exit or
// Result for which the module exports no value, reads the guard that tests
// the variant, Option.isNone.
func builtinVariantReceiver(c *checker.Checker, node *ast.Node, receiver *checker.Type) *checker.Type {
	if !ast.IsPropertyAccessExpression(node) {
		return receiver
	}
	call := node.Parent
	if (!isPatternCall(call, "$is") && !isPatternCall(call, "$extract")) || call.Arguments()[0] != node {
		return receiver
	}
	name := node.Name().Text()
	if name == "" || c.GetPropertyOfType(receiver, name) != nil {
		return receiver
	}
	builtin, ok := builtinMatcherOf(c, node)
	if !ok || builtin.Guard == "" {
		return receiver
	}
	prop := c.GetPropertyOfType(receiver, builtin.Guard)
	if prop == nil {
		return receiver
	}
	return c.NewFunctionType(ast.SymbolTable{name: prop}, nil)
}

// narrowBuiltinPattern narrows the subject of a built-in matcher's $is call
// as the test the lowering writes for it does: for the class of a primitive,
// as typeof s === "string" || s instanceof String does, to the primitive or
// its boxed object (chapter 004, Typing); for a variant, as the module's
// guard does.
func narrowBuiltinPattern(c *checker.Checker, reference *ast.Node, t *checker.Type, test *ast.Node, assumeTrue bool, _ func(*ast.Node, *checker.Type, *ast.Node) *checker.Type) *checker.Type {
	if !isPatternCall(test, "$is") || !c.IsMatchingReference(reference, test.Arguments()[1]) {
		return nil
	}
	matcher := test.Arguments()[0]
	builtin, ok := builtinMatcherOf(c, matcher)
	if !ok {
		return nil
	}
	if builtin.TypeOf != "" && primitiveCoverageReference(reference) {
		return t
	}
	var candidate *checker.Type
	switch builtin.TypeOf {
	case "string":
		candidate = c.GetStringType()
	case "number":
		candidate = c.GetNumberType()
	case "boolean":
		candidate = c.GetBooleanType()
	case "bigint":
		candidate = c.GetBigIntType()
	case "symbol":
		candidate = c.GetESSymbolType()
	default:
		candidate = builtinGuardPredicate(c, matcher, builtin, assumeTrue)
		if candidate == nil {
			return nil
		}
	}
	if builtin.TypeOf != "" {
		candidate = c.GetUnionType([]*checker.Type{candidate, c.GetApparentType(candidate)})
	}
	return c.NarrowTypeTo(t, candidate, assumeTrue)
}

// builtinTest is the test the lowering writes for a built-in matcher.
type builtinTest struct {
	typeOf  string // typeof subject === typeOf, for the class of a primitive
	guard   string // Module.guard(subject), for a variant
	module  string // the effect module that exports guard
	brand   string // Module.isModule(subject), tested before guard
	value   string // the extracted property, or "." for the subject itself
	extract bool   // the guard yields [value] in extractor mode
}

// visitBuiltinTest writes node, $is(matcher, subject) for a built-in
// matcher, as a primitive or boxed primitive test, or Option.isNone(subject).
func (tx *lowering) visitBuiltinTest(node *ast.Node, test builtinTest) *ast.Node {
	f := tx.Factory()
	subject := tx.Visitor().VisitNode(node.Arguments()[1])
	var lowered *ast.Node
	if test.typeOf != "" {
		primitive := f.NewBinaryExpression(nil /*modifiers*/, f.NewTypeOfExpression(subject), nil /*typeNode*/, f.NewToken(ast.KindEqualsEqualsEqualsToken), f.NewStringLiteral(test.typeOf, ast.TokenFlagsNone))
		constructor := tx.Visitor().VisitNode(node.Arguments()[0])
		boxed := f.NewBinaryExpression(nil /*modifiers*/, subject, nil /*typeNode*/, f.NewToken(ast.KindInstanceOfKeyword), constructor)
		lowered = f.NewBinaryExpression(nil /*modifiers*/, primitive, nil /*typeNode*/, f.NewToken(ast.KindBarBarToken), boxed)
	} else {
		argument := subject
		subject = f.NewUniqueName("subject")
		module := tx.moduleNamespace("effect/" + test.module)
		callGuard := func(name string) *ast.Node {
			guard := f.NewPropertyAccessExpression(module, nil, f.NewIdentifier(name), ast.NodeFlagsNone)
			return f.NewCallExpression(guard, nil, nil, f.NewNodeList([]*ast.Node{subject}), ast.NodeFlagsNone)
		}
		lowered = callGuard(test.guard)
		if test.brand != "" {
			lowered = f.NewBinaryExpression(nil, callGuard(test.brand), nil, f.NewToken(ast.KindAmpersandAmpersandToken), lowered)
		}
		if test.extract {
			var values []*ast.Node
			if test.value == "." {
				values = append(values, subject)
			} else if test.value != "" {
				values = append(values, f.NewPropertyAccessExpression(subject, nil, f.NewIdentifier(test.value), ast.NodeFlagsNone))
			}
			lowered = f.NewBinaryExpression(nil, lowered, nil, f.NewToken(ast.KindAmpersandAmpersandToken), f.NewArrayLiteralExpression(f.NewNodeList(values), false))
		}
		arrow := tx.arrow([]*ast.Node{f.NewParameterDeclaration(nil, nil, subject, nil, nil, nil)}, lowered)
		lowered = f.NewCallExpression(f.NewParenthesizedExpression(arrow), nil, nil, f.NewNodeList([]*ast.Node{argument}), ast.NodeFlagsNone)
	}
	tx.EmitContext().SetOriginal(lowered, node)
	lowered.Loc = node.Loc
	return lowered
}

// builtinExtractionType gives the retained extractor its guard predicate's fields.
func builtinExtractionType(c *checker.Checker, call *ast.Node, t *checker.Type) *checker.Type {
	if !isPatternCall(call, "$extract") {
		return t
	}
	builtin, ok := builtinMatcherOf(c, call.Arguments()[0])
	if !ok {
		return t
	}
	var primitive *checker.Type
	switch builtin.TypeOf {
	case "string":
		primitive = c.GetStringType()
	case "number":
		primitive = c.GetNumberType()
	case "boolean":
		primitive = c.GetBooleanType()
	case "bigint":
		primitive = c.GetBigIntType()
	case "symbol":
		primitive = c.GetESSymbolType()
	}
	if primitive != nil {
		return c.CreatePatternExtractionType([]*checker.Type{primitive})
	}
	if builtin.Guard == "" {
		return t
	}
	predicate := builtinGuardPredicate(c, call.Arguments()[0], builtin, true)
	if predicate == nil {
		return t
	}
	candidate := c.NarrowTypeTo(c.GetTypeAtLocation(call.Arguments()[1]), predicate, true)
	var fields []*checker.Type
	for _, name := range builtin.Values {
		field := candidate
		if name != "" {
			field = c.GetTypeOfPropertyOfType(candidate, name)
		}
		if field == nil {
			field = c.GetUnknownType()
		}
		fields = append(fields, field)
	}
	return c.CreatePatternExtractionType(fields)
}

// narrowBuiltinExtraction preserves the guard's relationship with its captured
// subject. The retained extractors return a fixed number of fields even though
// their array type permits wrong-arity patterns to compile and fail at runtime.
func narrowBuiltinExtraction(c *checker.Checker, reference *ast.Node, t *checker.Type, test *ast.Node, assumeTrue bool, _ func(*ast.Node, *checker.Type, *ast.Node) *checker.Type) *checker.Type {
	if !ast.IsBinaryExpression(test) {
		return nil
	}
	binary := test.AsBinaryExpression()
	if binary.OperatorToken.Flags&ast.NodeFlagsReparsed == 0 {
		return nil
	}
	left := binary.Left
	length := ast.IsPropertyAccessExpression(left) && left.Name().Text() == "length"
	if length {
		left = left.Expression()
	}
	call := extractionCall(c, left)
	if call == nil || (!c.IsMatchingReference(reference, call.Arguments()[1]) && !readsThroughCapture(c, reference, call.Arguments()[1])) {
		return nil
	}
	builtin, ok := builtinMatcherOf(c, call.Arguments()[0])
	if ok && builtin.TypeOf != "" && primitiveCoverageReference(reference) {
		return t
	}
	if !ok {
		return narrowConstructorExtraction(c, reference, t, call, binary, length, assumeTrue)
	}
	if builtin.TypeOf != "" {
		if !length && binary.Right.Kind == ast.KindFalseKeyword && binary.OperatorToken.Kind == ast.KindExclamationEqualsEqualsToken {
			var candidate *checker.Type
			switch builtin.TypeOf {
			case "string":
				candidate = c.GetStringType()
			case "number":
				candidate = c.GetNumberType()
			case "boolean":
				candidate = c.GetBooleanType()
			case "bigint":
				candidate = c.GetBigIntType()
			case "symbol":
				candidate = c.GetESSymbolType()
			}
			return c.NarrowTypeTo(t, c.GetUnionType([]*checker.Type{candidate, c.GetApparentType(candidate)}), assumeTrue)
		}
		return nil
	}
	if builtin.Guard == "" {
		return nil
	}
	if length && binary.Right.Kind == ast.KindNumericLiteral {
		n, err := strconv.Atoi(binary.Right.Text())
		if err != nil {
			return nil
		}
		var matches bool
		switch binary.OperatorToken.Kind {
		case ast.KindEqualsEqualsEqualsToken:
			matches = len(builtin.Values) == n
		case ast.KindGreaterThanEqualsToken:
			matches = len(builtin.Values) >= n
		default:
			return nil
		}
		if matches != assumeTrue {
			return c.GetNeverType()
		}
		return t
	}
	if !length && binary.Right.Kind == ast.KindFalseKeyword && binary.OperatorToken.Kind == ast.KindExclamationEqualsEqualsToken {
		if predicate := builtinGuardPredicate(c, call.Arguments()[0], builtin, assumeTrue); predicate != nil {
			return c.NarrowTypeTo(t, predicate, assumeTrue)
		}
	}
	return nil
}

// builtinGuardPredicate is the type the guard's predicate asserts. Where the
// test succeeds, its type parameters are at their constraints, Some<unknown>,
// as after the counterpart's Option.isOption(s) && Option.isSome(s). Where it
// fails they are erased, so that Some<any> falls out of Option<any> as well.
func builtinGuardPredicate(c *checker.Checker, matcher *ast.Node, builtin parser.BuiltinMatcher, assumeTrue bool) *checker.Type {
	signatures := c.GetSignaturesOfType(builtinGuardType(c, matcher, builtin), checker.SignatureKindCall)
	if len(signatures) == 0 {
		return nil
	}
	signature := c.GetErasedSignature(signatures[0])
	if assumeTrue {
		signature = c.GetBaseSignature(signatures[0])
	}
	predicate := c.GetTypePredicateOfSignature(signature)
	if predicate == nil {
		return nil
	}
	return predicate.Type()
}

// builtinGuardType resolves the actual guard, including a directly imported constructor.
func builtinGuardType(c *checker.Checker, matcher *ast.Node, builtin parser.BuiltinMatcher) *checker.Type {
	if ast.IsPropertyAccessExpression(matcher) {
		if property := c.GetPropertyOfType(c.GetTypeAtLocation(matcher.Expression()), builtin.Guard); property != nil {
			return c.GetTypeOfSymbol(property)
		}
	}
	symbol := c.GetSymbolAtLocation(matcher)
	if symbol != nil && symbol.Flags()&ast.SymbolFlagsAlias != 0 {
		symbol = c.GetAliasedSymbol(symbol)
	}
	if symbol != nil && symbol.Parent() != nil {
		for _, property := range c.GetExportsOfModule(symbol.Parent()) {
			if property.Name() == builtin.Guard {
				return c.GetTypeOfSymbol(property)
			}
		}
	}
	return c.TypeOfPatternMatcher(matcher)
}

// A built-in extractor first recognizes its subject. Later arity and element
// tests remain separate flow conditions, including on the path to default.
func narrowConstructorExtraction(c *checker.Checker, reference *ast.Node, t *checker.Type, call *ast.Node, test *ast.BinaryExpression, length, assumeTrue bool) *checker.Type {
	if primitiveCoverageReference(reference) {
		return nil
	}
	constructor := c.TypeOfPatternMatcher(call.Arguments()[0])
	if constructor == nil || len(c.GetConstructSignatures(constructor)) == 0 || !isGlobal(c, constructor.Symbol()) || hasOwnPatternMatcher(c, constructor) {
		return nil
	}
	array := c.GlobalSymbol("Array", ast.SymbolFlagsValue)
	isArray := array != nil && constructor == c.GetTypeOfSymbol(array)
	variableLength := isArray || c.GetPropertyOfType(constructor, "BYTES_PER_ELEMENT") != nil
	if length {
		if test.Right.Kind != ast.KindNumericLiteral {
			return nil
		}
		n, err := strconv.Atoi(test.Right.Text())
		if err != nil {
			return nil
		}
		var matches bool
		switch test.OperatorToken.Kind {
		case ast.KindGreaterThanEqualsToken:
			if variableLength && n != 0 {
				return nil
			}
			matches = n <= 1
		case ast.KindEqualsEqualsEqualsToken:
			if variableLength {
				return nil
			}
			matches = n == 1
		case ast.KindLessThanEqualsToken:
			if variableLength {
				return nil
			}
			matches = n >= 1
		default:
			return nil
		}
		if matches != assumeTrue {
			return c.GetNeverType()
		}
		return t
	}
	if test.Right.Kind != ast.KindFalseKeyword || test.OperatorToken.Kind != ast.KindExclamationEqualsEqualsToken {
		return nil
	}
	if isArray {
		return c.NarrowTypeTo(t, c.CreateArrayType(c.GetAnyType(), false), assumeTrue)
	}
	return c.NarrowTypeByPatternInstanceof(call.Arguments()[1], t, call, assumeTrue)
}
