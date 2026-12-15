# Development Progress

Status legend: ✅ done and tested · 🟡 partial / prototype · ⬜ not started

## Stage 1: Basic playable game ✅ (2026-12-14)

| Feature | Status | How it was verified |
|---|---|---|
| Monorepo (client / server / shared) | ✅ | `npm run typecheck` on all three packages passes |
| Seeded island (1 km², ~390 m radius), hills, a mountain, beaches, sea | ✅ | Unit tests (determinism, land vs sea); visual check |
| 7 named locations: Sunspire Plaza, Pinecrest Hollow, Rustwater Docks, Thornfield Farm, Summit Lookout, Coral Cove, Ironworks Yard | ✅ | Unit test: every location has buildings above sea level |
| 38 buildings with doors, windows, interior stairs, 1–4 floors | ✅ | Unit test climbs **every** staircase on the default map; browser test walked in a door and up to the 1st floor |
| ~1,100 trees, 170 rocks, crates (all solid) | ✅ | Visual check; collision boxes in grid |
| Walk / run / sprint / crouch / jump / fall / wade | ✅ | 8 physics unit tests; live browser key test: run 5.6 m/s, sprint 8.0 m/s, jump 1.3 m, crouch toggles |
| Step-up on stairs and kerbs, ground snapping on slopes | ✅ | Unit tests |
| Can't stand up under low ceilings | ✅ | Unit test |
| Third-person over-the-shoulder camera with wall collision | ✅ | Browser screenshots inside buildings |
| Pointer-lock mouse look (drag-to-look removed in the visuals/UI pass) | 🟡 | Pointer lock could not be granted in the automated browser and **needs a manual test** |
| HUD: location banner, minimap, movement state, FPS | ✅ | Browser check |
| Low / medium / high graphics presets | ✅ | Low tested: 9 draw calls, ~213k triangles |
| Server runs the same island and physics under Node | ✅ | `npm start -w @stormdrop/server`: island built in ~60 ms |
| Production build | ✅ | `npm run build`: ~220 KB gzipped |

### Known issues and limitations (Stage 1)
* **No multiplayer yet.** Stage 1 is single-player by design. The server package doesn't do
  networking until Stage 3.
* Roofs can't be reached (no ladders). Building (Stage 2) will solve this.
* The character always turns to face its movement direction. When weapons arrive (Stage 4)
  it should face the aim direction while strafing.
* The minimap is a fixed full-island view (no zoom and no full-screen map yet).
* `P` (back to spawn) is a test helper and will be removed when matches have a proper drop.
* Water is a flat transparent plane (no waves). Players can wade into shallow water but there is
  no swimming. The play area stops at ±490 m.
* Not yet tested on a real Chromebook or in Firefox. Chrome-based browser only so far.

### How to run
```
npm install
npm run dev          # http://localhost:5173
npm test             # physics and map unit tests
npm run typecheck
npm start -w @stormdrop/server   # server-side simulation smoke test
```

## Realism art pass (2026-12-14), requested between Stage 1 and Stage 2
Same island layout; all art rebuilt in Blender with scripts in `tools/blender/`.

| Feature | Status | How it was tested |
|---|---|---|
| PBR terrain (grass, dirt, rock, sand, paving) with normal maps | ✅ | Screenshots at spawn, forest, summit, docks |
| Realistic buildings: plaster/brick/wood/metal walls, window and door kits, pitched roofs | ✅ | Screenshots in town, village, docks |
| Trees (broadleaf + pine, 2 LODs), grass tufts, rocks, physical sky | ✅ | Screenshots; sun position matches the sky |
| Realistic default player (MPFB human, jacket, jeans, sneakers) | ✅ | Blender preview renders + in-game screenshots on low/medium/high |
| Skeletal animation: idle, walk, run, sprint, crouch, crouch-walk, jump, fall | ✅ | Front/side preview sheets in Blender; in game: drove keys and captured run, sprint, crouch and jump |
| Ambient occlusion, ACES grade, vignette, SMAA (medium/high), bloom (high) | ✅ | Screenshots; no console errors on any preset |
| Softer sun shadows (2048 medium / 4096 high) | ✅ | Screenshots |
| Tests, typecheck, production build | ✅ | 15/15 tests; initial JS ~250 KB gzipped + 180 KB post FX chunk (medium/high only) |

