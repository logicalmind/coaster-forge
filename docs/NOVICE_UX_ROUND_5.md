# Novice UX loop — Worker 3, round 5

**Result: the complete park-building walkthrough succeeded.** This was an agent-simulated novice, not a human or child playtest. Worker 3 used a single fresh 1280×800 Chromium session on normal `/` with the production build. It used only visible guidance and mouse/keyboard input. The browser and server were shut down afterward.

| Task | What Worker 3 observed |
| --- | --- |
| Connect paths | Zoomed in, filled gaps called out by the path coach, and saw the warning clear. |
| Open a coaster | Placed Meadow Runner for $1,530, used the guided entrance and exit suggestions, and clicked **Open ride**. The train ran and cash rose from $8,170 to $8,230 after opening. |
| Build a second ride | Used **Build a path**, repeated **Place marked path** until both paths were connected, then placed the $900 Swing carousel. |
| Build a stall | Used the same guided flow to place two path tiles and build the $300 Burger stall. Guests were visible on the connected paths; a specific stall sale was not confirmed. |
| Change a fare | The inspector rejected an out-of-range value, then accepted the change from $5 to $12. It displayed “Ticket price set to $12 per rider.” |

No step was blocked. Guests reached 34, and park cash eventually reached $13,207 at 3× speed. Neither figure isolates an individual attraction's revenue.

Non-blocking observations: paths require clicking individual tiles rather than dragging; the tester used triple-click to select an existing fare after its keyboard shortcut didn't select it; it reported that booth Cancel/Escape exited less than expected. During a coaster breakdown, the **Closed** inspector badge and opening instructions were not clear about whether to wait or take action. That is a candidate for a focused recovery walkthrough, not a verified failure to recover: the run ended before the countdown did. The carousel did visibly recover and return to **Cycling**.

The tested build had already passed 296 unit and 20 browser tests and received external Claude approval. Worker 3 made no product changes and did not repeat the suite.
