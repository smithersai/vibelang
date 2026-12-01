package vibelang

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestFfiStructLayoutUnitAndErrors(t *testing.T) {
	t.Parallel()
	known := map[string]FfiStructLayout{}
	img, code, err := ComputeFfiStructLayout("ImageHeader", []FfiFieldSpec{
		{Name: "width", Type: "u32"},
		{Name: "height", Type: "u32"},
		{Name: "channels", Type: "u8"},
	}, known, DefaultFfiTarget64)
	if err != nil || code != "" {
		t.Fatalf("unexpected error: %s %v", code, err)
	}
	if img.Size != 12 || img.Align != 4 || img.Offsets["width"] != 0 || img.Offsets["height"] != 4 || img.Offsets["channels"] != 8 {
		t.Fatalf("unexpected ImageHeader layout: %+v", img)
	}
	known["ImageHeader"] = img

	frame, code, err := ComputeFfiStructLayout("Frame", []FfiFieldSpec{
		{Name: "version", Type: "u8"},
		{Name: "header", Type: "ImageHeader"},
		{Name: "pts", Type: "u64"},
		{Name: "keyframe", Type: "bool"},
	}, known, DefaultFfiTarget64)
	if err != nil || code != "" {
		t.Fatalf("unexpected Frame error: %s %v", code, err)
	}
	if frame.Size != 32 || frame.Align != 8 || frame.Offsets["version"] != 0 || frame.Offsets["header"] != 4 || frame.Offsets["pts"] != 16 || frame.Offsets["keyframe"] != 24 {
		t.Fatalf("unexpected Frame layout: %+v", frame)
	}

	if _, code, err := ComputeFfiStructLayout("BadMap", []FfiFieldSpec{{Name: "m", Type: "Map<string,number>"}}, known, DefaultFfiTarget64); err == nil || code != "EK8101" {
		t.Fatalf("expected EK8101, got code=%q err=%v", code, err)
	}
	if _, code, err := ComputeFfiStructLayout("Node", []FfiFieldSpec{{Name: "next", Type: "Node"}}, known, DefaultFfiTarget64); err == nil || code != "EK8102" {
		t.Fatalf("expected EK8102 for recursion, got code=%q err=%v", code, err)
	}
	if _, code, err := ComputeFfiStructLayout("Dyn", []FfiFieldSpec{{Name: "xs", Type: "u8[]"}}, known, DefaultFfiTarget64); err == nil || code != "EK8102" {
		t.Fatalf("expected EK8102 for dynamic array, got code=%q err=%v", code, err)
	}
}

func TestFfiDifferentialAbiLayoutC_Zig_Rust_Go(t *testing.T) {
	tmp := t.TempDir()
	known := map[string]FfiStructLayout{}
	img, _, err := ComputeFfiStructLayout("ImageHeader", []FfiFieldSpec{
		{Name: "width", Type: "u32"},
		{Name: "height", Type: "u32"},
		{Name: "channels", Type: "u8"},
	}, known, DefaultFfiTarget64)
	if err != nil {
		t.Fatal(err)
	}
	known["ImageHeader"] = img

	pkt, _, err := ComputeFfiStructLayout("Packet", []FfiFieldSpec{
		{Name: "flag", Type: "bool"},
		{Name: "seq", Type: "u32"},
		{Name: "kind", Type: "u8"},
		{Name: "timestamp", Type: "u64"},
		{Name: "score", Type: "f32"},
		{Name: "weight", Type: "f64"},
	}, known, DefaultFfiTarget64)
	if err != nil {
		t.Fatal(err)
	}
	frame, _, err := ComputeFfiStructLayout("Frame", []FfiFieldSpec{
		{Name: "version", Type: "u8"},
		{Name: "header", Type: "ImageHeader"},
		{Name: "pts", Type: "u64"},
		{Name: "keyframe", Type: "bool"},
	}, known, DefaultFfiTarget64)
	if err != nil {
		t.Fatal(err)
	}

	want := fmt.Sprintf(
		"ImageHeader:%d,%d,%d,%d,%d\nPacket:%d,%d,%d,%d,%d,%d,%d,%d\nFrame:%d,%d,%d,%d,%d,%d\n",
		img.Size, img.Align, img.Offsets["width"], img.Offsets["height"], img.Offsets["channels"],
		pkt.Size, pkt.Align, pkt.Offsets["flag"], pkt.Offsets["seq"], pkt.Offsets["kind"], pkt.Offsets["timestamp"], pkt.Offsets["score"], pkt.Offsets["weight"],
		frame.Size, frame.Align, frame.Offsets["version"], frame.Offsets["header"], frame.Offsets["pts"], frame.Offsets["keyframe"],
	)

	t.Run("C", func(t *testing.T) {
		requireFfiToolchain(t, "cc")
		got := runLayoutProbeC(t, tmp)
		if got != want {
			t.Fatalf("C ABI mismatch:\nwant:\n%s\ngot:\n%s", want, got)
		}
	})
	t.Run("Zig", func(t *testing.T) {
		requireFfiToolchain(t, "zig")
		got := runLayoutProbeZig(t, tmp)
		if got != want {
			t.Fatalf("Zig ABI mismatch:\nwant:\n%s\ngot:\n%s", want, got)
		}
	})
	t.Run("Rust", func(t *testing.T) {
		requireFfiToolchain(t, "rustc")
		got := runLayoutProbeRust(t, tmp)
		if got != want {
			t.Fatalf("Rust ABI mismatch:\nwant:\n%s\ngot:\n%s", want, got)
		}
	})
	t.Run("Go", func(t *testing.T) {
		requireFfiToolchain(t, "go")
		got := runLayoutProbeGo(t, tmp)
		if got != want {
			t.Fatalf("Go ABI mismatch:\nwant:\n%s\ngot:\n%s", want, got)
		}
	})
}