### Known issues and limitations (art pass)
* **Performance only measured on this PC** (capped at 100 FPS by the display on all presets).
  Not yet measured on a Chromebook or a weak laptop.
* **The character is ~29k triangles.** Fine for one player; Stage 3 needs a lower-poly LOD
  (or a decimated copy) before 50 players are on screen.
* Animations are procedural, not motion-captured: they look natural at normal speed but
  are simpler than professional animation (no turn-in-place, landing or aiming poses yet).
  Feet slide slightly at speeds between gaits.
* The character still faces its movement direction (aim-facing comes with weapons in Stage 4).
* Grass tufts look a bit dark at mid-distance under ambient occlusion.
* Rebuilding the character needs Blender with MPFB. In this session Blender crashed once
  during a glTF export with a scene override (now removed); the script rebuilds everything
  from scratch in ~20 s.
* Blender MCP: the add-on's socket server (port 9876) is used through
  `tools/blender/mcp_client.py`. The Claude Code `blender` MCP server entry is configured but
  did not start in this session (needs a restart of Claude Code).

## Visuals, mouse capture and UI pass (2026-12-14)

| Feature | Status | How it was tested |
|---|---|---|
| Exponential height fog with sun-coloured haze (aerial perspective) | ✅ | Screenshots at plaza, forest, summit, cove, docks on medium; distant hills fade, nearby stays clear |
| Back-lit translucency on trees and grass | ✅ | Screenshots looking towards the sun; grass strength reduced after the first try looked too bright |
| Water: depth colour, shoreline foam, sky reflections | ✅ | Screenshots at the south beach: turquoise shallows, dark deep water, foam band |
| AgX tone mapping + light contrast/saturation grade | ✅ | Medium/high screenshots; low uses renderer AgX |
| Shadow texel snapping (no shimmer while moving) | 🟡 | Code path runs on all presets; shimmer reduction judged by eye only |
| Mouse look is pointer-lock only, drag-to-look removed | 🟡 | Keys ignored while uncaptured (tested: W moved 0 m without lock, 1.8 m with); refused lock shows the "press Play again" notice (tested). **A real lock needs a manual test** (the automated browser never grants it) |
| UI restyle: angular panels, skewed buttons, condensed italic type, purple/yellow/cyan | ✅ | Menu, loading screen, HUD, location banner checked at 1280×720; fonts bundled locally |

* 15/15 unit tests, type check and production build pass. Initial JS is ~94 KB gzipped plus
  three.js (160 KB); the post-FX chunk (180 KB) still only loads on medium/high.
* Not yet measured on a Chromebook or a weak laptop. Height fog and translucency add a few ALU
  instructions per pixel but no extra passes.

## Controls change (2026-12-14)
* Walking (X toggle) removed. Crouch moved to **Left Ctrl** (C is now the ramp key).
  Note: browsers reserve some Ctrl shortcuts (Ctrl+W closes the tab even while playing), so
  avoid pressing W while crouch-tapping Ctrl. A rebinding option is planned with Settings.

## Stage 2: Building prototype ✅ (2026-12-14)

| Feature | Status | How it was tested |
|---|---|---|
| Walls, floors, ramps, roofs on a global grid | ✅ | Unit tests for every type; built a 1x1 box with an upper wall and roof in the browser |
| Keyboard piece select (Q X C V), mouse placement, hold-to-build | ✅ | Simulated keys and clicks in the browser; pieces counted after each |
| Transparent preview, blue valid / red invalid with reason | ✅ | Screenshots: red "Needs support" floor, blue wall/ramp ghosts |
| Ramp rotation (R) | 🟡 | Covered by targeting unit test; not clicked through in the browser |
| Wood / stone / metal, build speed and durability per material | ✅ | Unit test (wood full in 2.5 s, metal not); right-click cycling checked in the browser |
| Material collection: trees → wood, rocks → stone, steel crates → metal | ✅ | Browser: tree 4 hits = 48 wood then removed; rock 6 hits = 72 stone; crate 3 hits = 45 metal; carry limit unit-tested |
| Structure health, damage, destruction | ✅ | Pickaxe destroyed a 150 HP wood wall in 3 swings; health bar shown while hitting |
| Support and collapse | ✅ | Unit test + browser: removing 4 ground walls collapsed the roof, upper wall and floor |
| No overlaps, no building through map, play-area and reach checks, material limits | ✅ | Unit tests (occupied / blocked / too-far / out-of-bounds / no-materials / buried) |
| Walking and climbing on structures | ✅ | Unit tests (wall blocks, ramp to floor at next level); browser: climbed two chained ramps to 12.8 m |
| Server validation | ⬜ | Rules are shared code ready for the server, but there is no server yet (Stage 3) |

