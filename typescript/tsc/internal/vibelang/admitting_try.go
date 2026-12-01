package vibelang

import (
	"slices"
	"strconv"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// Effect.try values: which try call admits a thrown callback, followed
// through constants, bindings and the native Function forwarding methods
// (nothrow.go asks; the analyzer reports what no admitting call owns).

// isAdmittingTryCall retains source alternatives before TypeScript can reduce
// structurally compatible functions to one type. Written callable types remain
// authoritative; inferred constants retain each original value's contract.
func isAdmittingTryCall(c *checker.Checker, call *ast.Node) bool {
	if !isExportOf(c, call, "effect", "Effect", []string{"try_", "try", "tryPromise"}) {
		return false
	}
	return isAdmittingTryValue(c, call.Expression(), nil, map[*ast.Node]bool{})
}

// isAdmittingTryForwarding follows the native Function methods without giving
// similarly named methods or other callback positions a wrapper contract.
func isAdmittingTryForwarding(c *checker.Checker, call *ast.Node, path []pathStep) bool {
	if !ast.IsCallExpression(call) || len(path) == 0 || path[0].argument != 1 {
		return false
	}
	callee := ast.SkipParentheses(call.Expression())
	method := ""
	if ast.IsPropertyAccessExpression(callee) {
		method = callee.Name().Text()
	} else if ast.IsElementAccessExpression(callee) {
		key := c.GetTypeAtLocation(callee.AsElementAccessExpression().ArgumentExpression)
		if key == nil || !checker.IsTypeUsableAsPropertyName(key) {
			return false
		}
		method = checker.GetPropertyNameFromType(key)
	} else {
		return false
	}
	if method != "call" && method != "apply" {
		return false
	}
	owner := ownerOf(signatureDeclaration(c, call))
	if owner == nil || declarationName(owner) != method || !isLibFile(c, ast.GetSourceFileOfNode(owner)) ||
		!isAdmittingTryValue(c, callee.Expression(), nil, map[*ast.Node]bool{}) {
		return false
	}
	thunk := path[1:]
	if method == "apply" {
		array := ast.SkipOuterExpressions(call.Arguments()[1], ast.OEKParentheses|ast.OEKAssertions)
		if !ast.IsArrayLiteralExpression(array) || len(array.AsArrayLiteralExpression().Elements.Nodes) != 1 ||
			len(thunk) == 0 || !thunk[0].element {
			return false
		}
		thunk = thunk[1:]
	}
	return len(thunk) == 0 || len(thunk) == 1 && thunk[0].property == "try"
}

func isAdmittingTryValue(c *checker.Checker, expression *ast.Node, properties []string, seen map[*ast.Node]bool) bool {
	expression = ast.SkipParentheses(expression)
	if expression == nil || seen[expression] {
		return false
	}
	seen[expression] = true
	defer delete(seen, expression)
	if ast.IsNonNullExpression(expression) || ast.IsSatisfiesExpression(expression) || ast.IsExpressionWithTypeArguments(expression) {
		return isAdmittingTryValue(c, expression.Expression(), properties, seen)
	}
	if ast.IsConditionalExpression(expression) {
		value := expression.AsConditionalExpression()
		return isAdmittingTryValue(c, value.WhenTrue, properties, seen) && isAdmittingTryValue(c, value.WhenFalse, properties, seen)
	}
	if ast.IsBinaryExpression(expression) {
		binary := expression.AsBinaryExpression()
		switch binary.OperatorToken.Kind {
		case ast.KindCommaToken, ast.KindEqualsToken:
			return isAdmittingTryValue(c, binary.Right, properties, seen)
		case ast.KindBarBarToken, ast.KindAmpersandAmpersandToken, ast.KindQuestionQuestionToken:
			return isAdmittingTryValue(c, binary.Left, properties, seen) && isAdmittingTryValue(c, binary.Right, properties, seen)
		default:
			return false
		}
	}
	if ast.IsArrayLiteralExpression(expression) && len(properties) != 0 {
		position, err := strconv.Atoi(properties[0])
		if err != nil || position < 0 {
			return false
		}
		for index, element := range expression.AsArrayLiteralExpression().Elements.Nodes {
			if ast.IsSpreadElement(element) {
				return false
			}
			if index == position {
				return isAdmittingTryValue(c, element, properties[1:], seen)
			}
		}
		return false
	}
	if ast.IsObjectLiteralExpression(expression) && len(properties) != 0 {
		return isAdmittingTryObjectProperty(c, expression, properties, seen)
	}
	if ast.IsPropertyAccessExpression(expression) || ast.IsElementAccessExpression(expression) {
		name := ""
		if ast.IsPropertyAccessExpression(expression) {
			name = expression.Name().Text()
		} else {
			key := c.GetTypeAtLocation(expression.AsElementAccessExpression().ArgumentExpression)
			if key == nil || !checker.IsTypeUsableAsPropertyName(key) {
				return false
			}
			name = checker.GetPropertyNameFromType(key)
		}
		return isAdmittingTryValue(c, expression.Expression(), append([]string{name}, properties...), seen)
	}
	if ast.IsCallExpression(expression) {
		// Native bind with only thisArg retains the invoked function's contract.
		callee := ast.SkipParentheses(expression.Expression())
		declaration := signatureDeclaration(c, expression)
		owner := ownerOf(declaration)
		method := ""
		if ast.IsPropertyAccessExpression(callee) {
			method = callee.Name().Text()
		} else if ast.IsElementAccessExpression(callee) {
			key := c.GetTypeAtLocation(callee.AsElementAccessExpression().ArgumentExpression)
			if key != nil && checker.IsTypeUsableAsPropertyName(key) {
				method = checker.GetPropertyNameFromType(key)
			}
		}
		if len(expression.Arguments()) != 1 || method != "bind" ||
			owner == nil || declarationName(owner) != "bind" ||
			!isLibFile(c, ast.GetSourceFileOfNode(owner)) {
			return false
		}
		return isAdmittingTryValue(c, callee.Expression(), properties, seen)
	}
	if ast.IsIdentifier(expression) {
		symbol := c.GetSymbolAtLocation(expression)
		if parent := expression.Parent; parent != nil && ast.IsShorthandPropertyAssignment(parent) && parent.Name() == expression {
			symbol = c.GetShorthandAssignmentValueSymbol(parent)
		}

		if symbol != nil && symbol.Flags()&ast.SymbolFlagsAlias != 0 {
			symbol = c.GetAliasedSymbol(symbol)
		}
		if symbol != nil {
			for _, decl := range symbol.Declarations() {
				if ast.IsVariableDeclaration(decl) && decl.Type() == nil && decl.Initializer() != nil {
					if !ast.IsVarConst(decl) {
						return false
					}
					return isAdmittingTryValue(c, decl.Initializer(), properties, seen)
				}
				if ast.IsBindingElement(decl) {
					root := ast.GetRootDeclaration(decl)
					if !ast.IsVariableDeclaration(root) || !ast.IsVarConst(root) || root.Initializer() == nil {
						return false
					}
					// Preserve the existing direct object-binding contract, including
					// defaults whose source property already identifies the wrapper.
					if root.Type() == nil && decl.Parent.Parent == root && ast.IsObjectBindingPattern(decl.Parent) {
						name := decl.AsBindingElement().PropertyName
						if name == nil {
							name = decl.Name()
						}
						if ast.IsIdentifier(name) || ast.IsStringLiteral(name) {
							return isAdmittingTryValue(c, root.Initializer(), append([]string{name.Text()}, properties...), seen)
						}
					}
					path, ok := admittingTryBindingPath(c, decl, root)
					if !ok {
						return false
					}
					if root.Type() != nil {
						return isAdmittingTryType(c, c.GetTypeAtLocation(expression), properties, seen)
					}
					return isAdmittingTryValue(c, root.Initializer(), append(path, properties...), seen)
				}
			}
		}
	}
	return isAdmittingTryType(c, c.GetTypeAtLocation(expression), properties, seen)
}

// Follow the last possible writer of an object property. A spread preserves
// the wrapper's contract when it supplies that property; an unrelated spread
// cannot erase it. Optional and indexed writers may overwrite an earlier
// value, so they cannot establish an unconditional wrapper origin.
func isAdmittingTryObjectProperty(c *checker.Checker, object *ast.Node, properties []string, seen map[*ast.Node]bool) bool {
	members := object.AsObjectLiteralExpression().Properties.Nodes
	for index := len(members) - 1; index >= 0; index-- {
		member := members[index]
		if ast.IsSpreadAssignment(member) {
			value := c.GetTypeAtLocation(member.Expression())
			if value == nil {
				return false
			}
			if property := c.GetPropertyOfType(c.GetApparentType(value), properties[0]); property != nil {
				if property.Flags()&ast.SymbolFlagsOptional != 0 {
					return false
				}
				return isAdmittingTryValue(c, member.Expression(), properties, seen)
			}
			if value.Flags()&(checker.TypeFlagsAny|checker.TypeFlagsUnknown) != 0 || len(c.GetIndexInfosOfType(value)) != 0 {
				return false
			}
			continue
		}
		name := member.Name()
		if name == nil {
			return false
		}
		key := ""
		if ast.IsIdentifier(name) || ast.IsStringLiteral(name) || ast.IsNumericLiteral(name) {
			key = name.Text()
		} else if ast.IsComputedPropertyName(name) {
			typeOfKey := c.GetTypeAtLocation(name.AsComputedPropertyName().Expression)
			if typeOfKey == nil || !checker.IsTypeUsableAsPropertyName(typeOfKey) {
				return false
			}
			key = checker.GetPropertyNameFromType(typeOfKey)
		} else {
			return false
		}
		if key != properties[0] {
			continue
		}
		if ast.IsPropertyAssignment(member) {
			return isAdmittingTryValue(c, member.Initializer(), properties[1:], seen)
		}
		if ast.IsShorthandPropertyAssignment(member) {
			return isAdmittingTryValue(c, member.Name(), properties[1:], seen)
		}
		return false
	}
	return false
}

func isAdmittingTryType(c *checker.Checker, value *checker.Type, properties []string, seen map[*ast.Node]bool) bool {
	if value == nil {
		return false
	}
	for _, member := range unionMembers(value) {
		// A nullish alternative cannot invoke the supplied thunk.
		if member.Flags()&(checker.TypeFlagsNull|checker.TypeFlagsUndefined|checker.TypeFlagsVoid) != 0 {
			continue
		}
		if len(properties) != 0 {
			property := c.GetPropertyOfType(c.GetApparentType(member), properties[0])
			if property == nil {
				return false
			}
			followed := false
			for _, decl := range property.Declarations() {
				if ast.IsShorthandPropertyAssignment(decl) {
					if !isAdmittingTryValue(c, decl.Name(), properties[1:], seen) {
						return false
					}
					followed = true
					break
				}

				if ast.IsPropertyAssignment(decl) || ast.IsPropertyDeclaration(decl) && decl.Type() == nil && decl.Initializer() != nil {
					if !isAdmittingTryValue(c, decl.Initializer(), properties[1:], seen) {
						return false
					}
					followed = true
					break
				}
				if ast.IsGetAccessorDeclaration(decl) && decl.Type() == nil {
					return false
				}
			}
			if !followed && !isAdmittingTryType(c, c.GetTypeOfPropertyOfType(member, properties[0]), properties[1:], seen) {
				return false
			}
			continue
		}
		signatures := c.GetSignaturesOfType(member, checker.SignatureKindCall)
		if len(signatures) == 0 {
			return false
		}
		for _, signature := range signatures {
			for signature.Target() != nil {
				signature = signature.Target()
			}
			owner := ownerOf(signature.Declaration())
			if owner == nil || !slices.Contains([]string{"try_", "try", "tryPromise"}, declarationName(owner)) {
				return false
			}
			file := ast.GetSourceFileOfNode(owner)
			if moduleOf(file) != "Effect" || packageOf(c, file) != "effect" {
				return false
			}
		}
	}
	return true
}

// A nested constant binding follows its object keys and array positions back
// to the root initializer. Defaults and rest bindings can select other values.
func admittingTryBindingPath(c *checker.Checker, binding, root *ast.Node) ([]string, bool) {
	var path []string
	for binding != root {
		if !ast.IsBindingElement(binding) || binding.Initializer() != nil || binding.AsBindingElement().DotDotDotToken != nil {
			return nil, false
		}
		pattern := binding.Parent
		if pattern == nil {
			return nil, false
		}
		key := ""
		if ast.IsArrayBindingPattern(pattern) {
			key = strconv.Itoa(slices.Index(pattern.AsBindingPattern().Elements.Nodes, binding))
		} else if ast.IsObjectBindingPattern(pattern) {
			name := binding.AsBindingElement().PropertyName
			if name == nil {
				name = binding.Name()
			}
			if ast.IsIdentifier(name) || ast.IsStringLiteral(name) || ast.IsNumericLiteral(name) {
				key = name.Text()
			} else if ast.IsComputedPropertyName(name) {
				value := c.GetTypeAtLocation(name.AsComputedPropertyName().Expression)
				if value == nil || !checker.IsTypeUsableAsPropertyName(value) {
					return nil, false
				}
				key = checker.GetPropertyNameFromType(value)
			} else {
				return nil, false
			}
		} else {
			return nil, false
		}
		path = append([]string{key}, path...)
		binding = pattern.Parent
	}
	return path, true
}
