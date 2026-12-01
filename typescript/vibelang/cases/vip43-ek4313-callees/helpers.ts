export function helper(n: number): number { return n }
export function overloaded(n: number): number
export function overloaded(n: string): number
export function overloaded(n: number | string): number { return 0 }
