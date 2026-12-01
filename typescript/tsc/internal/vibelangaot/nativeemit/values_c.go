package nativeemit

// doubleHelpers format doubles with JavaScript's Number::toString: the
// shortest digits that round-trip, fixed notation for exponents from -7 to
// 20, exponential notation with an explicit sign otherwise.
const doubleHelpers = `static const char *vibe_double_str(char buf[40], double v) {
  if (v != v) return "NaN";
  if (v - v != 0) return v > 0 ? "Infinity" : "-Infinity";
  if (v == 0) return "0";
  char *o = buf;
  if (v < 0) { *o++ = '-'; v = -v; }
  char sci[40];
  for (int prec = 1; prec <= 17; prec++) {
    snprintf(sci, sizeof sci, "%.*e", prec - 1, v);
    if (strtod(sci, NULL) == v) break;
  }
  char digits[24];
  int k = 0;
  const char *p = sci;
  for (; *p && *p != 'e'; p++) if (*p != '.') digits[k++] = *p;
  int n = atoi(p + 1) + 1;
  while (k > 1 && digits[k - 1] == '0') k--;
  if (k <= n && n <= 21) {
    memcpy(o, digits, k); o += k;
    for (int i = k; i < n; i++) *o++ = '0';
  } else if (0 < n && n <= 21) {
    memcpy(o, digits, n); o += n; *o++ = '.';
    memcpy(o, digits + n, k - n); o += k - n;
  } else if (-6 < n && n <= 0) {
    *o++ = '0'; *o++ = '.';
    for (int i = 0; i < -n; i++) *o++ = '0';
    memcpy(o, digits, k); o += k;
  } else {
    *o++ = digits[0];
    if (k > 1) { *o++ = '.'; memcpy(o, digits + 1, k - 1); o += k - 1; }
    o += sprintf(o, "e%c%d", n - 1 >= 0 ? '+' : '-', n - 1 >= 0 ? n - 1 : 1 - n);
  }
  *o = '\0';
  return buf;
}

static int32_t vibe_to_int32(double v) {
  if (v != v || v - v != 0) return 0;
  double q = v / 4294967296.0;
  if (q >= 9007199254740992.0 || q <= -9007199254740992.0) return 0;
  double r = v - 4294967296.0 * (double)(int64_t)q;
  return (int32_t)(uint32_t)(int64_t)r;
}

static int64_t vibe_exact_i64(double v) {
  if (!(v >= -9007199254740992.0 && v <= 9007199254740992.0) || v != (double)(int64_t)v) {
    char d[40];
    vibe_refuse("the number ", vibe_double_str(d, v));
  }
  return (int64_t)v;
}

static const char *vibe_double_log_str(char buf[40], double v) {
  return (v == 0 && 1.0 / v < 0) ? "-0" : vibe_double_str(buf, v);
}

static inline bool vibe_truthy_double(double v) { return v == v && v != 0; }

static int32_t vibe_exact_i32(int64_t v) {
  if (v < INT32_MIN || v > INT32_MAX) {
    char d[24];
    vibe_refuse("the parallel kernel value ", vibe_i64_str(d, v));
  }
  return (int32_t)v;
}

static int64_t vibe_index(int64_t i, int64_t n) {
  if (i < 0 || i >= n) {
    char d[24];
    vibe_refuse("the element at index ", vibe_i64_str(d, i));
  }
  return i;
}

static void vibe_arith_refuse(int64_t a, const char *op, int64_t b) {
  char d[80];
  snprintf(d, sizeof d, "%lld %s %lld", (long long)a, op, (long long)b);
  vibe_refuse("the result of ", d);
}

static inline int64_t vibe_safe_i64(int64_t r, bool overflow, int64_t a, const char *op, int64_t b) {
  if (__builtin_expect(overflow || r > 9007199254740992LL || r < -9007199254740992LL, 0)) vibe_arith_refuse(a, op, b);
  return r;
}

static inline int64_t vibe_add(int64_t a, int64_t b) { int64_t r; bool o = __builtin_add_overflow(a, b, &r); return vibe_safe_i64(r, o, a, "+", b); }
static inline int64_t vibe_sub(int64_t a, int64_t b) { int64_t r; bool o = __builtin_sub_overflow(a, b, &r); return vibe_safe_i64(r, o, a, "-", b); }
static inline int64_t vibe_neg(int64_t a) {
  if (a == 0) vibe_refuse("the negative zero of ", "-0");
  return -a;
}
static inline int64_t vibe_mul(int64_t a, int64_t b) {
  int64_t r;
  bool o = __builtin_mul_overflow(a, b, &r);
  if (r == 0 && (a < 0 || b < 0)) vibe_arith_refuse(a, "*", b);
  return vibe_safe_i64(r, o, a, "*", b);
}

static int64_t vibe_div(int64_t a, int64_t b) {
  if (b == 0 || (b == -1 && a == INT64_MIN) || a % b != 0 || (a == 0 && b < 0)) {
    char d[64];
    snprintf(d, sizeof d, "%lld / %lld", (long long)a, (long long)b);
    vibe_refuse("the quotient ", d);
  }
  return a / b;
}

static int32_t vibe_div_int32(int64_t a, int64_t b) {
  if (b == 0 || (b == -1 && a == INT64_MIN)) return b == 0 ? 0 : (int32_t)(uint32_t)(uint64_t)a;
  return (int32_t)(uint32_t)(uint64_t)(a / b);
}

static int64_t vibe_mod(int64_t a, int64_t b) {
  if (b == 0 || (a < 0 && (b == -1 || a % b == 0))) {
    char d[64];
    snprintf(d, sizeof d, "%lld %% %lld", (long long)a, (long long)b);
    vibe_refuse("the remainder ", d);
  }
  return a % b;
}

`

