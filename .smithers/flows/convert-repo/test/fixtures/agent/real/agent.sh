#!/bin/sh
# A scripted agent for converting the two real repositories the kit was built from, fucorytweetlang and eth-lang.
# DraftOntology answers with an ontology-only draft written for that repository (tweet.language.ts, eth.language.ts);
# PortSlice copies in the kit's own fixture language for it (packages/lang-cli/test/fixtures/<tweet|eth>), which keeps
# that ontology. It ports no code of the repository: it stands in for an agent so the flow's other steps (clone,
# install, baseline, gates, scaffold, verify, report) run on real repositories. CONVERT_SCENARIO is tweet or eth.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
kit=$(CDPATH= cd -- "$here/../../../../../../../packages/lang-cli/test/fixtures/$CONVERT_SCENARIO" && pwd)
cat > "$CONVERT_RUN/agent-stdin.$CONVERT_STEP.$CONVERT_ATTEMPT.md"
echo "$CONVERT_STEP $CONVERT_ATTEMPT" >> "$CONVERT_RUN/agent-calls.log"
case "$CONVERT_STEP" in
  draft-ontology) cp "$here/$CONVERT_SCENARIO.language.ts" "$CONVERT_OUTPUT" ;;
  port-slice)
    cp "$kit/language.ts" "$kit/tsconfig.json" "$CONVERT_LANGUAGE/"
    if [ -f "$kit/language.hooks.mjs" ]; then cp "$kit/language.hooks.mjs" "$CONVERT_LANGUAGE/"; fi
    rm -rf "$CONVERT_LANGUAGE/src" "$CONVERT_LANGUAGE/examples"
    mkdir -p "$CONVERT_LANGUAGE/src" "$CONVERT_LANGUAGE/examples"
    cp "$kit"/src/*.vibe "$kit"/src/*.ts "$CONVERT_LANGUAGE/src/"
    rm -f "$CONVERT_LANGUAGE"/src/*.d.ts "$CONVERT_LANGUAGE"/src/*.d.vibe.ts
    cp "$kit"/examples/* "$CONVERT_LANGUAGE/examples/"
    printf '# %s\n\nThe language for %s, ported from the kit fixture of the same name.\n\n```sh\nvibe-lang check\nvibe-lang test\n```\n' "$(basename "$kit")" "$CONVERT_SCENARIO" > "$CONVERT_LANGUAGE/README.md"
    "$CONVERT_LANGUAGE/node_modules/.bin/vibe-lang" test --update > /dev/null
    ;;
  *) echo "real/agent.sh: no scripted answer for step $CONVERT_STEP" >&2; exit 1 ;;
esac
