// @vibe
// VIP-42: with the directive a .cts file is a .vibe file, and it emits main.cjs as a .cts file does.
error Empty

effect function greet(name: string) {
  if (name === "") throw new Empty()
  return `hello ${name}`
}

export effect function main() {
  const who = greet("") catch () => "cts"
  return who
}
