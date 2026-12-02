package core

import "reflect"

// EmitTransformConfig configures a named post-check emit transform plugin in tsconfig.json.
type EmitTransformConfig struct {
	Name    string         `json:"name"`
	Options map[string]any `json:"options,omitempty"`
	Enabled *bool          `json:"enabled,omitempty"`
}

// IsEnabled reports whether this emit transform entry is active (defaults to true when Enabled is nil).
func (c EmitTransformConfig) IsEnabled() bool {
	return c.Enabled == nil || *c.Enabled
}

// EmitTransformConfigsEqual reports whether two EmitTransformConfig slices are equal,
// preserving nil versus empty slice distinction.
func EmitTransformConfigsEqual(a, b []EmitTransformConfig) bool {
	if (a == nil) != (b == nil) {
		return false
	}
	return reflect.DeepEqual(a, b)
}