### Known issues and limitations (Stage 2)
* **Single player only.** Building runs on the client until Stage 3 moves it to the server.
* **No pickaxe model or swing animation** yet: the character doesn't visibly swing (hits
  show as a crosshair kick, a structure shake and "+12 Wood" pop-ups). Comes with weapons.
* No edit mode (cutting doors/windows into pieces), no repairing.
* Ramps look like a flat slab while the physics uses 0.4 m treads, so feet can float up to
  ~0.2 m above the slab on a ramp.
* Pieces grounded by a tree or rock stay up if that object is later harvested.
* The vertical grid is global: on slopes, walls and ramps start partly underground, and a
  floor that would be fully underground is raised a level.
* One mesh per piece (fine for hundreds of pieces; a 50-player match may need instancing).
* `M` (fill materials) is a test helper and will be removed with real matches.


## Building fixes (2026-12-14), requested after Stage 2
* **Building inside a box:** walls now start at the floor you stand on (not the level above),
  ramps and floors go inside a box you've walled in, a roof over your head no longer blocks
  placement, pieces lift you onto them, and you auto-crouch when headroom is tight. Walls on
  slopes get a filler "skirt" down to the ground.
* **Map buildings can be farmed:** building walls give stone, wood or metal by finish
  (brick/concrete/plaster → stone, wood siding → wood, metal siding → metal), floors, stairs and
  roofs give wood. Foundations and glass can't be broken.
* **Tested:** unit tests at 7 ground heights (4 walls + cone + stairs inside); in the browser a
  brick wall broke in 4 hits for 40 stone and the room behind it was visible.

## Stage 3: Multiplayer prototype ✅ (2026-12-14)
* **Server-authoritative:** Colyseus 0.18 room (`apps/server/src/rooms/IslandRoom.ts`) runs the
  shared simulation at 60 Hz. Browsers send only inputs (60 Hz, batched) and requests (build,
  swing); the server checks speed, reach, materials, fire rate and aim origin.
* **Client prediction + reconciliation:** your own movement is instant; the server's state
  (20 updates/s) rewinds and replays your unacknowledged inputs, and small corrections are
  smoothed. Other players are interpolated 110 ms in the past.
* **Building and harvesting are synced** (pieces, health, removals, farmed map parts).
* **Reconnect:** a dropped connection keeps your character for 30 s; a page reload rejoins
  the same match with the same character.
* **Tested:** 4 integration tests with real WebSocket clients (movement, build denied → placed →
  broken and removed for both, malformed messages ignored, auto-reconnect, reload rejoin); two
  browser tabs saw each other move, build and break walls with 0 corrections.

## Stage 4: Combat and battle royale ✅ (2026-12-14)
* **Weapons:** pistol, SMG, assault rifle, pump shotgun (9 pellets), sniper (scoped). Magazines,
  reserve ammo by type, reload (R), switching (1 pickaxe, 2–6 slots), auto-reload when empty,
  aim down sights (right mouse, sniper scope). Models built in Blender (`tools/blender/weapons.py`).
* **Hits are decided on the server:** camera ray → muzzle ray with spread, head zone (×1.5–2),
  damage falloff, bullets stopped by walls and builds, lag compensation (rewinds other players up
  to 350 ms), no friendly fire. Structures take weapon damage.
* **Health 100 + shield 100;** bandages, med kits, small and big shield potions (use time, caps).
* **Loot:** ~180 items per match in buildings and outdoors (weapon + matching ammo, healing,
  shields); ammo/materials picked up by walking over them, items with E. Eliminated players drop
  everything.
