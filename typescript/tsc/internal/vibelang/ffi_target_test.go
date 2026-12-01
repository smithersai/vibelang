package vibelang

import "testing"

// The i386 System V ABI aligns 8-byte scalars to 4 bytes inside structs;
// 32-bit ARM and 32-bit Windows keep 8.
func TestFfiStructLayoutThirtyTwoBitTargets(t *testing.T) {
	t.Parallel()
	fields := []FfiFieldSpec{{Name: "tag", Type: "u8"}, {Name: "value", Type: "u64"}}
	cases := []struct {
		triple              string
		offset, size, align int
	}{
		{"i386-linux-gnu", 4, 12, 4},
		{"i686-unknown-linux-gnu", 4, 12, 4},
		{"i686-pc-windows-msvc", 8, 16, 8},
		{"i686-w64-mingw32", 8, 16, 8},
		{"i686-pc-win32", 8, 16, 8},
		{"armv7-unknown-linux-gnueabihf", 8, 16, 8},
		{"wasm32-unknown-unknown", 8, 16, 8},
	}
	for _, tc := range cases {
		got, code, err := ComputeFfiStructLayout("Tagged", fields, nil, FfiTarget{Triple: tc.triple, PointerSize: 4})
		if err != nil || code != "" {
			t.Fatalf("%s: unexpected error %s %v", tc.triple, code, err)
		}
		if got.Offsets["value"] != tc.offset || got.Size != tc.size || got.Align != tc.align {
			t.Errorf("%s: got offset %d size %d align %d, want %d %d %d", tc.triple, got.Offsets["value"], got.Size, got.Align, tc.offset, tc.size, tc.align)
		}
	}
	f64, _, err := ComputeFfiStructLayout("D", []FfiFieldSpec{{Name: "a", Type: "u8"}, {Name: "d", Type: "f64"}, {Name: "p", Type: "ptr<void>"}}, nil, FfiTarget{Triple: "i386-linux-gnu", PointerSize: 4})
	if err != nil || f64.Offsets["d"] != 4 || f64.Offsets["p"] != 12 || f64.Size != 16 {
		t.Errorf("i386 f64 layout: %+v %v", f64, err)
	}
}
