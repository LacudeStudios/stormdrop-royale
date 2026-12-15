# Stormdrop Royale

A browser-based battle royale with building, squads and bots. It needs no downloads
and is built to run on modest hardware.

**Play now: https://lacudestudios.github.io/stormdrop-royale/**
(the first visit after a quiet spell can take up to a minute while the server wakes up)

Developed by Lacude Studios · B.OLI

## Features
* **Real multiplayer:** up to 50 players per match on a server that decides everything (movement, damage, building, loot).
* **Matchmaking:** Solo, Duos, Trios and Squads; bots fill the match after 15 seconds. Parties stay together, with Fill / No fill.
* **Battle royale:** a battle bus drop with skydive and glider, a shrinking storm, chests, floor loot and supply drops.
* **Combat:** 9 guns across 5 rarities, scopes, knock-down and revive in team modes, healing items.
* **Building:** walls, floors, ramps and roofs in wood, stone and metal; harvest any tree, rock or house.
* **Bots:** they loot, fight, build cover, revive teammates and outrun the storm.
* **Lobby:** parties with codes and privacy settings, accounts, XP and levels, Bolts, a Battle Pass, a rotating Item Shop and a Locker.
* **Look:** realistic characters with random default looks, motion-captured animation, sun, lens flare, bloom and god rays; 3 graphics levels.
* **UI:** designed in Figma first (tokens, components, lobby, HUD and shop screens), then built to match.


## Quick start
Requires Node.js 20+.

```
npm install
npm run dev
```
This starts the game server (ws://localhost:2567) and the client. Open http://localhost:5173,
pick Solo / Duos / Trios / Squads and press **Play**. If no other players are searching, the
match starts with bots after 15 seconds. "Walk around the practice island" skips matchmaking.

| Key | Action |
|---|---|
| W A S D | Move |
| Mouse (captured, press Esc to release) | Look |
| Shift | Sprint |
| Space | Jump |
| Left Ctrl | Crouch (toggle) |
| Q / X / C / V | Build mode: wall / floor / ramp / roof |
| Left click | Fire / use item / place piece / swing pickaxe |
| Right click | Aim down sights (weapon) / change building material |
| R | Reload (weapon) / rotate ramp (building) |
| F | Pickaxe (harvest trees = wood, rocks = stone, crates and buildings by material) |
| 1 – 5 | Inventory slots (all keys can be changed in Settings → Controls) |
| E | Pick up / open chest / revive teammate |
| Tab | Inventory (drag to reorder, drop items) |
| B | Emote |
| M | Fill all materials (test helper) |
| P | Back to spawn (test helper) |
| Esc | Pause / release mouse |

Graphics quality: use the pause menu, or add `?quality=low` / `medium` / `high` to the URL.

Accounts and progress are saved in a local database in `apps/server/data/` (made automatically). To use PostgreSQL or Supabase instead, set `DATABASE_URL` before starting the server.

## Scripts
| Command | What it does |
|---|---|
| `npm run dev` | Game server + client with hot reload |
| `npm run dev:server` / `dev:client` | Just one of them |
| `npm run build` | Production build into `apps/client/dist` |
| `npm test` | Unit and integration tests (physics, building, combat, bots, multiplayer, matchmaking) |
| `npm run typecheck` | TypeScript checks for every package |
| `npm start -w @stormdrop/server` | Game server without dev helpers (`PORT`, `WARMUP_SECONDS`) |

Dev helpers (only with `STORMDROP_DEV=1`, which `npm run dev` sets): M fills materials, P respawns,
`?direct` joins a shared test room without matchmaking, `?name=X` sets your name, `?offline`
skips the server.


## Docs
* [Architecture](docs/ARCHITECTURE.md): structure and key decisions
* [Roadmap and risks](docs/ROADMAP.md): the 8 stages and known technical challenges
* [Progress](docs/PROGRESS.md): what is done, how it was tested, and known issues
* [Deploying](docs/DEPLOY.md): GitHub Pages for the game page, Render for the server
* [Credits](CREDITS.md): third-party models, animations and their licences