// requireFfiToolchain skips a differential probe whose compiler is not
// installed. VIBELANG_FFI_REQUIRE=1 makes a missing compiler a failure, so
// a gate that means to cover every language cannot pass by skipping.
func requireFfiToolchain(t *testing.T, tool string) {
	t.Helper()
	if _, err := exec.LookPath(tool); err != nil {
		if os.Getenv("VIBELANG_FFI_REQUIRE") == "1" {
			t.Fatalf("%s is required by VIBELANG_FFI_REQUIRE=1 but is not installed: %v", tool, err)
		}
		t.Skipf("%s is not installed; its ABI layout is not verified here", tool)
	}
}

func runLayoutProbeC(t *testing.T, dir string) string {
	t.Helper()
	src := `#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdalign.h>
typedef struct { uint32_t width; uint32_t height; uint8_t channels; } ImageHeader;
typedef struct { bool flag; uint32_t seq; uint8_t kind; uint64_t timestamp; float score; double weight; } Packet;
typedef struct { uint8_t version; ImageHeader header; uint64_t pts; bool keyframe; } Frame;
int main(void) {
  printf("ImageHeader:%zu,%zu,%zu,%zu,%zu\n", sizeof(ImageHeader), alignof(ImageHeader), offsetof(ImageHeader, width), offsetof(ImageHeader, height), offsetof(ImageHeader, channels));
  printf("Packet:%zu,%zu,%zu,%zu,%zu,%zu,%zu,%zu\n", sizeof(Packet), alignof(Packet), offsetof(Packet, flag), offsetof(Packet, seq), offsetof(Packet, kind), offsetof(Packet, timestamp), offsetof(Packet, score), offsetof(Packet, weight));
  printf("Frame:%zu,%zu,%zu,%zu,%zu,%zu\n", sizeof(Frame), alignof(Frame), offsetof(Frame, version), offsetof(Frame, header), offsetof(Frame, pts), offsetof(Frame, keyframe));
  return 0;
}`
	cPath := filepath.Join(dir, "probe.c")
	binPath := filepath.Join(dir, "probe_c")
	if err := os.WriteFile(cPath, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("cc", "-std=c11", cPath, "-o", binPath).CombinedOutput(); err != nil {
		t.Fatalf("cc failed: %v\n%s", err, string(out))
	}
	out, err := exec.Command(binPath).CombinedOutput()
	if err != nil {
		t.Fatalf("probe_c failed: %v\n%s", err, string(out))
	}
	return string(out)
}

func runLayoutProbeZig(t *testing.T, dir string) string {
	t.Helper()
	ffiProbeToolchain(t, "zig")
	src := `const std = @import("std");
const ImageHeader = extern struct { width: u32, height: u32, channels: u8 };
const Packet = extern struct { flag: bool, seq: u32, kind: u8, timestamp: u64, score: f32, weight: f64 };
const Frame = extern struct { version: u8, header: ImageHeader, pts: u64, keyframe: bool };
pub fn main() void {
    std.debug.print("ImageHeader:{d},{d},{d},{d},{d}\n", .{ @sizeOf(ImageHeader), @alignOf(ImageHeader), @offsetOf(ImageHeader, "width"), @offsetOf(ImageHeader, "height"), @offsetOf(ImageHeader, "channels") });
    std.debug.print("Packet:{d},{d},{d},{d},{d},{d},{d},{d}\n", .{ @sizeOf(Packet), @alignOf(Packet), @offsetOf(Packet, "flag"), @offsetOf(Packet, "seq"), @offsetOf(Packet, "kind"), @offsetOf(Packet, "timestamp"), @offsetOf(Packet, "score"), @offsetOf(Packet, "weight") });
    std.debug.print("Frame:{d},{d},{d},{d},{d},{d}\n", .{ @sizeOf(Frame), @alignOf(Frame), @offsetOf(Frame, "version"), @offsetOf(Frame, "header"), @offsetOf(Frame, "pts"), @offsetOf(Frame, "keyframe") });
}`
	zPath := filepath.Join(dir, "probe.zig")
	binPath := filepath.Join(dir, "probe_zig")
	if err := os.WriteFile(zPath, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("zig", "build-exe", "-femit-bin="+binPath, zPath)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("zig failed: %v\n%s", err, string(out))
	}
	out, err := exec.Command(binPath).CombinedOutput()
	if err != nil {
		t.Fatalf("probe_zig failed: %v\n%s", err, string(out))
	}
	return string(out)
}

func runLayoutProbeRust(t *testing.T, dir string) string {
	t.Helper()
	ffiProbeToolchain(t, "rustc")
	src := `use std::mem::{align_of, offset_of, size_of};
#[repr(C)] struct ImageHeader { width: u32, height: u32, channels: u8 }
#[repr(C)] struct Packet { flag: bool, seq: u32, kind: u8, timestamp: u64, score: f32, weight: f64 }
#[repr(C)] struct Frame { version: u8, header: ImageHeader, pts: u64, keyframe: bool }
fn main() {
    println!("ImageHeader:{},{},{},{},{}", size_of::<ImageHeader>(), align_of::<ImageHeader>(), offset_of!(ImageHeader, width), offset_of!(ImageHeader, height), offset_of!(ImageHeader, channels));
    println!("Packet:{},{},{},{},{},{},{},{}", size_of::<Packet>(), align_of::<Packet>(), offset_of!(Packet, flag), offset_of!(Packet, seq), offset_of!(Packet, kind), offset_of!(Packet, timestamp), offset_of!(Packet, score), offset_of!(Packet, weight));
    println!("Frame:{},{},{},{},{},{}", size_of::<Frame>(), align_of::<Frame>(), offset_of!(Frame, version), offset_of!(Frame, header), offset_of!(Frame, pts), offset_of!(Frame, keyframe));
}`
	rPath := filepath.Join(dir, "probe.rs")
	binPath := filepath.Join(dir, "probe_rs")
	if err := os.WriteFile(rPath, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("rustc", rPath, "-o", binPath).CombinedOutput(); err != nil {
		t.Fatalf("rustc failed: %v\n%s", err, string(out))
	}
	out, err := exec.Command(binPath).CombinedOutput()
	if err != nil {
		t.Fatalf("probe_rs failed: %v\n%s", err, string(out))
	}
	return string(out)
}

func runLayoutProbeGo(t *testing.T, dir string) string {
	t.Helper()
	src := `package main
import (
	"fmt"
	"unsafe"
)
type ImageHeader struct { width uint32; height uint32; channels uint8 }
type Packet struct { flag bool; seq uint32; kind uint8; timestamp uint64; score float32; weight float64 }
type Frame struct { version uint8; header ImageHeader; pts uint64; keyframe bool }
func main() {
	var ih ImageHeader
	var p Packet
	var f Frame
	fmt.Printf("ImageHeader:%d,%d,%d,%d,%d\n", unsafe.Sizeof(ih), unsafe.Alignof(ih), unsafe.Offsetof(ih.width), unsafe.Offsetof(ih.height), unsafe.Offsetof(ih.channels))
	fmt.Printf("Packet:%d,%d,%d,%d,%d,%d,%d,%d\n", unsafe.Sizeof(p), unsafe.Alignof(p), unsafe.Offsetof(p.flag), unsafe.Offsetof(p.seq), unsafe.Offsetof(p.kind), unsafe.Offsetof(p.timestamp), unsafe.Offsetof(p.score), unsafe.Offsetof(p.weight))
	fmt.Printf("Frame:%d,%d,%d,%d,%d,%d\n", unsafe.Sizeof(f), unsafe.Alignof(f), unsafe.Offsetof(f.version), unsafe.Offsetof(f.header), unsafe.Offsetof(f.pts), unsafe.Offsetof(f.keyframe))
}`
	goDir := filepath.Join(dir, "goprobe")
	if err := os.MkdirAll(goDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(goDir, "go.mod"), []byte("module probe\n\ngo 1.22\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(goDir, "main.go"), []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("go", "run", ".")
	cmd.Dir = goDir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("go run probe failed: %v\n%s", err, string(out))
	}
	return string(out)
}

func TestFfiMultiLangExtractorsAndCompilerCache(t *testing.T) {
	cEx, err := ExtractCExports(`int32_t add_i32(int32_t a, int32_t b) { return a + b; }`)
	if err != nil || cEx["add_i32"].Return != "i32" || len(cEx["add_i32"].Params) != 2 {
		t.Fatalf("unexpected C exports: %+v err=%v", cEx, err)
	}
	zEx, err := ExtractZigExports(`export fn fast_hash(ptr: [*]const u8, len: u64) callconv(.c) u64 { return len; }`)
	if err != nil || zEx["fast_hash"].Return != "u64" || len(zEx["fast_hash"].Params) != 2 {
		t.Fatalf("unexpected Zig exports: %+v err=%v", zEx, err)
	}
	rEx, err := ExtractRustExports(`#[unsafe(no_mangle)] pub extern "C" fn parse_len(ptr: *const u8, len: u64) -> u64 { len }`)
	if err != nil || rEx["parse_len"].Return != "u64" || len(rEx["parse_len"].Params) != 2 {
		t.Fatalf("unexpected Rust exports: %+v err=%v", rEx, err)
	}
	gEx, err := ExtractGoExports("package main\nimport \"C\"\n//export verify_go\nfunc verify_go(a C.int32_t, b C.int32_t) C.int32_t { return a + b }\nfunc main() {}\n")
	if err != nil || gEx["verify_go"].Return != "i32" || len(gEx["verify_go"].Params) != 2 {
		t.Fatalf("unexpected Go exports: %+v err=%v", gEx, err)
	}

	tmp := t.TempDir()
	cache := filepath.Join(tmp, "cache")
	cSrc := filepath.Join(tmp, "math.c")
	_ = os.WriteFile(cSrc, []byte(`#include <stdint.h>`+"\n"+`int32_t add_i32(int32_t a, int32_t b) { return a + b; }`+"\n"), 0o644)
	art1, err := CompileFfiSource(cSrc, cache)
	if err != nil || !strings.HasSuffix(art1, "."+ffiSharedSuffix()) {
		t.Fatalf("CompileFfiSource(.c) failed: %s %v", art1, err)
	}
	art2, err := CompileFfiSource(cSrc, cache)
	if err != nil || art1 != art2 {
		t.Fatalf("expected deterministic cache hit: %s vs %s err=%v", art1, art2, err)
	}
}

// ffiProbeToolchain skips a differential probe whose compiler is not
// installed, unless VIBELANG_FFI_REQUIRE_TOOLCHAINS=1 demands every probe.
func ffiProbeToolchain(t *testing.T, tool string) {
	t.Helper()
	if _, err := exec.LookPath(tool); err != nil && os.Getenv("VIBELANG_FFI_REQUIRE_TOOLCHAINS") != "1" {
		t.Skipf("%s is not installed; set VIBELANG_FFI_REQUIRE_TOOLCHAINS=1 to require it", tool)
	}
}
