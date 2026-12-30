#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-all}"

echo "=== [1/4] TypeScript Typecheck ==="
npm run typecheck

echo "=== [2/4] Vitest Unit Tests ==="
npm test

if [[ "$MODE" == "--unit-only" ]]; then
  echo "=== Unit-only verification passed ==="
  exit 0
fi

echo "=== [3/4] Production Build ==="
npm run build

echo "=== [4/4] Headless Playwright WebGL Smoke Test ==="
npx playwright test

echo "=== Full verification passed cleanly ==="
