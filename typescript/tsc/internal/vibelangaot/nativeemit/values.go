package nativeemit

import "strings"

// valueHelpers converts and formats values the way JavaScript does, for the
// subset the native preview represents: int64 numbers, doubles, booleans and
// immutable UTF-8 C strings. Every string a helper allocates lives as long
// as the program, so no later value can overwrite it. A value the preview
// cannot represent stops the program with exit status 70 and a message.
const valueHelpers = `static void vibe_refuse(const char *what, const char *detail) {
  fprintf(stderr, "vibelang aot native: %s%s is not a value the native preview represents; compile this program with --target=bun\n", what, detail);
  exit(70);
}

static void vibe_out_of_memory(void) {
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

` + doubleHelpers + numberHelpers + stringHelpers

// emitValueHelpers writes valueHelpers into the generated C.
func (e *nativeEmitter) emitValueHelpers() {
	for _, line := range strings.Split(strings.TrimSuffix(valueHelpers, "\n"), "\n") {
		e.line(line)
	}
	e.line("")
}
