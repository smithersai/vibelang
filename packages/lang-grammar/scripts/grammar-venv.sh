#!/bin/sh
# Creates the Python venv of the grammar differential (design feature 11): packages/lang-grammar/.cache/venv with
# lark==1.3.1 and llguidance==1.3.0. Needs python3 (3.9 or newer) and the network once; idempotent afterwards.
#
# Usage: sh packages/lang-grammar/scripts/grammar-venv.sh
# Then:  packages/lang-grammar/.cache/venv/bin/python packages/lang-grammar/scripts/grammar-differential.py --write
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
venv="$here/.cache/venv"
python=${PYTHON:-python3}
command -v "$python" >/dev/null 2>&1 || { echo "grammar-venv: $python is not installed" >&2; exit 3; }
if [ ! -x "$venv/bin/python" ]; then
  mkdir -p "$here/.cache"
  "$python" -m venv "$venv"
fi
want="lark==1.3.1 llguidance==1.3.0"
if ! "$venv/bin/python" -c 'import importlib.metadata as m, sys; sys.exit(0 if (m.version("lark"), m.version("llguidance")) == ("1.3.1", "1.3.0") else 1)' 2>/dev/null; then
  "$venv/bin/python" -m pip install --quiet --disable-pip-version-check $want
fi
"$venv/bin/python" -c 'import importlib.metadata as m; print("grammar-venv: lark", m.version("lark"), "llguidance", m.version("llguidance"))'
