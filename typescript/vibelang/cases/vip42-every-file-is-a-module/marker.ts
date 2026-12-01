// expect-clean
// VIP-42 and VIP-30: with the directive a .ts file is a module without an import or an export, so its top-level names stay its own. Under moduleDetection auto in a CommonJS package two stock .ts files with these lines are scripts and collide: vip42-plain-ts-stays-a-script.fail.
export {}
