package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// VIP-78 §4: an api endpoint's path, query, headers, body, success and error
// each name a schema. The parser reports EK7806 for a type with no schema form,
// such as a function type; this file reports it for a name that is not a
// schema, such as an interface, a type alias or a plain class. A field of an
// inline record keeps VIP-15's EK2109, which schemas.go reports.

// EK7806: an api endpoint position names something that is not a schema. {0}
// is the name.
var EK7806 = message(7806, errorCategory, "{0} is not a schema: an api endpoint's path, query, headers, body, success and error name a schema declaration or a schema constant.")

func init() {
	registerDiagnostic(EK7806)
	fileChecks = append(fileChecks, checkApiSchemaReferences)
}

func checkApiSchemaReferences(c *checker.Checker, file *ast.SourceFile) {
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if options := apiEndpointOptions(node); options != nil {
			for _, property := range options.Properties() {
				if property.Kind == ast.KindPropertyAssignment && property.Initializer() != nil {
					checkApiSchemaValue(c, property.Initializer())
				}
			}
			return false
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

// apiEndpointOptions returns the options object of the
// `HttpApiEndpoint.<method>(name, path, { ... })` call that the parser writes
// for an api endpoint, or nil when node is not one.
func apiEndpointOptions(node *ast.Node) *ast.Node {
	if node.Kind != ast.KindCallExpression || node.Expression().Kind != ast.KindPropertyAccessExpression {
		return nil
	}
	object := node.Expression().Expression()
	if !ast.IsIdentifier(object) || object.Flags&ast.NodeFlagsVibeLangIntrinsic == 0 || object.Text() != "HttpApiEndpoint" {
		return nil
	}
	arguments := node.Arguments()
	if len(arguments) != 3 || arguments[2].Kind != ast.KindObjectLiteralExpression {
		return nil
	}
	return arguments[2]
}

// checkApiSchemaValue checks value, the schema the parser wrote for one
// endpoint position or a part of it, without descending into a struct.
func checkApiSchemaValue(c *checker.Checker, value *ast.Node) {
	if parser.IsSchemaRefinedPipe(value) {
		checkApiSchemaValue(c, value.Expression().Expression())
		return
	}
	switch {
	case value.Kind == ast.KindArrayLiteralExpression:
		for _, element := range value.AsArrayLiteralExpression().Elements.Nodes {
			checkApiSchemaValue(c, element)
		}
	case isSchemaStruct(value):
		// schemas.go checks the struct's fields.
	case value.Kind == ast.KindCallExpression:
		// HttpApiSchema.status(404)(E), Schema.Array(T) and the other
		// combinators the parser writes.
		for _, argument := range value.Arguments() {
			checkApiSchemaValue(c, argument)
		}
	case (ast.IsIdentifier(value) || ast.IsPropertyAccessExpression(value)) && value.Flags&ast.NodeFlagsReparsed == 0:
		if isDeclaredSchemaReference(c, value) || isSchemaValue(c, c.GetTypeAtLocation(value)) {
			return
		}
		d := report(c, value, EK7806, entityText(value))
		note(d, "Declare {0} with schema or schema error, or name a schema constant, such as const When = Schema.DateTimeUtc.", entityText(value))
		cover(c, value) // TypeScript's error that the name is a type or not a schema
	}
}