* **Storm:** 6 phases, each wait → shrink, damage rising from 1 to 15/s, synced circle; purple
  wall in the world, storm tint on screen, current and next circle on the minimap, timer.
* **Match flow:** warm-up countdown, battle, eliminations (kill feed, "Eliminated X" banner,
  damage numbers, hit markers, damage direction), spectate whoever eliminated you, victory /
  placement screen with eliminations, damage and XP, "Back to menu".
* **Tested:** 11 combat unit tests (headshots, shields, fire rate, walls stop bullets, lag
  compensation, eliminations and drops, team victory, storm damage, loot rules, healing, late
  joiners); a network test (Ann eliminates Ben over WebSockets, feed + results); in the browser
  two tabs fought (AR took Bob to 7 HP then out, victory and "#2" screens), picking up a shotgun
  with E.

### Known issues and limitations (Stage 4)
* **No aiming animation:** the gun sits in the right hand of the run/idle animations, so it
  points down; tracers come from the shoulder.
* **No skydive / battle bus:** players start on the ground at spread-out drop spots.
* **XP is shown but not saved** (accounts are Stage 7).
* **All players' health is sent to everyone** in the room state (cheap, but it lets a modified
  client see enemy health). Later: send it only to teammates/spectators.
* **No sounds yet.**

## Stage 5: Bots and matchmaking ✅ (2026-12-14)
* **Bots** (`packages/shared/src/sim/bots.ts`, run only by the server): each bot is a normal match
  player that sends input frames and fire/build/swing/pick-up requests through the same checks as
  people. They loot (weapons first), pick the right gun for the range, strafe, take cover by
  building walls (ramps toward higher enemies) when shot, chop trees for wood, heal when safe,
  move into the next safe zone before it closes, and pickaxe their way out when stuck. Skill varies
  per bot (aim error, reaction time, building).
* **Matchmaking** (`apps/server/src/matchmaking/`): one queue per mode. A match starts as soon as
  enough real players are queued to fill it, or when the longest-waiting group reaches **15 s**,
  then everyone queued goes in together and bots fill every empty seat up to 50 (48 in trios).
  Parties are never split, incomplete teams get other queued players or bot teammates, and the
  mode's team size is kept. A party leader can cancel for the whole party; a member who drops out
  while searching doesn't stop the rest. Matches are private rooms reached only by seat reservation.
* **In the menu:** Solo / Duos / Trios / Squads, Play, a search timer with player count, Cancel.
  When a match is found the page switches into it ("Drop in").
* **Tested:**
  * Unit: a 50-bot solo match plays to one winner (≈280 s of match in 1.6 s of CPU: ≈0.1 ms per
    server tick for 50 bots; 1,100 shots, 107 pickups, 18 builds, 49 eliminations including storm
    deaths); a 48-bot squads match ends with one whole squad at #1 and every squad sharing one
    placement; team-packing rules.
  * Network: solo player matched after 15.0–17.5 s into a 50-player match (1 person + 49 bots);
    a duo party plus a stranger land in the same match, party on one team, stranger with a bot
    partner; cancel removes the whole party; a party member leaving doesn't block the other;
    a party of 3 can't queue duos, and solo rejects parties.
  * Browser: Solo → search timer → match at 15 s → 50 players → bots fought each other (kill feed)
    and shot at me.

### Known issues and limitations (Stage 5)
* **Parties have no UI yet** (Stage 6). The server already supports them (`group`/`groupSize`
  when joining the queue) and the tests use that.
* **Bots are fairly basic:** no editing, no 90s, no box-fighting, they can't climb onto roofs, and
  they don't swim around water well. A bot-only match lasts about 4–5 minutes, shorter than a
  real one.
* **Finding a match reloads the page** to switch from the practice island to the match (about 2 s
  with cached assets). The Stage 6 lobby will switch without reloading.
* **"Back to menu"** leaves the match and reloads into the practice island.
## Pickaxe and random default characters (2026-12-14), requested after Stage 5
* **Pickaxe model** (Blender, `weapons.py`): ash handle, rubber grip, steel pick and adze head,
  1,032 triangles. Held in the right hand whenever the pickaxe is out, for you and everyone else,
  with a swing animation (wind-up over the shoulder, chop, recover) layered on top of running.
  Other players' swings are synced (a swing counter in the room state).
