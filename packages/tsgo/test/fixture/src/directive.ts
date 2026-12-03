// @vibe
const shout = (s: string): string => s.toUpperCase()

export const viaDirective = "hi" |> shout(%)
