#!/usr/bin/env bash
# Live end-to-end check: a FreeHand parent runs a FreeHand child through bash, and the child's usage
# must come back as a "[child run]" line. Uses a real model, so it costs a little. Not run in CI.
#
#   scripts/smoke.sh [provider/model]
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
ext="$here/src/index.ts"
model_args=()
[[ -n "${1:-}" ]] && model_args=(--model "$1")

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"

# -ne keeps other extensions out; -e loads this checkout. The child is started the same way.
child="pi -ne -e $ext ${1:+--model $1} -p 'Reply with the single word: pong'"
prompt="Run this exact command with bash: $child
Then reply with exactly one line: the line of its output that starts with [child run]. If there is none, reply NONE."

if ! out="$(PI_FREEHAND=1 PI_FREEHAND_MAX_DEPTH=1 pi -ne -e "$ext" ${model_args[@]+"${model_args[@]}"} -p "$prompt" 2>"$work/stderr")"; then
	echo "FAIL: parent pi exited non-zero"; cat "$work/stderr"; exit 1
fi
echo "--- parent stdout ---"; echo "$out"
echo "--- parent stderr (tail) ---"; tail -5 "$work/stderr" || true

grep -q '^\[freehand:usage\] .*"complete":true' <<<"$out" || { echo "FAIL: parent did not end with a complete marker"; exit 1; }
# The parent only sees "[child run]" if its extension found the child's marker and rewrote it.
grep -q '\[child run\] .* tokens' <<<"$out" || { echo "FAIL: the parent did not see a [child run] summary"; exit 1; }
child_tok="$(grep -o '\[child run\] [0-9.]*k\? tokens' <<<"$out" | head -1 | awk '{print $3}')"
parent="$(grep '^\[freehand:usage\]' <<<"$out" | tail -1 | sed 's/^\[freehand:usage\] //')"
node -e '
const p = JSON.parse(process.argv[1]);
if (p.depth !== 0) throw new Error("parent depth should be 0, got " + p.depth);
const c = process.argv[2].endsWith("k") ? parseFloat(process.argv[2]) * 1000 : parseFloat(process.argv[2]);
if (!(c > 0)) throw new Error("child reported no tokens");
if (!(p.tokens > c)) throw new Error(`parent total ${p.tokens} does not include the child ${c}`);
console.log(`OK: child ~${c} tokens rolled into parent total ${p.tokens} (${p.turns} parent turns), cost $${p.cost.toFixed(4)} (${p.costMode})`);
' "$parent" "$child_tok"
