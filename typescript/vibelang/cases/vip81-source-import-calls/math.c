#include <stddef.h>
#include <stdint.h>
int32_t add_i32(int32_t a, int32_t b) { return a + b; }
uint64_t sum_bytes(const uint8_t* bytes, size_t len) {
  uint64_t sum = 0;
  for (size_t i = 0; i < len; i++) sum += bytes[i];
  return sum;
}
void fill_bytes(uint8_t* out, size_t len, uint8_t value) {
  for (size_t i = 0; i < len; i++) out[i] = value;
}
