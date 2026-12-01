// @vibe
// expect-result: "still VibeLang"
// VIP-42: no option turns the directive off. With every prelude option of "vibe" off, the file is still VibeLang.
error Empty

effect function greet(name: string) {
  if (name === "") throw new Empty()
  return name
}

export effect function main() {
  const who = greet("") catch () => "still VibeLang"
  return who
}
