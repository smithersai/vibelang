package nativeemit

import "strings"

// valueHelpers converts and formats values the way JavaScript does, for the
// subset the native preview represents: int64 numbers, doubles, booleans and
// immutable C strings. Every string a helper returns is heap-allocated and
// lives as long as the program, so no later value can overwrite it.
const valueHelpers = `static void vibe_out_of_memory(void) {
  fputs("vibelang aot native: out of memory\n", stderr);
  exit(70);
}

static char *vibe_concat(int n, const char *const *parts) {
  size_t len = 0;
  for (int i = 0; i < n; i++) {
    size_t part = strlen(parts[i]);
    if (part > SIZE_MAX - 1 - len) vibe_out_of_memory();
    len += part;
  }
  char *out = malloc(len + 1);
  if (!out) vibe_out_of_memory();
  char *p = out;
  for (int i = 0; i < n; i++) {
    size_t part = strlen(parts[i]);
    memcpy(p, parts[i], part);
    p += part;
  }
  *p = '\0';
  return out;
}

static const char *vibe_i64_str(char buf[24], int64_t v) {
  snprintf(buf, 24, "%lld", (long long)v);
  return buf;
}

static const char *vibe_double_str(char buf[32], double v) {
  if (v != v) return "NaN";
  if (v == 1.0 / 0.0) return "Infinity";
  if (v == -1.0 / 0.0) return "-Infinity";
  if (v == 0.0) return "0";
  for (int prec = 1; prec <= 17; prec++) {
    snprintf(buf, 32, "%.*g", prec, v);
    if (strtod(buf, NULL) == v) return buf;
  }
  return buf;
}

static int vibe_js_space(unsigned char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f';
}

static int64_t vibe_number(const char *s) {
  const char *b = s, *e = s + strlen(s);
  while (b < e && vibe_js_space((unsigned char)*b)) b++;
  while (e > b && vibe_js_space((unsigned char)e[-1])) e--;
  if (b == e) return 0;
  char tmp[64];
  size_t n = (size_t)(e - b);
  int ok = n < sizeof tmp;
  double v = 0;
  if (ok) {
    memcpy(tmp, b, n);
    tmp[n] = '\0';
    char *end = NULL;
    int base = (n > 2 && tmp[0] == '0') ? (tmp[1] == 'x' || tmp[1] == 'X' ? 16 : tmp[1] == 'o' || tmp[1] == 'O' ? 8 : tmp[1] == 'b' || tmp[1] == 'B' ? 2 : 0) : 0;
    if (base) {
      ok = tmp[2] != '-' && tmp[2] != '+' && !vibe_js_space((unsigned char)tmp[2]);
      v = (double)strtoull(tmp + 2, &end, base);
    } else {
      for (size_t i = 0; i < n && ok; i++) ok = strchr("0123456789+-.eE", tmp[i]) != NULL;
      if (ok) v = strtod(tmp, &end);
    }
    ok = ok && end && *end == '\0' && end != tmp;
  }
  if (!ok || v != v || v != (double)(int64_t)v || v >= 9223372036854775808.0 || (v == 0 && strchr(tmp, '-'))) {
    fprintf(stderr, "vibelang aot native: Number(\"%s\") is not an integer the native preview represents; compile this program with --target=bun\n", s);
    exit(70);
  }
  return (int64_t)v;
}

static inline bool vibe_starts_with(const char *s, const char *p) {
  while (*p) { if (*s++ != *p++) return false; }
  return true;
}
`

// emitValueHelpers writes valueHelpers into the generated C.
func (e *nativeEmitter) emitValueHelpers() {
	for _, line := range strings.Split(strings.TrimSuffix(valueHelpers, "\n"), "\n") {
		e.line(line)
	}
	e.line("")
}
