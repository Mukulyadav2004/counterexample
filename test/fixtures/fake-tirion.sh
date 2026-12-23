#!/bin/sh
set -eu
printf '%s\n' "$@" > "$FAKE_CAPTURE"
printf '%s\n' "$TIRION_HOME" >> "$FAKE_CAPTURE"
printf 'fake agent stderr\n' >&2
case "$FAKE_ACTION" in
  patch) git apply -- "$FAKE_PATCH" ;;
  forbidden) printf 'unexpected\n' > packages/p/src/extra.ts ;;
  outside) printf 'unexpected\n' > unexpected.txt ;;
  test) printf '\n// changed\n' >> packages/p/src/counterexample-F-001.test.ts ;;
  stage-test) git add packages/p/src/counterexample-F-001.test.ts ;;
  commit)
    printf 'unexpected\n' > packages/p/src/extra.ts
    git add packages/p/src/extra.ts
    git -c user.name=Test -c user.email=test@example.test -c commit.gpgsign=false commit -qm 'unexpected file'
    git apply -- "$FAKE_PATCH"
    ;;
  hang) (sleep 2; touch "$FAKE_CAPTURE.late") & wait ;;
  unreachable) printf '{"model_steps":0,"exit_classification":"connection_lost"}\n'; exit 75 ;;
  refused) printf 'error: provider stream failed: cyber_policy: flagged\n' >&2 ;;
  quota) printf 'error: provider request failed: usage limit reached\n' >&2; exit 1 ;;
  empty) ;;
esac
printf '{"model_steps":1}\n'
exit 1
