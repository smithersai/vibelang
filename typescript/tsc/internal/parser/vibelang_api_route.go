package parser

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// VIP-78: First-class `api` declarations lowered directly to Effect 4.1.6's
// `HttpApi`, `HttpApiGroup`, `HttpApiEndpoint`, and `HttpApiSchema`.

const VibeSyntaxApi = "api"

const (
	apiCodeMalformedPath  int32 = 7801
	apiCodePathMismatch   int32 = 7802
	apiCodeDuplicateRoute int32 = 7803
	apiCodeBodyForbidden  int32 = 7804
	apiCodeInvalidStatus  int32 = 7805
	apiCodeNonSchemaType  int32 = 7806
	apiCodeAmbientApi     int32 = 7807
)

type apiRouteInfo struct {
	raw         string
	normalized  string
	params      []string
	staticParts []string
	errMsg      string
}

type apiGroupTracker struct {
	groupName  string
	seenNames  map[string]bool
	seenRoutes map[string]bool
}

func newApiGroupTracker(groupName string) *apiGroupTracker {
	return &apiGroupTracker{
		groupName:  groupName,
		seenNames:  map[string]bool{},
		seenRoutes: map[string]bool{},
	}
}

func (t *apiGroupTracker) recordEndpoint(name, method, normalized string) string {
	if name != "" {
		if t.seenNames[name] {
			return "Duplicate endpoint name '" + name + "' in api group '" + t.groupName + "'."
		}
		t.seenNames[name] = true
	}
	if normalized != "" {
		key := method + " " + normalized
		if t.seenRoutes[key] {
			return "Duplicate route " + method + " " + normalized + " in api group '" + t.groupName + "'."
		}
		t.seenRoutes[key] = true
	}
	return ""
}

func apiMethodEndpointName(word string) (string, bool) {
	switch word {
	case "GET":
		return "get", true
	case "POST":
		return "post", true
	case "PUT":
		return "put", true
	case "PATCH":
		return "patch", true
	case "DELETE":
		return "delete", true
	case "HEAD":
		return "head", true
	case "OPTIONS":
		return "options", true
	default:
		return "", false
	}
}

func apiMethodForbidsBody(method string) bool {
	return method == "GET" || method == "HEAD"
}

func validateApiBasePath(raw string) string {
	if len(raw) == 0 || raw[0] != '/' {
		return "API base path '" + raw + "' must start with '/'."
	}
	if strings.ContainsAny(raw, " \t\r\n?#:") {
		return "API base path '" + raw + "' contains invalid characters or path parameters."
	}
	if strings.Contains(raw, "//") {
		return "API base path '" + raw + "' cannot contain empty path segments."
	}
	return ""
}

func parseApiRoutePath(raw string) apiRouteInfo {
	info := apiRouteInfo{raw: raw}
	if len(raw) == 0 || raw[0] != '/' {
		info.errMsg = "Route path '" + raw + "' must start with '/'."
		return info
	}
	if strings.ContainsAny(raw, " \t\r\n?#") {
		info.errMsg = "Route path '" + raw + "' cannot contain whitespace, query strings, or fragments."
		return info
	}
	if raw == "/" {
		info.normalized = "/"
		return info
	}
	segments := strings.Split(raw[1:], "/")
	norm := make([]string, 0, len(segments))
	seenParams := map[string]bool{}
	for _, seg := range segments {
		if seg == "" {
			info.errMsg = "Route path '" + raw + "' contains an empty path segment."
			return info
		}
		if seg[0] == ':' {
			param := seg[1:]
			if !isValidApiParamName(param) {
				info.errMsg = "Route path '" + raw + "' contains malformed path parameter ':" + param + "'."
				return info
			}
			if seenParams[param] {
				info.errMsg = "Route path '" + raw + "' declares duplicate path parameter ':" + param + "'."
				return info
			}
			seenParams[param] = true
			info.params = append(info.params, param)
			norm = append(norm, ":*")
			continue
		}
		if strings.ContainsRune(seg, ':') {
			info.errMsg = "Route path '" + raw + "' contains malformed path parameter segment '" + seg + "'."
			return info
		}
		info.staticParts = append(info.staticParts, seg)
		norm = append(norm, seg)
	}
	info.normalized = "/" + strings.Join(norm, "/")
	return info
}

