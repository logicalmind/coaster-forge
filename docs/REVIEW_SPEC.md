# CoasterForge Spec Review Rubric (For External Claude Reviewer)

## Review Criteria
1. **Architectural Isolation:** Zero `three`, `document`, `window`, `src/render/`, or `src/ui/` imports in `src/core/`. `src/render/` never mutates `src/core/` state.
2. **Licensing & Asset Purity:** Zero external URLs, binary asset files, or trademarked RCT names. Only permissive dependencies.
3. **WebGL & Headless Testability:** `WebGLRenderer` uses `preserveDrawingBuffer: true`. Core mechanics have deterministic Vitest unit tests in `tests/`.
4. **Spec Fidelity:** Grid bounds (`32x32`, height `0..12`), physics equations, economy costs, and guest state machines match `docs/SPEC.md`.
5. **Runtime & Resource Safety:** Old Three.js geometries/materials are `.dispose()`d on rebuild; full-screen UI overlays use `pointer-events: none`.

## Required Output Format
Respond ONLY with:
- **VERDICT:** `APPROVE` or `REQUEST_CHANGES`
- **BLOCKING ISSUES (if any):** `[File:Line] — Issue description & exact fix required`
- **VERIFICATION STATUS:** Confirm whether `run-checks.sh` criteria are satisfied.
