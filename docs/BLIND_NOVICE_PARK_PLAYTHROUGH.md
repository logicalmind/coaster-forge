# Blind novice park playthrough

This was an **agent-simulated novice playthrough, not a human or child playtest**. I used only the rendered game interface and normal mouse/keyboard input. I did not use game sources, tests, saves, guides outside the interface, browser internals, known map coordinates, or debug helpers.

## Setup and first impression

- Ran `CI=true npm run build` successfully and served `dist` locally on port 18763. Opened the normal `/` URL without query parameters in a fresh desktop Chromium context at 1280×800.
- The first frame showed $10,000, the Meadows Sandbox, a visible entrance at the far edge, plenty of grass, a pond and a default Ride Inspector saying to build a closed coaster circuit. The 1× simulation was running. A **How to Play** card offered a four-step tour; I chose to read it rather than skip it.
- I pressed Space to pause while reading. The tour explained right-drag/WASD panning, Q/E rotation and wheel zoom; $15 paths and deck height controls; $300 stalls with their fronts facing a path; station-first coaster building followed by a closed circuit and entrance/exit booths; Inspect and Finances for guest thoughts, fares and income. I selected Path during step 2 and clicked through to Finish.

## Entrance walk and drinks stall

- At the original camera angle, I clicked the grass directly under the park gate with **Path**, and a light tile appeared and $15 came off the balance. I followed the visible checkerboard straight out from the gate. Two gaps showed up in the pavement, so I filled them by clicking their centers. The final continuous entrance walk cost $195 (13 tiles), with no height changes.
- I put a **Drinks** stall one square past the end of that walk with the default north facing, following the tour’s front-to-path rule. The stall appeared and cash went from $9,805 to $9,505. I had not yet observed a sale.

## Second ride: Swing carousel

- The **Swing carousel** tool explained that its 2×2 footprint must be dry and empty and that the marked access squares need paths connected to the gate. Its central build card covered the upper part of the new walk, so I hid the Ride Inspector and right-dragged the camera to expose working space below the card.
- I aimed the ride east with `R`, just left of the end of the entrance walk. The red preview said **“No path at the marked access square. Add a path on the marked square.”** I switched to Path, put $15 paving on each of the two visibly marked squares, and reselected the carousel. The same hover now said **“ready. Click to place it for $900.”** Clicking built it; balance $8,575. It visibly sat against the two-tile branch.

## Operating coaster: Meadow Runner

- **Coaster** initially showed individual track pieces and a station-first prompt. I noticed **Blueprints** and chose the cheapest listed circuit, **Meadow Runner ($1,530)**. Hovering on open grass immediately to the right of the entrance walk showed a green footprint and **“Ready to place”**; I clicked without rotating. The circuit closed in one placement, leaving $7,045.
- The **Open the coaster** card gave me a three-step checklist. I clicked **Add entrance** and chose the first suggested spot (“17, 4 · faces west”), then chose the first exit suggestion (“17, 8 · faces west”). The entrance waited in a staged state until I chose the exit, then the card confirmed both were placed. The suggestions put both booths beside my existing walk; I did not add any more path. I clicked **Open ride**, then **1×** to resume.
- Guests visibly walked from the entrance toward the booths and carousel. Reopening **Ride Inspector** showed **Open**, **Riding 1/6**, **Train Running · 6.0 m/s**, and **$10 per rider**; the moving train rendered on the circuit. At this point the park had $7,090 and 11 guests.

## Guest use and payments

- **Finances & Marketing** showed a $0 park entry fee, $0 outstanding loan, and monthly income **$145** with no expenses yet, as cash rose to $7,190. I had not changed the admission fee or borrowed money. The cash-flow panel did not identify which attraction earned what.
- The carousel was hard to select at the original scale: **Inspect** clicks on its apparent base and canopy did not change the visible UI. Wheel-zooming in and clicking its base opened its inspector, which showed **Cycling · 3.6s left**, **Queue 1/12**, and explained that guests at its entrance pay per rider.
- **Staff & thoughts** showed several separate guests saying **“That drink was refreshing!”** with the source labeled **stall** (e.g., Guests #8, #9, and #23), as well as other guests reporting that they were waiting for the coaster. This confirms use of the drinks stall; I did not see an individual drink transaction or a per-stall revenue figure.
- The carousel later displayed a safety cutout and offered two remedies: hire a mechanic via **Staff & thoughts** or wait for a failsafe recovery. I hired one ($80/month); the inspector initially reported one employed, none reachable yet, dispatch pending. It then showed mechanic #1 on site with about two seconds left; at the final check the carousel was back to **Cycling · 5.1s left**, **Queue 1/12**.

## Friction and final result

- No challenge blocker. Two recoverable interface issues: at 1280×800, with the gate and walk near the center, selecting Swing carousel put a large card over the intended build area; right-drag panning exposed a strip where I could see its footprint and access markers. After placement, clicking the small carousel in Inspect mode at the overview scale did not open its card; zooming in and clicking the base worked. I did not test hand-building a circuit: the visibly available blueprint met the goal.
- The coaster setup card also resurfaced once after I had opened the ride, around the time I hired a mechanic and scrolled inside **Staff & thoughts**. It showed both booths placed but still said to open the ride, even though I had already verified riders. Escape dismissed the card; I did not need to reopen the coaster. I did not isolate the trigger.
- Built **15 path tiles** (13-tile entrance walk plus two carousel access tiles), **Meadow Runner** with both booths and verified riders, a **Swing carousel** verified cycling with a queue, and a path-facing **Drinks** stall with confirmed guest use. At the final visible check the park had **33 guests, $7,825 cash, and rating 834**, at 1× speed.
- The build and browser setup started around 19:01:40 local time; browser play and observation ran approximately **4 minutes 15 seconds wall clock** (19:02–19:06), including time spent paused to read and build and short waits for guests and repairs. The browser was closed and local server shut down. No park save was made.

## Fixes after the playthrough

- With a tall desktop toolbar, build guidance now docks to the side instead of covering the center and the gate approach. The narrow/touch layout stays in place. A browser regression checks the guide's visible bounds against the gate area and confirms a real center click reaches the map.
- **Inspect** now selects a flat ride by clicking its visible model, not just the ground tile beneath it, and reopens a collapsed Ride Inspector. The mixed-park browser test clicks the carousel canopy at overview zoom without panning or zooming first.
- First-time coaster setup no longer reappears when a coaster is broken down or when an already-opened coaster is manually closed. Reopen and repair controls remain in the Ride Inspector. The browser regression closes a running coaster and verifies the setup guide stays hidden while the inspector still offers **Open ride**.

These are controlled regressions, not a second blind run. The Finances dialog still reports aggregate income rather than per-attraction revenue.
