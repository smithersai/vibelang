package tsoptions

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/collections"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

// parseEmitTransformConfigs converts a parsed tsconfig "emitTransforms" array
// into typed core.EmitTransformConfig entries.
func parseEmitTransformConfigs(value any) []core.EmitTransformConfig {
	if value == nil {
		return nil
	}
	if configs, ok := value.([]core.EmitTransformConfig); ok {
		return configs
	}
	items, ok := value.([]any)
	if !ok {
		return nil
	}
	result := make([]core.EmitTransformConfig, 0, len(items))
	for _, item := range items {
		switch m := item.(type) {
		case core.EmitTransformConfig:
			result = append(result, m)
		case *collections.OrderedMap[string, any]:
			if m == nil {
				continue
			}
			cfg := core.EmitTransformConfig{
				Name: ParseString(m.GetOrZero("name")),
			}
			if rawOpts, has := m.Get("options"); has && rawOpts != nil {
				if converted, ok := normalizeEmitTransformValue(rawOpts).(map[string]any); ok {
					cfg.Options = converted
				}
			}
			if rawEnabled, has := m.Get("enabled"); has && rawEnabled != nil {
				if enabled, ok := rawEnabled.(bool); ok {
					cfg.Enabled = &enabled
				}
			}
			result = append(result, cfg)
		case map[string]any:
			if m == nil {
				continue
			}
			cfg := core.EmitTransformConfig{
				Name: ParseString(m["name"]),
			}
			if rawOpts, has := m["options"]; has && rawOpts != nil {
				if converted, ok := normalizeEmitTransformValue(rawOpts).(map[string]any); ok {
					cfg.Options = converted
				}
			}
			if rawEnabled, has := m["enabled"]; has && rawEnabled != nil {
				if enabled, ok := rawEnabled.(bool); ok {
					cfg.Enabled = &enabled
				}
			}
			result = append(result, cfg)
		}
	}
	return result
}

func normalizeEmitTransformValue(v any) any {
	switch x := v.(type) {
	case *collections.OrderedMap[string, any]:
		if x == nil {
			return nil
		}
		out := make(map[string]any, x.Size())
		for k, val := range x.Entries() {
			out[k] = normalizeEmitTransformValue(val)
		}
		return out
	case map[string]any:
		if x == nil {
			return nil
		}
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = normalizeEmitTransformValue(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, elem := range x {
			out[i] = normalizeEmitTransformValue(elem)
		}
		return out
	default:
		return v
	}
}

// validateEmitTransformConfig validates a single element object in "emitTransforms".
func validateEmitTransformConfig(value any, valueExpression *ast.Expression, sourceFile *ast.SourceFile) []*ast.Diagnostic {
	object, ok := value.(*collections.OrderedMap[string, any])
	if !ok || object == nil {
		return nil // convertJsonOption already reported that the element is not an object
	}
	var errors []*ast.Diagnostic
	report := func(node *ast.Node, message *diagnostics.Message, args ...any) {
		if node == nil {
			node = valueExpression
		}
		errors = append(errors, CreateDiagnosticForNodeInSourceFileOrCompilerDiagnostic(sourceFile, node, message, args...))
	}
	nameVal, hasName := object.Get("name")
	if nameStr, ok := nameVal.(string); !hasName || !ok || nameStr == "" {
		report(jsonInitializer(jsonProperty(valueExpression, "name")), diagnostics.Compiler_option_0_requires_a_value_of_type_1, "emitTransforms[].name", "string")
	}
	if optsVal, hasOpts := object.Get("options"); hasOpts && optsVal != nil {
		if _, ok := optsVal.(*collections.OrderedMap[string, any]); !ok {
			if _, okMap := optsVal.(map[string]any); !okMap {
				report(jsonInitializer(jsonProperty(valueExpression, "options")), diagnostics.Compiler_option_0_requires_a_value_of_type_1, "emitTransforms[].options", "object")
			}
		}
	}
	if enabledVal, hasEnabled := object.Get("enabled"); hasEnabled && enabledVal != nil {
		if _, ok := enabledVal.(bool); !ok {
			report(jsonInitializer(jsonProperty(valueExpression, "enabled")), diagnostics.Compiler_option_0_requires_a_value_of_type_1, "emitTransforms[].enabled", "boolean")
		}
	}
	return errors
}
