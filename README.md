# Stormdrop Royale

A browser-based battle royale with building, squads and bots. It needs no downloads
and is built to run on modest hardware (Chromebooks included).

**Current stage:** 5 of 8 done (multiplayer, combat, storm, bots, matchmaking). See [docs/PROGRESS.md](docs/PROGRESS.md).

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
| 1 or F | Pickaxe (harvest trees = wood, rocks = stone, crates and buildings by material) |
| 2 – 6 | Inventory slots |
| E | Pick up |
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

### Rebuilding the art (Blender 5.2, `D:\Blender\blender.exe`)
```
blender -b --factory-startup --python tools/blender/textures.py
blender -b --factory-startup --python tools/blender/cards.py
blender -b --factory-startup --python tools/blender/models.py
blender -b --factory-startup --python tools/blender/sky.py
blender -b --factory-startup --python tools/blender/weapons.py
# characters: needs the Quaternius packs in tools/animations/extracted (see tools/animations/README.md);
# run inside an open Blender with the MCP add-on server started
python tools/blender/mcp_client.py exec tools/blender/ubc_character.py VARIANT=male PHASE=ship
python tools/blender/mcp_client.py exec tools/blender/ubc_character.py VARIANT=female PHASE=ship
```

## Docs
* [Architecture](docs/ARCHITECTURE.md): structure and key decisions
* [Roadmap and risks](docs/ROADMAP.md): the 8 stages and known technical challenges
* [Progress](docs/PROGRESS.md): what is done, how it was tested, and known issues