// numberHelpers implement Number(string) for the strings whose value is an
// integer of at most 2^53 in magnitude, and refuse every other string.
const numberHelpers = `static int vibe_js_space(unsigned char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f';
}

static int vibe_digit(unsigned char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'z') return c - 'a' + 10;
  if (c >= 'A' && c <= 'Z') return c - 'A' + 10;
  return 99;
}

static int vibe_decimal_syntax(const char *b, const char *e) {
  if (b < e && (*b == '+' || *b == '-')) b++;
  int mant = 0;
  while (b < e && *b >= '0' && *b <= '9') { b++; mant++; }
  if (b < e && *b == '.') { b++; while (b < e && *b >= '0' && *b <= '9') { b++; mant++; } }
  if (!mant) return 0;
  if (b < e && (*b == 'e' || *b == 'E')) {
    b++;
    if (b < e && (*b == '+' || *b == '-')) b++;
    int exp = 0;
    while (b < e && *b >= '0' && *b <= '9') { b++; exp++; }
    if (!exp) return 0;
  }
  return b == e;
}

static int64_t vibe_number(const char *s) {
  const char *b = s, *e = s + strlen(s);
  while (b < e && vibe_js_space((unsigned char)*b)) b++;
  while (e > b && vibe_js_space((unsigned char)e[-1])) e--;
  if (b == e) return 0;
  size_t n = (size_t)(e - b);
  if (n > 2 && b[0] == '0' && strchr("xXoObB", b[1])) {
    int base = (b[1] == 'x' || b[1] == 'X') ? 16 : (b[1] == 'o' || b[1] == 'O') ? 8 : 2;
    uint64_t v = 0;
    for (const char *p = b + 2; p < e; p++) {
      int d = vibe_digit((unsigned char)*p);
      if (d >= base || v > (9007199254740992ULL - (uint64_t)d) / (uint64_t)base) vibe_refuse("Number of ", s);
      v = v * (uint64_t)base + (uint64_t)d;
    }
    return (int64_t)v;
  }
  char tmp[64];
  if (n >= sizeof tmp || !vibe_decimal_syntax(b, e)) vibe_refuse("Number of ", s);
  memcpy(tmp, b, n);
  tmp[n] = '\0';
  double v = strtod(tmp, NULL);
  if (!(v >= -9007199254740992.0 && v <= 9007199254740992.0) || v != (double)(int64_t)v || (v == 0 && tmp[0] == '-')) vibe_refuse("Number of ", s);
  return (int64_t)v;
}

`

// stringHelpers measure and slice UTF-8 strings in UTF-16 code units, as
// JavaScript indexes strings. A code point beyond U+FFFF counts as two
// units; a slice that would split it is refused.
const stringHelpers = `static inline bool vibe_starts_with(const char *s, const char *p) {
  while (*p) { if (*s++ != *p++) return false; }
  return true;
}

static int64_t vibe_utf16_len(const char *s) {
  int64_t n = 0;
  for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
    if ((*p & 0xC0) != 0x80) n += *p >= 0xF0 ? 2 : 1;
  }
  return n;
}

static size_t vibe_utf16_offset(const char *s, int64_t idx) {
  const unsigned char *p = (const unsigned char *)s;
  int64_t u = 0;
  while (*p && u < idx) {
    u += *p >= 0xF0 ? 2 : 1;
    if (u > idx) vibe_refuse("a slice inside the surrogate pair of ", s);
    p++;
    while ((*p & 0xC0) == 0x80) p++;
  }
  return (size_t)((const char *)p - s);
}

static int64_t vibe_rel_index(int64_t i, int64_t len) {
  if (i < 0) return i + len < 0 ? 0 : i + len;
  return i > len ? len : i;
}

static const char *vibe_slice(const char *s, int64_t start, bool has_end, int64_t end) {
  int64_t len = vibe_utf16_len(s);
  int64_t from = vibe_rel_index(start, len), to = has_end ? vibe_rel_index(end, len) : len;
  if (to <= from) return "";
  size_t a = vibe_utf16_offset(s, from);
  if (to == len) return s + a;
  size_t b = vibe_utf16_offset(s, to);
  char *out = malloc(b - a + 1);
  if (!out) vibe_out_of_memory();
  memcpy(out, s + a, b - a);
  out[b - a] = '\0';
  return out;
}
`
