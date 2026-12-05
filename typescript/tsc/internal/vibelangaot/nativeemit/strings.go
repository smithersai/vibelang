package nativeemit

// emitNativeStringHelpers writes the C helpers behind `Number(text)` and
// template strings.
//
// vibe_to_number follows JavaScript's StringToNumber for ASCII input: white
// space is trimmed, the empty string is 0, a decimal literal may carry a
// sign, a fraction and an exponent, `Infinity` may carry a sign, the 0x, 0o
// and 0b forms carry none, and every other text is NaN.
//
// vibe_str_alloc gives a template string its own storage, which lives until
// the process exits because the backend tracks no string lifetimes. Lengths
// are added with an overflow check, and a failed allocation stops the
// program instead of writing through a null pointer.
func (e *nativeEmitter) emitNativeStringHelpers() {
	for _, line := range []string{
		"static inline bool vibe_is_space(char c) { return c == ' ' || (c >= '\\t' && c <= '\\r'); }",
		"",
		"static inline double vibe_radix_number(const char *s, const char *end, int radix) {",
		"  double v = 0;",
		"  if (s == end) return NAN;",
		"  for (; s < end; s++) {",
		"    int d = *s >= '0' && *s <= '9' ? *s - '0' : (*s | 32) >= 'a' && (*s | 32) <= 'f' ? (*s | 32) - 'a' + 10 : 99;",
		"    if (d >= radix) return NAN;",
		"    v = v * radix + d;",
		"  }",
		"  return v;",
		"}",
		"",
		"static inline double vibe_to_number(const char *s) {",
		"  if (!s) return NAN;",
		"  while (vibe_is_space(*s)) s++;",
		"  const char *end = s + strlen(s);",
		"  while (end > s && vibe_is_space(end[-1])) end--;",
		"  if (end == s) return 0.0;",
		"  if (end - s > 1 && s[0] == '0' && ((s[1] | 32) == 'x' || (s[1] | 32) == 'o' || (s[1] | 32) == 'b')) {",
		"    return vibe_radix_number(s + 2, end, (s[1] | 32) == 'x' ? 16 : (s[1] | 32) == 'o' ? 8 : 2);",
		"  }",
		"  const char *p = s;",
		"  if (*p == '+' || *p == '-') p++;",
		"  if (end - p == 8 && memcmp(p, \"Infinity\", 8) == 0) return *s == '-' ? -INFINITY : INFINITY;",
		"  int digits = 0;",
		"  for (; p < end && *p >= '0' && *p <= '9'; p++) digits++;",
		"  if (p < end && *p == '.') { for (p++; p < end && *p >= '0' && *p <= '9'; p++) digits++; }",
		"  if (digits == 0) return NAN;",
		"  if (p < end && (*p | 32) == 'e') {",
		"    p++;",
		"    if (p < end && (*p == '+' || *p == '-')) p++;",
		"    if (p == end || *p < '0' || *p > '9') return NAN;",
		"    while (p < end && *p >= '0' && *p <= '9') p++;",
		"  }",
		"  if (p != end) return NAN;",
		"  return strtod(s, NULL);",
		"}",
		"",
		"static inline size_t vibe_len_add(size_t a, size_t b) {",
		"  if (b >= SIZE_MAX - a) { fputs(\"vibelang: string length overflow\\n\", stderr); abort(); }",
		"  return a + b;",
		"}",
		"",
		"static inline size_t vibe_i64_len(int64_t v) {",
		"  size_t n = v < 0 ? 2 : 1;",
		"  for (uint64_t u = v < 0 ? 0 - (uint64_t)v : (uint64_t)v; u >= 10; u /= 10) n++;",
		"  return n;",
		"}",
		"",
		"static inline char *vibe_str_alloc(size_t len) {",
		"  char *p = (char *)malloc(vibe_len_add(len, 1));",
		"  if (!p) { fputs(\"vibelang: out of memory\\n\", stderr); abort(); }",
		"  return p;",
		"}",
		"",
	} {
		e.line(line)
	}
}