* **Random default characters:** two bodies built with MPFB in Blender (male: jacket and jeans;
  female: sports top and leggings), each with 4 hairstyles (male: short ×3, afro, plus shaved;
  female: ponytail, bob, long, afro), 8 skin tones, 10 hair colours (8 natural, 2 dyed, rarer)
  and 7 outfit tints. The server picks one per player and bot ("f.3.1.5.2") so everyone sees
  the same person; offline practice picks one at random.
* **Performance with 50 players:** off-screen characters aren't drawn or animated, far ones
  animate at a lower rate, and only characters within 40 m cast real-time shadows.
* **Tested:** in the browser, a bot match had 50 different looks (male and female, light to deep
  skin, dyed and natural hair); the pickaxe grip and the swing were checked frozen at the wind-up
  and strike; my own character took the look the server picked.

### Known issues and limitations
* **Download size:** the two bodies are 2.3 MB and 2.6 MB (was one 1.6 MB file). A lower-detail
  version for distant players is still to do (each body is ~30k triangles).
* **The pickaxe swing is procedural** (an arm rotation over the run/idle clip), not a hand-animated
  clip; there is still no aiming pose for guns.
* **One outfit per body**, tinted; real outfit choices come with skins in the Locker (Stage 7).
* **FPS with many players on screen isn't measured reliably here:** the test browser pane is
  throttled in the background. Please check on your machine at the spawn area during warm-up.

## New characters, clothes and real animations (2026-12-14), requested after Stage 5
* **Characters** now come from Quaternius' free CC0 packs (asked for by name): Universal Base
  Characters bodies, clothed in the Peasant or Ranger outfit from Modular Character Outfits -
  Fantasy, with 5 male / 4 female hair options (beard on two male ones), 8 skin tones,
  10 hair colours and 7 outfit variants (outfit + light tint). Random per player, chosen by
  the server.
