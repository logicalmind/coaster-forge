# Novice UX loop — Worker 3, round 3

**Result: built all three attractions.** This was an agent-simulated novice, not a human or child playtest. Worker 3 started on the production build at normal `/` in a fresh 1280×800 browser. It timed out after building the park and finding the fare editor. The orchestrator recovered the already-open session, completed only the pending fare check through visible controls, and shut down the browser and server.

## Observed

- Built a gate-connected path and branch. Early clicks left isolated pads and two gaps; the tester bridged them later. Left-drag did not lay paths.
- Tried manual track pieces first and did not finish a circuit that way. Switched to the **Meadow Runner** blueprint, used the suggested booth spots, and opened the coaster from the checklist. Cash rose by $60 after opening, and the running train was visible.
- Built the **Swing carousel** after several attempts. Rotating it to face the main path and then using **Build a path → Place marked path → Back to Swing carousel** resolved the access problem. The interface reported both paths connected, then confirmed the $900 build. Guests queued, and the inspector showed the carousel cycling.
- Placed a **Burger** stall for $300 beside the main connected path. Placement was observed; a stall sale or guest thought confirming service was not.
- Worker 3 opened the carousel inspector and found the fare field at $5. In the same browser, the orchestrator entered $8 and clicked **Apply price**. The inspector confirmed: “Ticket price set to $8 per rider.”

## Next opportunities

1. **Show beginners the faster coaster route.** The tester started with manual pieces, reported difficulty finding the highlighted next tile, and recovered only after finding the Blueprints tab. Consider showing ready-made coasters first on the first build; keep manual track available and preserve active builds.
2. **Make path gaps easier to prevent or repair.** The path handoff recovered the carousel placement, but the tester tried several sites and orientations before doing that. Prioritize clear guidance on connecting to the gate; do not change the placement validator to accept disconnected paths. Left-drag was an expectation seen in two runs, not an advertised feature.
3. Locator clicks timed out on two controls while ordinary coordinate clicks worked. There is no confirmed human-facing click failure.
