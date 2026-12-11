#!/bin/sh
# The modular compiler runs on Node and upstream TypeScript.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
exec sh "$root/scripts/setup.sh"
