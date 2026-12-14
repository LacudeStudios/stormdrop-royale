# Stormdrop Royale: Roadmap and Risks

## Realistic roadmap

Each stage ends with something playable and tested before the next one starts.
Estimates assume focused sessions with Claude plus your play-testing. Treat them as rough.

| Stage | Goal | Main deliverables | Size |
|---|---|---|---|
| **1. Basic playable game** ✅ | Walk around the island | Monorepo, seeded island, 7 named locations, enterable buildings, movement, 3rd-person camera, HUD, minimap | done |
| **2. Building prototype** | Build and destroy offline | Grid-snapped wall/floor/ramp/roof, previews (valid/invalid), rotation, wood/stone/metal with build-up time, structure health, harvesting materials with a pickaxe, support/collapse checks | 2–3 sessions |
| **3. Multiplayer prototype** | Two browsers, same world | Colyseus match room, input-based server-authoritative movement, client prediction and reconciliation, interpolated remote players, synced building/destruction, reconnect | 3–4 sessions |
| **4. Combat and battle royale** | A real match | Weapons (AR, shotgun, SMG, sniper, pistol), server hitscan, ammo/reload, health and shield, loot spawns and chests, storm phases, eliminations, spectate, victory screen, battle bus/skydive drop | 4–5 sessions |
| **5. Bots and matchmaking** | Never wait more than 15 s | Server bot AI (loot, roam, fight, flee the storm, basic building), matchmaker with whole-party teams, 15 s bot fill, mixed human and bot matches | 3–4 sessions |
| **6. Lobby and social** | Proper front end | Lobby scene with character, modes, party create/join/code/public browse, leader controls, ready states, privacy, party persistence across matches | 3 sessions |
| **7. Progression** | Reasons to keep playing | Accounts (Supabase Auth), profile, stats, match history, XP and levels, challenges, currency, Battle Pass, Item Shop rotation, Locker, cosmetics visible in-match | 4–5 sessions |
| **8. Online launch** | Anyone can play | Static client on a CDN (HTTPS), Colyseus servers on a VPS or container host, managed Postgres, load test of 50 clients plus bots, performance pass | 2–3 sessions |

## Potential technical problems (and plans)

1. **50 players + bots on one Node process.** At 50 entities, a 30 Hz network tick and a 60 Hz
   physics step, the CPU load is fine. Bandwidth is the bigger risk.
   *Plan:* Colyseus delta schema, quantised positions, interest management (send
   distant players less often) and a load-test script in Stage 8.

2. **Cheating.** Browser code can always be modified.
   *Plan:* the client only sends intent (inputs, build requests, fire requests with aim). The
   server simulates movement, validates line-of-sight hits with `raycastWorld`, checks build
   placement and materials, and owns every currency and XP change. Add rate limits on all messages.

3. **Hit registration with latency.** Purely server-side hitscan feels unfair at 100 ms+ ping.
   *Plan:* server-side lag compensation (rewind player positions by the shooter's latency, within a cap).

4. **Building physics complexity.** Real "structural integrity" can get expensive.
   *Plan:* grid-based structures with a connectivity check to the ground (BFS) only when a
   piece is destroyed, not every tick.

5. **Ramps in an AABB world.** Box collision cannot represent slopes.
   *Plan:* add a ramp collider type (a height function over its footprint) to the shared physics
   in Stage 2. Terrain already works the same way.

6. **Low-powered Chromebooks.** WebGL on integrated GPUs is limited.
   *Plan:* already on low/medium/high presets with merged meshes. Later add tree LOD and
   impostors, a 30 FPS cap option, and render-distance settings.

7. **Hosting cost and latency.** Real-time servers need regions close to players.
   *Plan:* start with one region (e.g. Sydney, if your players are in Australia) and add
   regions when there's demand.

8. **Pointer lock quirks.** Some embedded browsers refuse it. Mouse look is pointer-lock only
   (a design choice, matching big shooters); if the lock is refused the menu says so and asks
   the player to click again.

9. **Intellectual property.** "Fortnite-inspired" is fine as a genre. Copying names, skins,
   map, sounds or UI art is not, so everything here is original.

## Out of scope (by request)
Friend invitations, direct party invites, party chat, private messaging, real-money payments,
an external launcher or a promo website.
