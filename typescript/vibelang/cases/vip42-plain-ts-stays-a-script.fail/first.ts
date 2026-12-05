// expect: TS2451
// VIP-42: without the directive a .ts file keeps TypeScript's verdict. These two files hold the lines of vip42-every-file-is-a-module, and as stock scripts (moduleDetection auto, CommonJS package) their names collide.
const shared = 1
