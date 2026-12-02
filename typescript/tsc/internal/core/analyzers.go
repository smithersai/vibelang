package core

import "reflect"

// AnalyzerConfig configures a named post-check analyzer plugin in tsconfig.json:
//
//	"analyzers": [
//	  { "name": "vibelang-effect", "options": { ... }, "enabled": true }
//	]
type AnalyzerConfig struct {
	Name    string         `json:"name"`
	Options map[string]any `json:"options,omitempty"`
	Enabled *bool          `json:"enabled,omitempty"`
}

// IsEnabled reports whether this analyzer entry is active (defaults to true when Enabled is nil).
func (a AnalyzerConfig) IsEnabled() bool {
	return a.Enabled == nil || *a.Enabled
}

// AnalyzerConfigsEqual compares two AnalyzerConfig slices by value, distinguishing nil from empty.
func AnalyzerConfigsEqual(a, b []AnalyzerConfig) bool {
	if (a == nil) != (b == nil) || len(a) != len(b) {
		return false
	}
	return reflect.DeepEqual(a, b)
}
