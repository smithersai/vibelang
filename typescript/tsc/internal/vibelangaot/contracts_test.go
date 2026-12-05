package vibelangaot

import (
	"encoding/json"
	"testing"
)

func TestSABControlLayoutAndWireLayout(t *testing.T) {
	if SABHeaderBytes != 64 || SABWordPayloadBytes >= 16 {
		t.Fatalf("SAB header contract violated: header=%d lastWord=%d", SABHeaderBytes, SABWordPayloadBytes)
	}
	wl := ComputeWireLayout("Order", 7, []FieldDecl{
		{Name: "id", TypeText: "int32"},
		{Name: "amount", TypeText: "number"},
		{Name: "active", TypeText: "boolean"},
		{Name: "label", TypeText: "string"},
	})
	if wl.TagID != 7 || wl.Alignment != 8 {
		t.Fatalf("unexpected wire layout header: %+v", wl)
	}
	if len(wl.Fields) != 4 {
		t.Fatalf("expected 4 wire fields, got %d", len(wl.Fields))
	}
	// Tag is bytes 0..4, int32 id at 4..8, float64 amount aligned to 8..16, bool at 16..20, string at 20..28, padded to 32.
	if wl.Fields[0].Offset != 4 || wl.Fields[1].Offset != 8 || wl.Fields[2].Offset != 16 || wl.Fields[3].Offset != 20 || wl.ByteSize != 32 {
		t.Fatalf("unexpected wire field offsets/size: %+v", wl)
	}
}

func TestOracleAndGateJSONContracts(t *testing.T) {
	res := DiffOracleResult{Kind: "effect", Called: []string{"init"}, Events: []string{"a", "b"}, Exit: map[string]any{"_tag": "Success", "value": 42}}
	raw, err := json.Marshal(res)
	if err != nil {
		t.Fatal(err)
	}
	var round DiffOracleResult
	if err := json.Unmarshal(raw, &round); err != nil {
		t.Fatal(err)
	}
	if round.Kind != "effect" || len(round.Events) != 2 {
		t.Fatalf("round-trip mismatch: %+v", round)
	}

	gate := ExplainGateResult{AppTypedPercent: 97.5, EffectImportFound: false}
	if err := gate.Validate(95.0, true); err != nil {
		t.Fatalf("valid gate rejected: %v", err)
	}
	bad := ExplainGateResult{AppTypedPercent: 80.0, EffectImportFound: true}
	if err := bad.Validate(95.0, true); err == nil {
		t.Fatal("expected gate validation error")
	}
}
