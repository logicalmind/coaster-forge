# Novice UX loop — Worker 3, round 2

**Result: partial park.** Worker 3 ran an agent-simulated first-time walkthrough, not a human or child playtest. It used the production build, fresh Chromium storage, normal `/`, and a 1280×800 viewport. The subagent timed out after recording its findings and shutting down the browser harness and server.

## What the interface helped the player do

- Read the in-game tour and build a gate-connected walk using single clicks; ten tiles cost $150. A drag did not build anything, consistent with the tour's click instruction.
- Place Meadow Runner for $1,530, choose two suggested booth spots, and use **Open ride** directly from the final checklist step. The inspector then showed **Open**, a full queue, six riders, and a running train. Cash rose from $8,320 to $8,420 while the ride was operating.
- Use the Ride Inspector to close and reopen the coaster. The change was reflected in the badge and queue/boarding counts. The breakdown banner explained automatic recovery and offered hiring a mechanic.
- Change the park entry fee from $0 to $2. This is not the same as changing a ride fare.

## Findings to act on

| Priority | Observed | Next action |
| --- | --- | --- |
| High | The tester could not distinguish the flat ride's two access squares from its footprint at overview zoom. It tried several orientations and separate path spurs without placing the carousel. The screenshot shows small markers; the evidence is that they were not recognizable, not that the validator disagreed with the actual path network. | Give access squares a clear tile outline and distinct elevated marks. Explain that a rejected placement can connect the selected site using **Build a path**. |
| High | The tester could not place a Burger stall after trying several facings beside what appeared to be a path column. The same missing-path message could appear twice. | Make the front/access tile unmistakable. Offer the same guided path handoff as flat rides for an otherwise usable stall spot. Keep one rejection message visible, not two copies. |
| Low | The Finances dialog's close action was not visible in the initial viewport after the chart grew. The screenshot shows the dialog body clipped before its footer. The tester's Escape/click-outside observations were inconclusive. | Expose a close control near the heading and verify it without scrolling. Do not claim a broken Escape handler without reproducing it. |
| Observation | No editable fare was found for the coaster. The tester never placed a flat ride in this session, so the flat-ride **Apply price** fix was not retested by this run. | Do not record this as a recurrence of the mouse-submit bug. The controlled test still verifies both mouse and Enter for flat rides. A coaster fare editor is a separate feature. |

No successful flat ride, stall placement, or flat-ride fare change was observed in this pass. These results coexist with the earlier successful blind walkthroughs and the controlled full-park test; the next fixes target how clearly the interface communicates what to do, not new placement rules.
