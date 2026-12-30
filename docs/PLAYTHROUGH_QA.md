# Live playthrough QA follow-up

Baseline: the first GitHub Pages deployment, commit `414b798`. Worker 3 tested the deployed build in Chromium with normal player inputs. The final run recorded no console errors, page errors, failed requests, or HTTP errors. Local evidence from that pass: `/tmp/cf-qa/` (logs, screenshots, and a sample save export).

| ID | Priority / status | Reproduction and observed result | Acceptance |
| --- | --- | --- | --- |
| QA-01 | Medium / fixed locally | In a fresh Meadows Sandbox, select Path and click clear grass around the starting plaza. The deck starts at L0, but the plaza ground is at L3. Placement fails with a generic refusal. Raising the deck to L3 works. | A fresh park initializes the deck using its starting entrance elevation, not a hard-coded scenario value. The ordinary first ground path builds at the base price. Explicit deck controls still work, and a below-ground refusal tells the player which ground level to try. |
| QA-02 | Low / fixed locally | Try building a path on an occupied tile, such as a prop beside the plaza. It gives the same message as an elevation mismatch. | Occupied tiles give distinct feedback, even when the selected level is also invalid. Rejected placements spend no cash. Legitimate elevated placement still works. |
| QA-03 | Low / fixed locally | Stamp Meadow Runner. The builder remains open while the inspector is collapsed. Finding booth placement and ride controls requires knowing to leave build mode first. | After circuit completion, the builder surfaces a visible next step that lets mouse, touch, and keyboard players reach Ride Inspector controls without guessing a shortcut. Keep the builder available when needed for further edits. |
| QA-04 | Closed / not reproduced | Open Staff, hire a handyman and mechanic, then read the roster. The playthrough sampled “No staff employed yet” just after the hire announcements; the sample might have preceded the next render. | Verify that both hires appear promptly using UI-state assertions. Fix and add a regression test only if the staff roster really remains stale. |

A fresh-browser retest on the live build confirmed that both staff hires appeared in the visible roster and the empty message disappeared. No roster refresh fix was needed. The retest did find a separate low-priority issue: a newly hired staff member's state label starts blank until the state changes. Repro: open Staff, hire a handyman, and inspect the new row; it should show the initial state (such as Idle) immediately.

The local fix adds browser regressions for the default $15 path, occupied-tile feedback even with the deck too low, and keyboard access to Ride Inspector from a completed blueprint.

## Second playthrough: local production preview

Chromium at 1280×800, fresh browser contexts. The replay confirmed QA-01 through QA-03 through normal gameplay, including the $15 path and no charge for rejected placements. A newly hired handyman showed Idle immediately, so the earlier blank-label observation did not reproduce in this replay. Canyon Rush started and reset the park; objective progress was not verified. No console, page, or HTTP errors were observed. Local evidence: `/tmp/cf-qa-replay/`.

**Coaster opening verified in a follow-up run.** The earlier refusal was explained by a missing link next to the gate, not a placement bug. Starting at the park gate `(16,0)`, all twelve corridor tiles `(16,1)` through `(16,12)` were built at L3 for $15 each. Meadow Runner was placed at `(11,11)` facing north. The entrance at `(15,10)` faced east and the exit at `(17,10)` faced west; both accessed the connected tile `(16,10)`. The pair was accepted, and **Open ride** set the inspector status to Open. The exported save recorded 17 riders completing the ride and $190 in ride revenue. POV toggled on. No console, page, or HTTP errors were recorded. Local evidence: `/tmp/cf-qa-open/`.

## Follow-up verification (not known failures)

- Play Canyon Rush past startup and record objective progress and the final outcome.
- Verify mobile/touch controls at 390×844 and 360×640. The earlier responsive review separately flagged a fixed drawer-height allowance that reduces space on short viewports; test it rather than inferring a result from desktop.
- Complete a JSON import, place a drinks stall, edit a flat-ride fare, and exercise marketing effects and research in a scenario with locked research.

The original pass verified onboarding, terrain edits, ground and elevated paths, two stall types, a cycling Ferris wheel, blueprint placement, initial booth staging, staff hire announcements, loans, browser save/load, and JSON export.
