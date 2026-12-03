#!/usr/bin/env node
// Runs the patched tsgo with this process's arguments and exit status.
import { spawnSync } from 'node:child_process';
import { tsgoPath } from '../index.mjs';

let binary;
try {
  binary = tsgoPath();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const result = spawnSync(binary, process.argv.slice(2), { stdio: 'inherit' });
if (result.error) {
  console.error(`vibelang-tsgo: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
