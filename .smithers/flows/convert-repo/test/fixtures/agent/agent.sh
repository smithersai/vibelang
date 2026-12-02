#!/bin/sh
# A scripted agent for the conversion flow's tests. Like a coding agent's non-interactive mode it reads its prompt
# on stdin; it keeps that prompt and a call log in the run directory and answers from the files beside it.
# CONVERT_SCENARIO picks the answers:
#   good        draft 1 is accepted; the slice is ported
#   repair      draft 1 is rejected (LK0302, LK0308), draft 2 is accepted
#   bad         every draft is rejected
#   edit-tests  the port also changes a test file of the original repository
#   replace     the port's language.ts checks but does not keep the accepted ontology
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
scenario=${CONVERT_SCENARIO:-good}
cat > "$CONVERT_RUN/agent-stdin.$CONVERT_STEP.$CONVERT_ATTEMPT.md"
echo "$CONVERT_STEP $CONVERT_ATTEMPT" >> "$CONVERT_RUN/agent-calls.log"
case "$CONVERT_STEP" in
  draft-ontology)
    case "$scenario:$CONVERT_ATTEMPT" in
      bad:*|repair:1) cp "$here/drafts/bad.language.ts" "$CONVERT_OUTPUT" ;;
      *) cp "$here/drafts/good.language.ts" "$CONVERT_OUTPUT" ;;
    esac
    ;;
  port-slice)
    cp "$here/port/language.ts" "$here/port/README.md" "$CONVERT_LANGUAGE/"
    mkdir -p "$CONVERT_LANGUAGE/src" "$CONVERT_LANGUAGE/examples"
    cp "$here/port/src/index.vibe" "$CONVERT_LANGUAGE/src/index.vibe"
    cp "$here/port/examples/support.chat" "$CONVERT_LANGUAGE/examples/support.chat"
    if [ "$scenario" = "replace" ]; then
      cp "$here/port/replaced.language.ts" "$CONVERT_LANGUAGE/language.ts"
    fi
    if [ "$scenario" = "edit-tests" ]; then
      echo "// loosened by the port" >> "$CONVERT_REPO/test/threads.test.mjs"
    fi
    "$CONVERT_LANGUAGE/node_modules/.bin/vibe-lang" test --update > /dev/null
    ;;
  *)
    echo "agent.sh: no scripted answer for step $CONVERT_STEP" >&2
    exit 1
    ;;
esac
