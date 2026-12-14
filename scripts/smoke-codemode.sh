#!/usr/bin/env bash
# Live check of Freehand mode with codemode: a script runs a Freehand child through bash, and the child's raw
# usage marker must not reach the script or the model; only the "[child run]" summary may. Then the same task
# with PI_FREEHAND_TOOLS=bash, which must not use codemode. Uses a real model, so it costs a little. Not run in CI.
#
#   scripts/smoke-codemode.sh [provider/model]
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
ext="$here/src/index.ts"
model_args=()
[[ -n "${1:-}" ]] && model_args=(--model "$1")

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"

# -ne keeps your installed extensions out (an installed pi-freehand would load twice); codemode is a built-in
# extension, so load it back by its builtin: path. --tools turns it on without MCP servers.
base=(pi -ne -e builtin:codemode -e "$ext" --no-mcp --tools bash,codemode ${model_args[@]+"${model_args[@]}"})
child="pi -ne -e $ext --no-mcp ${1:+--model $1} -p 'Reply with the single word: pong'"
prompt="If a codemode tool is available, write ONE codemode script that runs this exact command with tools.bash and returns { output: result.output } (an object, so the output comes back JSON-escaped); otherwise run it with bash and start your reply with NO-CODEMODE. Command: $child
Then reply with the returned output, verbatim."

run() { # name, env..., then the pi command runs with the prompt
	local name="$1"
	shift
	if ! env "$@" PI_FREEHAND=1 PI_FREEHAND_MAX_DEPTH=1 "${base[@]}" --mode json -p "$prompt" </dev/null >"$work/$name.jsonl" 2>"$work/$name.err"; then
		echo "FAIL: $name: pi exited non-zero"; tail -5 "$work/$name.err"; exit 1
	fi
}
fail() { echo "FAIL: $*"; exit 1; }
tools() { jq -r 'select(.type=="tool_execution_start") | "\(.toolName)\(if .parentToolCallId then " (nested)" else "" end)"' "$1" | sort | uniq -c | tr '\n' ';'; }
final() { jq -r 'select(.type=="agent_end") | .messages[-1].content | map(.text // "") | join("\n")' "$1"; }
results() { jq -r 'select(.type=="tool_execution_end") | .result.content | map(.text // "") | join("\n")' "$1"; }

run codemode
echo "codemode run tools: $(tools "$work/codemode.jsonl")"
jq -e 'select(.type=="tool_execution_start" and .toolName=="bash" and .parentToolCallId)' "$work/codemode.jsonl" >/dev/null ||
	fail "the model did not call bash from a codemode script"
# JSON mode adds no marker of its own, so any marker in the final answer leaked from the child; a parent of this
# run would count that child twice.
final "$work/codemode.jsonl" | grep -q '\[freehand:usage\]' && fail "a child marker leaked into the final answer"
results "$work/codemode.jsonl" | grep -q '\[freehand:usage\]' && fail "a raw child marker reached a tool result the model saw"
results "$work/codemode.jsonl" | grep -q '\[child run\] .* tokens' || fail "no [child run] summary in the codemode result"
echo "OK: codemode script saw the [child run] summary, not the raw marker"
echo "    meter: $(results "$work/codemode.jsonl" | grep -o '\[meter\].*' | tail -1)"

run bashonly PI_FREEHAND_TOOLS=bash
echo "bash-only run tools: $(tools "$work/bashonly.jsonl")"
jq -e 'select(.type=="tool_execution_start" and .toolName=="codemode")' "$work/bashonly.jsonl" >/dev/null &&
	fail "PI_FREEHAND_TOOLS=bash still offered codemode"
results "$work/bashonly.jsonl" | grep -q '\[child run\] .* tokens' || fail "no [child run] summary in the bash result"
echo "OK: bash-only run used bash alone and saw the [child run] summary"
echo "    meter: $(results "$work/bashonly.jsonl" | grep -o '\[meter\].*' | tail -1)"