func isValidApiParamName(name string) bool {
	if len(name) == 0 {
		return false
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		isLetter := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_' || c == '$'
		isDigit := c >= '0' && c <= '9'
		if i == 0 {
			if !isLetter {
				return false
			}
		} else if !isLetter && !isDigit {
			return false
		}
	}
	return true
}

func deriveApiEndpointName(method string, staticParts []string) string {
	var b strings.Builder
	b.WriteString(strings.ToLower(method))
	for _, seg := range staticParts {
		writeApiCamelWords(&b, seg)
	}
	return b.String()
}

func writeApiCamelWords(b *strings.Builder, seg string) {
	capNext := true
	for i := 0; i < len(seg); i++ {
		c := seg[i]
		isLower := c >= 'a' && c <= 'z'
		isUpper := c >= 'A' && c <= 'Z'
		isDigit := c >= '0' && c <= '9'
		if !isLower && !isUpper && !isDigit {
			capNext = true
			continue
		}
		if capNext && isLower {
			b.WriteByte(c - 'a' + 'A')
		} else {
			b.WriteByte(c)
		}
		capNext = false
	}
}

func extractApiInlinePathKeys(typeNode *ast.Node) ([]string, string, bool) {
	for typeNode != nil && typeNode.Kind == ast.KindParenthesizedType {
		typeNode = typeNode.AsParenthesizedTypeNode().Type
	}
	if typeNode == nil || typeNode.Kind != ast.KindTypeLiteral {
		return nil, "", false
	}
	members := typeNode.AsTypeLiteralNode().Members
	if members == nil {
		return nil, "", true
	}
	keys := make([]string, 0, len(members.Nodes))
	optionalKey := ""
	for _, member := range members.Nodes {
		if member.Kind != ast.KindPropertySignature {
			continue
		}
		prop := member.AsPropertySignatureDeclaration()
		if prop.Name() == nil || !ast.IsPropertyNameLiteral(prop.Name()) {
			continue
		}
		key := prop.Name().Text()
		if prop.QuestionToken() != nil && optionalKey == "" {
			optionalKey = key
		}
		keys = append(keys, key)
	}
	return keys, optionalKey, true
}

func checkApiPathParamsMatch(routeParams []string, pathType *ast.Node) string {
	if pathType == nil {
		return ""
	}
	keys, optKey, isInline := extractApiInlinePathKeys(pathType)
	if !isInline {
		if len(routeParams) == 0 {
			return "Route has no :param placeholders, so a path schema cannot be declared."
		}
		return ""
	}
	if optKey != "" {
		return "Path parameter '" + optKey + "' cannot be optional."
	}
	routeSet := make(map[string]bool, len(routeParams))
	for _, p := range routeParams {
		routeSet[p] = true
	}
	keySet := make(map[string]bool, len(keys))
	for _, k := range keys {
		if !routeSet[k] {
			return "Path schema declares key '" + k + "' which is not a :param placeholder in the route path."
		}
		keySet[k] = true
	}
	for _, p := range routeParams {
		if !keySet[p] {
			return "Route placeholder ':" + p + "' is missing from the path schema."
		}
	}
	return ""
}

func validateApiStatusCode(code int, isError bool) string {
	if isError {
		if code < 400 || code > 599 {
			return "Error HTTP status code must be between 400 and 599."
		}
		return ""
	}
	if code < 100 || code > 599 {
		return "HTTP status code must be between 100 and 599."
	}
	return ""
}

func (p *Parser) reportApiError(loc core.TextRange, code int32, msg string) {
	start := scanner.SkipTrivia(p.sourceText, loc.Pos())
	end := max(loc.End(), start)
	p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, core.NewTextRange(start, end), "EK", diagnostics.CategoryError, code, msg))
	p.hasParseError = true
}
