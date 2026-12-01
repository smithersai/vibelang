// The native side of this case: plain C, built by run.mjs with `cc -shared`.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct { uint32_t width; uint32_t height; uint8_t channels; } ImageHeader;
typedef struct { uint8_t version; ImageHeader header; uint64_t pts; } Frame;
// Vibe ABI v1: the trailing out_err of a function that declares an error.
typedef struct { int32_t code; const uint8_t* msg_ptr; size_t msg_len; } VibeError;

// The layout the C compiler gives the structs, for the case to compare.
uint64_t header_sizeof(void) { return sizeof(ImageHeader); }
uint64_t header_offsetof_channels(void) { return offsetof(ImageHeader, channels); }
uint64_t frame_sizeof(void) { return sizeof(Frame); }
uint64_t frame_offsetof_header(void) { return offsetof(Frame, header); }
uint64_t frame_offsetof_pts(void) { return offsetof(Frame, pts); }

// A struct of pointer-sized fields: a pointer, a (ptr, len) slice, a C string.
typedef struct { const uint8_t* data; struct { const uint8_t* ptr; size_t len; } bytes; const char* label; } Span;
uint64_t span_sizeof(void) { return sizeof(Span); }
uint64_t span_offsetof_label(void) { return offsetof(Span, label); }

// Slices of elements wider than a byte: len counts elements, not bytes.
uint64_t sum_u32(const uint32_t* xs, size_t len) {
  uint64_t sum = 0;
  for (size_t i = 0; i < len; i++) sum += xs[i];
  return sum;
}
void scale_f64(double* xs, size_t len, double k) {
  for (size_t i = 0; i < len; i++) xs[i] *= k;
}
int64_t min_i64(const int64_t* xs, size_t len) {
  int64_t min = xs[0];
  for (size_t i = 1; i < len; i++) if (xs[i] < min) min = xs[i];
  return min;
}

int32_t add_i32(int32_t a, int32_t b) { return a + b; }
double mul_f64(double a, double b) { return a * b; }
bool is_even(uint32_t n) { return n % 2 == 0; }

uint64_t sum_bytes(const uint8_t* bytes, size_t len) {
  uint64_t sum = 0;
  for (size_t i = 0; i < len; i++) sum += bytes[i];
  return sum;
}

uint64_t image_pixel_count(const ImageHeader* hdr) {
  return (uint64_t)hdr->width * hdr->height * hdr->channels;
}

uint64_t frame_pts(const Frame* frame) { return frame->pts + frame->header.width; }

uint64_t xor_inplace(uint8_t* buf, size_t len, uint8_t key) {
  for (size_t i = 0; i < len; i++) buf[i] ^= key;
  return len;
}

static const char TOO_SMALL[] = "output buffer too small";

void image_fill(const uint8_t* input, size_t input_len, ImageHeader* out_hdr, uint8_t* out, size_t out_len, VibeError* err) {
  err->code = 0;
  if (out_len < input_len) {
    err->code = 7;
    err->msg_ptr = (const uint8_t*)TOO_SMALL;
    err->msg_len = sizeof(TOO_SMALL) - 1;
    return;
  }
  for (size_t i = 0; i < input_len; i++) out[i] = (uint8_t)(input[i] + 1);
  out_hdr->width = (uint32_t)input_len;
  out_hdr->height = 1;
  out_hdr->channels = 1;
}
