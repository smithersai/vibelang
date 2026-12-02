package tsoptions

import (
	"github.com/microsoft/TypeScript/tsc/internal/collections"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// parseAnalyzerConfigs decodes a tsconfig "analyzers" array into typed AnalyzerConfig entries.
// It accepts both JSON-parsed *collections.OrderedMap[string, any] entries and standard Go
// map[string]any entries (e.g. from deserialized build info or programmatic callers).
func parseAnalyzerConfigs(value any) []core.AnalyzerConfig {
	if typed, ok := value.([]core.AnalyzerConfig); ok {
		return typed
	}
	items, ok := value.([]any)
	if !ok {
		return nil
	}
	result := make([]core.AnalyzerConfig, 0, len(items))
	for _, item := range items {
		if cfg, ok := parseSingleAnalyzerConfig(item); ok {
			result = append(result, cfg)
		}
	}
	return result
}

func parseSingleAnalyzerConfig(item any) (core.AnalyzerConfig, bool) {
	switch m := item.(type) {
	case core.AnalyzerConfig:
		return m, true
	case *collections.OrderedMap[string, any]:
		if m == nil {
			return core.AnalyzerConfig{}, false
		}
		var cfg core.AnalyzerConfig
		cfg.Name = ParseString(m.GetOrZero("name"))
		if rawEnabled, exists := m.Get("enabled"); exists {
			if b, ok := rawEnabled.(bool); ok {
				cfg.Enabled = &b
			}
		}
		if rawOpts, exists := m.Get("options"); exists {
			if opts, ok := normalizeAnalyzerValue(rawOpts).(map[string]any); ok {
				cfg.Options = opts
			}
		}
		return cfg, true
	case map[string]any:
		if m == nil {
			return core.AnalyzerConfig{}, false
		}
		var cfg core.AnalyzerConfig
		cfg.Name = ParseString(m["name"])
		if rawEnabled, exists := m["enabled"]; exists {
			if b, ok := rawEnabled.(bool); ok {
				cfg.Enabled = &b
			}
		}
		if rawOpts, exists := m["options"]; exists {
			if opts, ok := normalizeAnalyzerValue(rawOpts).(map[string]any); ok {
				cfg.Options = opts
			}
		}
		return cfg, true
	default:
		return core.AnalyzerConfig{}, false
	}
}

func normalizeAnalyzerValue(v any) any {
	switch x := v.(type) {
	case *collections.OrderedMap[string, any]:
		if x == nil {
			return nil
		}
		out := make(map[string]any, x.Size())
		for k, val := range x.Entries() {
			out[k] = normalizeAnalyzerValue(val)
		}
		return out
	case map[string]any:
		if x == nil {
			return nil
		}
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = normalizeAnalyzerValue(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, elem := range x {
			out[i] = normalizeAnalyzerValue(elem)
		}
		return out
	default:
		return v
	}
}