* **Animations** are the Universal Animation Library 1 + 2 clips (CC0), retargeted in
  Blender: idle, walk, jog, sprint, crouch, jump, fall, land, gun hold/shoot/reload,
  pickaxe chop (tree-chopping), drink, hit, death, dance. Guns, reloads and the chop play on
  the upper body only, over whatever the legs are doing. Other players' shots now play their
  recoil (the shot message carries the shooter's id) and eliminated players fall down for
  3 s before disappearing.
* **Tested in the browser:** a 50-player bot match where everyone was clothed and varied and
  ran with the new clips; a rifle in a two-handed aim; the pickaxe chop; the death fall.
  62 tests, type checking and the production build pass.

### Known issues and limitations
* **Download size:** 4.2 MB (male) + 4.8 MB (female), mostly uncompressed geometry (the
  model holds 2 outfits, 2 body copies and all hairstyles). Mesh compression (meshopt via
  `gltfpack`) would roughly halve it; not done yet.
* **Look:** the free body is the muscular "Superhero" build; the outfits are medieval-fantasy
  in style (the only free outfit pack). Outfit tints are subtle so the textures still read.
* **Guns use the pack's pistol animations** for every weapon (there are no free rifle clips),
  so rifles are held in a two-handed pistol stance. Other players' reloads aren't shown
  (reload state isn't sent to other clients). The eye normal map the pack references is missing
  from the download, so eyes have no normal map.
* **Crouch-walk** is slower as animated (0.8 m/s) than the game's crouch speed, so it plays
  sped up and the feet slide a little.

## Stages 6 and 7: Lobby, parties and progression ✅ (2026-12-14)

**What was built**
- **Accounts:** a guest account is made on the first visit; "Save account" adds a username and password (scrypt-hashed), and you can sign in on another device. Sessions are random tokens, stored hashed. Sign-in is rate-limited.
- **Database:** PostgreSQL through `DATABASE_URL` (Supabase works). Without it, PGlite (Postgres in WebAssembly) in `apps/server/data/`. Tables: accounts, sessions, owned items, a Bolts ledger, match history, challenge progress, friends.
- **Lobby (one `LobbyRoom` on the server):** everyone is always in a party (alone, a private party of one).
  - Create, join by 6-character code, browse public and friends-only parties, leave, remove members (leader).
  - Privacy: public / friends only (mutual friends of the leader) / private (code only).
  - The leader picks the mode; members ready up; Play needs everyone ready and connected and the party to fit the mode.
  - The whole party queues as one group (never split); only the leader can cancel.
  - A new leader is picked when the leader leaves. A dropped member keeps their place for 60 s, or about 45 min while in a match, so the party is together again after the match.
  - The party stands on the island behind the lobby menus (the game's own renderer).
- **Progression (all saved by the server at match end, once per match, bots excluded):** XP and levels, Bolts, stats, match history, 3 daily challenges, a 30-tier free Battle Pass with automatic unlocks.
- **Item Shop:** 6 items a day (rotation is the same for everyone), Bolts prices, no duplicates, balance checked in one SQL statement so parallel purchases can't overspend.
- **Locker:** outfits (or the random default), emotes, pickaxe wraps; only owned items can be equipped. Outfits and wraps show to everyone in your match.
- **Emotes:** B plays your equipped emote; the server picks the clip from your account and everyone sees it. Four new clips were added from the Universal Animation Library (characters rebuilt in Blender).
- **Friends:** add by username; friends once both have added each other (no invites or chat, as specified).
- **Results screen** shows what the server saved: XP breakdown, Bolts, level-ups, Battle Pass unlocks, finished challenges.

**How it was tested**
- Automated (70 tests pass): accounts (guest, register, login/logout, wrong passwords), rewards once per match, Battle Pass unlocks, shop rules (not in today's shop, not enough Bolts, duplicates, two purchases at once), locker ownership, skins in matches, friends; parties over real WebSockets (codes, privacy, leader-only actions, ready, play, cancel, leader hand-over, kick, reconnect, friends-only).
- In the browser:
  - Two accounts (two tabs) formed a party by code. The member's controls were locked, "too big for Solo" was shown, the member readied, the leader picked Duos and pressed Play. Both searched together and landed in the same 50-player match on the same team with 48 bots.
  - A Solo match was ended with the dev-only `win` helper: the results screen showed +3,690 XP, +910 Bolts, level 4 and a Battle Pass unlock.
  - Bought a skin with Bolts (balance 910 → 10), equipped it in the Locker, and the lineup changed. The Battle Pass tab showed tier 4 with unlocked tiers.
  - The new emote clips are in both characters and play.
- Bug found and fixed in testing: the match room overwrote the account id from the queue's seat, so rewards were never saved. Also fixed: the database folder wasn't created, and the lineup camera was inside a house next to spawn.

### Known issues and limitations (Stages 6 and 7)
- Parties live in the server's memory: restarting the server breaks them up (accounts and progress are in the database and are kept).
- The lobby runs on one server process; several processes would need shared party storage (e.g. Redis).
- ~~Shop and pass items show as coloured icons~~ (fixed: pictures are rendered from the game's own models).
- The emote key (B) wasn't tested in a live match in the browser (the clips themselves were); the camera doesn't swing round to show your emote.
- XP for eliminations isn't capped, so the dev `win` helper gives huge XP (it is off in production).
- Shop "rotation" uses UTC days.
- Character files are still uncompressed (about 4–5 MB each): compressing them with `gltfpack` was blocked by a permission check.
- Two tabs on the same address share one account (they share the browser's storage); use separate browsers or addresses to test parties on one PC.

## Post-launch updates (December 2026)

**Added**
- **Loot rarity:** every floor item has a rarity (pistol common → sniper legendary) shown by a coloured light beam, floor ring, faint glow on the item and a coloured "Pick up" prompt.
- **Item Shop pictures and more items:** skins, emotes and pickaxe wraps are drawn from the real character and pickaxe models (a throwaway WebGL context in `game/Portraits.ts`). 8 more skins and 4 more wraps; 8 items a day. Pickaxe wraps now actually colour the pickaxe in matches.
- **Secret code:** Settings → Redeem a code. The server stores only a SHA-256 fingerprint of each code (the repo is public), each account can use a code once (database primary key), and the endpoint shares the sign-in rate limit.
- **Fill / No fill:** in a party of 2+ in Duos/Trios/Squads the leader chooses. No fill keeps the team to itself (no strangers, no bot teammates).
- **Knocked and revive (team modes):** at 0 health with a teammate still standing you're knocked: crawl only, 100 bleed-out HP at 3/s, no shooting/building/looting. A teammate presses E next to you to revive (5 s, must stay within 2.8 m, getting shot or firing cancels it), you come back with 30 HP. If nobody on the team is standing, the whole team is out. Kill feed shows knocks and revives.
- **Chests:** about 2 in 3 buildings plus ~18 outdoors (golden glow). E opens one for everyone: a better-than-floor weapon with double ammo, a heal or shield and 30 materials. Floor loot increased (2–3 spots per storey, 80 outdoor spots).
- **Smarter bots:** revive teammates, crawl to teammates when knocked, wall themselves in to heal when low, reload when safe, swap guns instead of reloading under fire, focus the team's target, follow their team, go to gunfire they hear, open chests, crouch for long shots, tap-fire rifles at range, hop in close fights, and aim tighter the longer they track someone.

**How it was tested**
- Automated: 78 tests pass (new: knock, revive, bleed-out credit, team wipe, solo still eliminated, chest opening, no-fill team planning, secret code once-only and concurrent redemption with a test-only code).
- A bot-only squads match ran to the end: 6.5 minutes, 44 knocks, 9 revives, 15 of 47 chests opened.
- In the browser: shop pictures; code redeemed (+10,000 Bolts) and refused the second time; loot beams in rarity colours; a duos match where I was knocked (dev-only `hurt` helper), crawled, and my bot teammate revived me to 30 HP; a chest drawn with its glow.

**Not yet tested / limits**
- Opening a chest and the revive prompt (E next to a knocked teammate) by a real person with a mouse; the Fill toggle with two real players (the team plan is unit-tested).
- Knocked players use the crouch animation (no separate crawl animation yet).

### Update: guns, chests, inventory, crosshairs, sound
- **Guns point forward:** the held gun is lined up with the character's facing every frame (and tilts with the camera), instead of a fixed angle on the hand bone that left it sideways. Checked from the side in a match.
- **Chests:** plank-textured wood, lid visible from inside when open. Checked closed and open in the browser.
- **Crawl when knocked:** the swim clips from the animation library, retargeted in Blender, played face-down. *Not yet checked visually after the last height fix.*
- **Inventory (Tab):** every slot with a picture of the real model, ammo and materials, each with a Drop button (right-click a slot also drops). The server checks drops; you can't auto-grab your own drop for 4 s. Tested by unit test and in the browser (shotgun and 30 wood dropped).
- **Crosshairs:** pistol small, SMG wide, AR lines + dot, shotgun circle, sniper dot (scope when aiming), single dot for pickaxe and heals.
- **Sound and music:** all synthesised in the browser (no files): gunshots per weapon (panned and muffled by distance), reload, pickaxe hits by material, building, breaking, pickups, chests, hitmarkers, damage, eliminations, knock/revive, footsteps, landing, storm rumble, victory/defeat jingles and a lobby music loop. Volume sliders in Settings. Checked that the audio engine starts and every sound plays without errors; nobody has listened to them on real speakers yet.

## Stage 8: Online launch ⬜

### Update: GitHub issues #1–#6

* **#6 Spawn island.** Players load onto a small island off the coast. Free guns and ammo restock
  there every 3 s, and nothing can deal damage during warm-up. The island's loot is cleared at
  the drop. Tested: unit test plus seen in the browser.
* **#4 Bots.** Bots now give up on loot they cannot reach after 12 s, avoid loot on other floors,
  jump from the bus at the right point (they used to miss and land in the sea), and do not
  brawl armed players unarmed. There is more floor loot. In 50-bot matches, bots that never found a gun
  dropped from 38 to 16, and the median bot is armed 6 s after landing.
* **#1 Scope.** The sniper rifle and the marksman rifle show a full-screen scope (black mask, lens
  edge, reticle with mil-dots; the marksman rifle has a red-dot chevron). Checked as a rendered
  preview; not yet seen with a real mouse in a match.
* **#3 Dance music.** Emoting plays a 124 BPM dance track; moving ends it and brings back what was
  playing. Checked in the browser (state switches); not listened to.
* **#5 Bus and glider models.** Downloaded models replace the hand-made ones: Quaternius bus
  (CC0) under a Poly by Google hot-air balloon (CC-BY 3.0), and a Poly by Google parachute
  (CC-BY 3.0) as the glider. Credits are in CREDITS.md and in Settings → Credits.
* **#2 Performance.** Measured with 50 players together on the spawn island (medium quality):
  CPU time to prepare a frame went from about 20.5 ms to 7.3 ms, and scene objects from 7,906 to 965.
  * Each character dropped the outfits and hair it does not wear (they were only hidden), and
    its parts now share one skeleton (500 skeleton updates a frame → 50).
  * Off-screen players, far floor loot and far chests are taken out of the scene instead of
    hidden, so their parts are no longer recalculated every frame.
  GPU cost was not measured separately: the test browser caps or throttles the frame rate.

### Update: bus fix, graphics, UI, supply drops

* **Bus fix.** The downloaded bus's wheels kept stale positions after import (one floated beside
  the bus). The build script now refreshes the scene before measuring. Seen fixed in a match.
* **Graphics.**
  * Brighter, clearer world: more sky and bounce light, a stronger sun, half the haze, slightly
    higher exposure, and sharper shadows on medium (3072 shadow map).
  * A visible sun disc with a halo, plus a lens flare on medium and high.
  * Bloom on medium and high; sun light shafts (god rays) on high.
  * Seen in the browser on high. The flare's cost was not measured separately.
* **UI.**
  * Panels have lit top edges and coloured header strips, and slide in.
  * The top bar has animated tab underlines.
  * The Play and yellow buttons have a lit gradient, a moving sheen and a breathing glow.
  * Mode cards lift on hover; inputs have focus rings.
  * HUD health and shield bars are segmented.
* **Supply drops (new).**
  * During the battle a crate parachutes into the next safe circle: first at 75 s, then every
    70 s, up to six per match.
  * It can only be opened after it lands, and holds an epic or legendary gun, triple ammo, a big
    shield, a heal and 100 materials.
  * A notice with a horn sound says where it is falling.
  * The server decides everything. Covered by a unit test; the crate, canopy, beam and notice
    were seen in the browser.

### Update: UI redesign (Figma)
* The UI was designed in a Figma file first: colour, spacing and radius tokens, text styles,
  components (button, nav tab, mode card, item card, hotbar slot, stat bar, party member) and
  three screens (lobby, match HUD, item shop).
* The game's styles follow it: graphite glass panels, rounded corners, a single cyan accent, a
  white Play button showing the mode and ready count, rarity-line item cards, and thin pill bars
  and rounded slots in the HUD.
* Seen in the browser: lobby, item shop, matchmaking box. The in-match HUD restyle was not
  screenshotted.


### Update: controls, loot, locations, friendly games, bots
* Slots are keys 1–5, the pickaxe is F. Every key can be rebound in Settings → Controls
  (saved in the browser; a key already in use swaps over).
* Inventory (Tab): drag items between slots to reorder; the server does the swap.
* Floor loot is common to rare only; epic and legendary guns come from chests and supply drops.
* Six new named locations: Willow Market, Gravel Quarry, Northwind Outpost, Maple Row,
  Saltwind Shore, Redrock Ranch.
* Friendly game (party of 2+): a private match for just the party on teams the leader picks.
  No bots, and no XP, Bolts or stats are saved. Covered by a lobby test.
* Emote in the lobby (button or B).
* Bots: tighter aim with target leading and more headshots from skilled bots; they build far
  more (145 pieces in a 50-bot match vs 13 before), including wall-and-ramp, using any material.
* Checked in the browser: lobby emote, rebinding. Not yet tried with a real mouse in a match:
  drag-reorder, the new keys, a friendly game between two real browsers.
* Parties hold up to 16. Above 4 the party switches to friendly games only (battle royale
  queues take at most a squad); friendly games can have up to 8 teams. Covered by a lobby test.
* Team select panel for friendly games: a card per team (2-8, leader adds/removes), players
  join a team themselves, the leader drags anyone between teams or shuffles. Seen in the
  browser with three players; Play put the leader into the match on the chosen team.
