#!/usr/bin/env bash
set -euo pipefail

MILESTONE="${1:-Milestone}"
DIFF_FILE="$(mktemp)"
PROMPT_FILE="$(mktemp)"
trap 'rm -f "$DIFF_FILE" "$PROMPT_FILE"' EXIT

git add -N .
git diff > "$DIFF_FILE"

if [[ ! -s "$DIFF_FILE" ]]; then
  echo "No git diff found to review."
  exit 1
fi

echo "=== Sending $MILESTONE diff to external Claude CLI for Spec Review ==="

{
  printf 'You are the independent Spec Reviewer auditing **%s** of CoasterForge.
' "$MILESTONE"
  printf 'Follow the exact evaluation rubric and output format defined below.

'
  printf '=== AGENTS.md ===
'
  cat AGENTS.md
  printf '
=== docs/SPEC.md ===
'
  cat docs/SPEC.md
  printf '
=== docs/REVIEW_SPEC.md ===
'
  cat docs/REVIEW_SPEC.md
  printf '
=== GIT DIFF ===
'
  cat "$DIFF_FILE"
} > "$PROMPT_FILE"

claude -p "$(cat "$PROMPT_FILE")"
