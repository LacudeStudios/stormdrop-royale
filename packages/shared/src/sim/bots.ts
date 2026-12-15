import { PLAYER, WATER_LEVEL } from '../constants.ts';
import { BUILD, chooseBuildTarget } from '../building/pieces.ts';
import { raycastWorld } from '../physics/raycast.ts';
import { CONSUMABLES, PICKUP_RANGE, WEAPONS, isConsumable, isWeapon, type WeaponId } from '../combat/items.ts';
import { packInput, type AimRay } from '../net/protocol.ts';
import { Rng } from '../math/rng.ts';
import { randomUsername } from '../names.ts';
import type { Match, MatchPlayer } from './Match.ts';

/**
 * Server-side bots. Each bot is an ordinary match player: it moves by sending the same
 * input frames a browser would, and fires, builds, harvests and loots through the same
 * request methods, so every rule (speed, fire rate, reach, materials, storm) applies to
 * bots exactly as it does to people. Nothing here touches match state directly.
 *
 * Decisions run about 5 times a second per bot (staggered); movement frames every tick.
 */



type Goal = 'roam' | 'loot' | 'storm' | 'fight' | 'harvest' | 'heal' | 'revive' | 'crawl' | 'investigate';

interface Bot {
  id: string;
  /** The loot being walked to and since when: give up on it if it takes too long (e.g. it's upstairs). */
  lootKey: number;
  lootSince: number;
  /** Closest the bus has come to where it wants to land. */
  busD?: number;
  /** Where an enemy was last seen, and when (chased while armed and healthy). */
  seenX: number;
  seenZ: number;
  seenAt: number;
  seq: number;
  /** 0.35 (poor) .. 1 (sharp): aim error, reaction time, how often it builds. */
  skill: number;
  goal: Goal;
  gx: number;
  gz: number;
  pickupId: number;
  /** Pickups it failed to take (full inventory etc.), not tried again. */
  skip: Set<number>;
  treeIndex: number;
  target: string | null;
  /** Can shoot once the clock passes this (reaction time after spotting someone). */
  shootAfter: number;
  thinkAt: number;
  strafe: number;
  strafeUntil: number;
  /** Stuck detection. */
  checkAt: number;
  lastX: number;
  lastZ: number;
  stuck: number;
  jump: boolean;
  lastHp: number;
  hurtAt: number;
  attacker: string | null;
  nextBuildAt: number;
  yaw: number;
  /** When it started shooting at its current target (aim settles the longer it tracks). */
  engagedAt: number;
  /** Boxed up in walls to heal until this time. */
  boxUntil: number;
  /** Crouch this tick (steadier long-range shots). */
  crouch: boolean;
}

export class BotDirector {
  private readonly bots = new Map<string, Bot>();
  private readonly rand: Rng;
  private readonly rng = () => this.rand.next();
  private n = 0;

  constructor(private readonly match: Match, seed = 1) {
    this.rand = new Rng(seed ^ 0x5bd1e995);
  }

  get count(): number {
    return this.bots.size;
  }

  isBot(id: string): boolean {
    return this.bots.has(id);
  }

  /** Add a bot to a team (or its own team). Returns the match player. */
  add(team?: number): MatchPlayer {
    const n = this.n++;
    const id = `bot_${n}`;
    // A believable username, unique in this match.
    const taken = new Set([...this.match.players.values()].map((q) => q.name.toLowerCase()));
    let name = randomUsername(this.rng);
    for (let k = 0; taken.has(name.toLowerCase()) && k < 20; k++) name = randomUsername(this.rng);
    const p = this.match.addPlayer(id, name, { bot: true, team });
    this.bots.set(id, {
      id, seq: 0, skill: 0.35 + this.rng() * 0.65, goal: 'roam', gx: p.state.x, gz: p.state.z, pickupId: -1, skip: new Set(),
      treeIndex: -1, target: null, shootAfter: 0, thinkAt: this.rng() * 0.2, strafe: 1, strafeUntil: 0,
      checkAt: 1, lastX: p.state.x, lastZ: p.state.z, stuck: 0, jump: false, lastHp: 100, hurtAt: -10, attacker: null,
      nextBuildAt: 0, yaw: this.rng() * Math.PI * 2, engagedAt: 0, boxUntil: 0, crouch: false, seenX: 0, seenZ: 0, seenAt: -99, lootKey: 0, lootSince: 0,
    });
    return p;
  }

  /** Call before every match tick. */
  update(): void {
    const m = this.match;
    for (const bot of this.bots.values()) {
      const p = m.players.get(bot.id);
      if (!p) {
        this.bots.delete(bot.id);
        continue;
      }
      if (!p.alive) continue;
      if (m.phase === 'warmup') {
        // Mill about the spawn area so the warm-up doesn't look frozen.
        if (m.time >= bot.thinkAt) {
          bot.thinkAt = m.time + 2 + this.rng() * 3;
          bot.yaw = this.rng() * Math.PI * 2;
          bot.gx = this.rng() < 0.5 ? 1 : 0;
        }
        this.send(bot, p, bot.gx, 0, bot.yaw, false, bot.yaw);
        continue;
      }
      if (m.phase !== 'battle') continue;
      // On the bus: jump once it passes close to where the team means to land.
      if (p.inBus) {
        const t = p.dropTarget ?? { x: 0, z: 0 };
        const bp = m.busPos();
        const dt = Math.hypot(bp.x - t.x, bp.z - t.z);
        // Jump when close, or once the bus starts heading away from the spot.
        if (dt < 90 + this.rng() * 30 || (bot.busD !== undefined && dt > bot.busD + 15) || m.busProgress() > 0.85) {
          bot.jump = true;
          // Too far to glide there: pick land below instead, toward the middle of the island.
          if (dt > 170) p.dropTarget = { x: bp.x * 0.6 + this.rng() * 120 - 60, z: bp.z * 0.6 + this.rng() * 120 - 60 };
        }
        bot.busD = Math.min(bot.busD ?? Infinity, dt);
        this.send(bot, p, 0, 0, 0, false, 0);
        continue;
      }
      // Skydiving: steer for the landing spot.
      if (p.state.dive > 0) {
        const t = p.dropTarget ?? { x: p.state.x, z: p.state.z };
        const dx = t.x - p.state.x, dz = t.z - p.state.z;
        const yaw = Math.atan2(-dx, -dz);
        this.send(bot, p, Math.hypot(dx, dz) > 6 ? 1 : 0, 0, yaw, false, yaw);
        continue;
      }
      if (m.time >= bot.thinkAt) {
        bot.thinkAt = m.time + 0.18 + this.rng() * 0.08;
        this.think(bot, p);
      }
      this.act(bot, p);
    }
  }

  // ------------------------------------------------------------------ decisions

  private think(bot: Bot, p: MatchPlayer): void {
    const m = this.match;
    const s = p.state;
    const hp = p.health + p.shield;
    if (hp < bot.lastHp - 0.5) {
      bot.hurtAt = m.time;
      bot.attacker = p.lastAttacker;
    }
    bot.lastHp = hp;

    // Stuck? Check progress once a second while trying to move.
    if (m.time >= bot.checkAt) {
      const moved = Math.hypot(s.x - bot.lastX, s.z - bot.lastZ);
      const wants = bot.goal !== 'heal' && bot.goal !== 'harvest' && bot.goal !== 'fight' && bot.goal !== 'revive' && Math.hypot(bot.gx - s.x, bot.gz - s.z) > 2;
      bot.stuck = wants && moved < 0.8 ? bot.stuck + 1 : 0;
      bot.jump = bot.stuck > 0;
      bot.lastX = s.x;
      bot.lastZ = s.z;
      bot.checkAt = m.time + 1;
      if (bot.stuck >= 2) {
        // Probably a wall: pickaxe it (player-built pieces and building walls both break).
        m.requestEquip(p.id, -1);
        m.requestSwing(p.id, this.aimAt(p, s.x - Math.sin(bot.yaw) * 2, s.y + 1.2, s.z - Math.cos(bot.yaw) * 2, 0));
      }
      if (bot.stuck >= 4) {
        bot.stuck = 0;
        bot.skip.add(bot.pickupId);
        this.roam(bot, p);
      }
    }

    // 0. Knocked: crawl toward the nearest standing teammate (away from danger).
    if (p.downed) {
      const mate = this.nearestMate(p, false);
      bot.goal = 'crawl';
      bot.target = null;
      if (mate) {
        bot.gx = mate.state.x;
        bot.gz = mate.state.z;
      }
      return;
    }

    // Boxed up and healing: stay in the box until healed or the box time runs out.
    if (m.time < bot.boxUntil && this.heal(bot, p, true)) return;

    // 1. Enemies.
    const enemy = this.findEnemy(bot, p);
    // Low and under fire with materials and something to heal with: wall up and heal.
    if (enemy && p.health + p.shield < 45 && m.time - bot.hurtAt < 2 && p.materials.wood >= BUILD.cost * 4 && this.healSlot(p) >= 0 && this.rng() < 0.4 + bot.skill * 0.5) {
      this.boxUp(p);
      bot.boxUntil = m.time + 7;
      bot.goal = 'heal';
      return;
    }
    // A knocked teammate nearby and no enemy close: go and pick them up.
    if (!enemy || Math.hypot(enemy.state.x - s.x, enemy.state.z - s.z) > 25) {
      const down = this.nearestMate(p, true);
      if (down && Math.hypot(down.state.x - s.x, down.state.z - s.z) < 45) {
        bot.goal = 'revive';
        bot.gx = down.state.x;
        bot.gz = down.state.z;
        if (Math.hypot(down.state.x - s.x, down.state.y - s.y, down.state.z - s.z) < 2) m.requestInteract(p.id);
        return;
      }
    }
    if (enemy) {
      bot.seenX = enemy.state.x; bot.seenZ = enemy.state.z; bot.seenAt = m.time;
      if (bot.target !== enemy.id) {
        bot.target = enemy.id;
        bot.engagedAt = 0;
        bot.shootAfter = m.time + 0.45 + (1 - bot.skill) * 0.9;
      }
      const ed = Math.hypot(enemy.state.x - s.x, enemy.state.z - s.z);
      const enemyArmed = enemy.slots.some((it) => it && isWeapon(it.id));
      // Unarmed: only brawl with someone else who is unarmed; otherwise keep looking for a gun.
      if (this.bestWeapon(p, ed) >= 0 || (ed < 6 && !enemyArmed)) {
        bot.goal = 'fight';
        bot.gx = enemy.state.x;
        bot.gz = enemy.state.z;
        return;
      }
    } else bot.target = null;

    // 1b. Lost sight of someone and ready to fight: chase where they were last seen.
    if (!enemy && this.ready(p) && m.time - bot.seenAt < 8 && Math.hypot(bot.seenX - s.x, bot.seenZ - s.z) > 3) {
      bot.goal = 'investigate';
      bot.gx = bot.seenX;
      bot.gz = bot.seenZ;
      return;
    }

    // 2. Storm: get inside the next circle in good time.
    const st = m.stormState();
    const safe = st.stage === 'shrink' || st.remaining < 25 ? st.next : st.current;
    const dSafe = Math.hypot(s.x - safe.x, s.z - safe.z);
    if (dSafe > safe.r - 6) {
      bot.goal = 'storm';
      const k = Math.max(0, safe.r * 0.5) / Math.max(dSafe, 1);
      bot.gx = safe.x + (s.x - safe.x) * k;
      bot.gz = safe.z + (s.z - safe.z) * k;
      return;
    }

    // 3. Heal when safe and hurt.
    if ((p.health < 60 || p.shield < 50) && m.time - bot.hurtAt > 3 && this.heal(bot, p, false)) return;
    if (bot.goal === 'heal' && p.useUntil > m.time) return;

    // 3b. Reload anything half-empty while nobody is around.
    if (!p.reloadUntil && !p.useUntil) {
      const slot = p.slots.findIndex((it) => it && isWeapon(it.id) && it.mag < WEAPONS[it.id].magazine * 0.6 && p.ammo[WEAPONS[it.id].ammo] > 0);
      if (slot >= 0) {
        if (p.selected !== slot) m.requestEquip(p.id, slot);
        else m.requestReload(p.id);
      }
    }

    // 3c. Heard shooting nearby: go and have a look (better armed bots are bolder).
    const heard = this.heardShots(p);
    if (heard && p.slots.some((it) => it && isWeapon(it.id)) && (this.ready(p) || bot.goal !== 'loot' || this.rng() < bot.skill * 0.5)) {
      bot.goal = 'investigate';
      bot.gx = heard.state.x;
      bot.gz = heard.state.z;
      return;
    }

    // 4. Chests nearby are worth a detour (better guns, plus materials).
    const chest = this.findChest(bot, p);
    if (chest && this.lootTooLong(bot, -1 - chest.id)) bot.skip.add(-1 - chest.id);
    else if (chest) {
      bot.goal = 'loot';
      bot.gx = chest.x;
      bot.gz = chest.z;
      if (Math.hypot(chest.x - s.x, chest.z - s.z) < 1.9 && Math.abs(chest.y - s.y) < 2) {
        m.requestInteract(p.id);
        bot.skip.add(-1 - chest.id);
      }
      return;
    }

    // 4b. Loot: weapons first, then anything with a free slot.
    const free = p.slots.some((it) => !it);
    const weapons = p.slots.filter((it) => it && isWeapon(it.id)).length;
    if (free) {
      const pk = this.findPickup(bot, p, weapons === 0 ? 90 : 45, weapons < 2);
      if (pk && this.lootTooLong(bot, pk.id)) bot.skip.add(pk.id);
      else if (pk) {
        bot.goal = 'loot';
        bot.pickupId = pk.id;
        bot.gx = pk.x;
        bot.gz = pk.z;
        if (Math.hypot(pk.x - s.x, pk.z - s.z) < PICKUP_RANGE - 0.4 && Math.abs(pk.y - s.y) < 2) {
          if (m.requestInteract(p.id)) bot.skip.add(pk.id);
        }
        return;
      }
    }

    // 5. Materials for building fights: chop a nearby tree.
    if (p.materials.wood < 150) {
      const ti = this.findTree(bot, p);
      if (ti >= 0) {
        const t = m.map.trees[ti];
        bot.goal = 'harvest';
        bot.treeIndex = ti;
        bot.gx = t.x;
        bot.gz = t.z;
        if (Math.hypot(t.x - s.x, t.z - s.z) < 1.9) {
          if (p.selected !== -1) m.requestEquip(p.id, -1);
          // A swing either lands (tree takes damage) or is too early; both are fine.
          m.requestSwing(p.id, this.aimAt(p, t.x, s.y + 1.1, t.z, 0));
          if (m.resources.kindOf(this.treePart(ti)) === null) bot.treeIndex = -1;
        }
        return;
      }
    }

    // 6. Stay with the team: follow the first teammate if wandering off.
    const lead = this.teamLead(p);
    if (lead && lead !== p && Math.hypot(lead.state.x - s.x, lead.state.z - s.z) > 22) {
      bot.goal = 'roam';
      bot.gx = lead.state.x + (this.rng() - 0.5) * 8;
      bot.gz = lead.state.z + (this.rng() - 0.5) * 8;
      return;
    }

    // 7. Roam somewhere new.
    if (bot.goal !== 'roam' || Math.hypot(bot.gx - s.x, bot.gz - s.z) < 4) this.roam(bot, p);
  }

  /** Slot of something that would heal us now, or -1. */
  private healSlot(p: MatchPlayer): number {
    return p.slots.findIndex((it) => it && isConsumable(it.id) && (
      (CONSUMABLES[it.id].shield > 0 && p.shield < 100) || (CONSUMABLES[it.id].heal > 0 && p.health < CONSUMABLES[it.id].healCap)));
  }

  /** Use a heal if there is one. Returns false if there's nothing to use. */
  private heal(bot: Bot, p: MatchPlayer, boxed: boolean): boolean {
    const m = this.match;
    const slot = this.healSlot(p);
    if (slot < 0) {
      if (boxed) bot.boxUntil = 0;
      return false;
    }
    bot.goal = 'heal';
    if (p.selected !== slot) m.requestEquip(p.id, slot);
    else if (p.useUntil === 0) m.requestFire(p.id, this.aimAt(p, p.state.x, p.state.y + 1, p.state.z - 1, 0));
    return true;
  }

  /** Four walls around us (whatever fits). */
  private boxUp(p: MatchPlayer): void {
    const m = this.match;
    const s = p.state;
    for (let k = 0; k < 4; k++) {
      const yaw = k * (Math.PI / 2);
      const spec = chooseBuildTarget('wall', s, yaw, 0, 0, PLAYER.radius, (x, z) => m.world.terrain.heightAt(x, z),
        (key) => m.build.pieceInSlot(key) !== undefined);
      // Bypass the placement cooldown: the server still checks materials, reach and overlap.
      p.nextPlaceAt = 0;
      m.requestBuild(p.id, { spec, material: p.materials.stone >= BUILD.cost ? 'stone' : 'wood' });
    }
  }

  /** Nearest teammate: standing (downed=false) or knocked (downed=true). */
  private nearestMate(p: MatchPlayer, downed: boolean): MatchPlayer | null {
    let best: MatchPlayer | null = null;
    let bestD = Infinity;
    for (const o of this.match.players.values()) {
      if (o === p || !o.alive || o.team !== p.team || o.downed !== downed) continue;
      const d = Math.hypot(o.state.x - p.state.x, o.state.z - p.state.z);
      if (d < bestD) { best = o; bestD = d; }
    }
    return best;
  }

  /** The team's lead (first standing member, human players first): others keep near them. */
  private teamLead(p: MatchPlayer): MatchPlayer | null {
    let best: MatchPlayer | null = null;
    for (const o of this.match.players.values()) {
      if (!o.alive || o.downed || o.team !== p.team) continue;
      if (!best || (best.isBot && !o.isBot) || (best.isBot === o.isBot && o.num < best.num)) best = o;
    }
    return best;
  }

  /** An enemy who fired in the last moment within earshot (no line of sight needed). */
  private heardShots(p: MatchPlayer): MatchPlayer | null {
    const m = this.match;
    let best: MatchPlayer | null = null;
    let bestD = 85;
    for (const o of m.players.values()) {
      if (!o.alive || o.team === p.team || o.nextFireAt < m.time - 0.4) continue;
      const d = Math.hypot(o.state.x - p.state.x, o.state.z - p.state.z);
      if (d < bestD) { best = o; bestD = d; }
    }
    return best;
  }

  /** Where to go when there's nothing better: a named place or a random spot inside the safe zone. */
  private roam(bot: Bot, p: MatchPlayer): void {
    const m = this.match;
    const st = m.stormState();
    const c = st.stage === 'wait' && st.phase > 0 ? st.next : st.current;
    for (let tries = 0; tries < 12; tries++) {
      let x: number, z: number;
      if (this.rng() < 0.5 && m.map.locations.length) {
        const l = m.map.locations[Math.floor(this.rng() * m.map.locations.length)];
        x = l.x + (this.rng() - 0.5) * 30;
        z = l.z + (this.rng() - 0.5) * 30;
      } else {
        const a = this.rng() * Math.PI * 2;
        const r = Math.sqrt(this.rng()) * c.r * 0.85;
        x = c.x + Math.cos(a) * r;
        z = c.z + Math.sin(a) * r;
      }
      if (Math.hypot(x - c.x, z - c.z) > c.r * 0.9) continue;
      if (m.world.terrain.heightAt(x, z) < WATER_LEVEL + 0.5) continue;
      bot.gx = x;
      bot.gz = z;
      bot.goal = 'roam';
      return;
    }
    bot.gx = c.x;
    bot.gz = c.z;
    bot.goal = 'roam';
    void p;
  }

  private findEnemy(bot: Bot, p: MatchPlayer): MatchPlayer | null {
    const s = p.state;
    let best: MatchPlayer | null = null;
    // How far bots notice people (they don't see across the whole island).
    let bestD = (this.ready(p) ? 85 : 55) + bot.skill * 25;
    // What teammates are shooting at (focus fire).
    const focus = new Set<string>();
    for (const b of this.bots.values()) if (b !== bot && b.target && this.match.players.get(b.id)?.team === p.team) focus.add(b.target);
    for (const o of this.match.players.values()) {
      if (!o.alive || o.team === p.team || o.id === p.id) continue;
      const d = Math.hypot(o.state.x - s.x, o.state.y - s.y, o.state.z - s.z);
      // Keep the current target a little longer than a new one (no flip-flopping); help
      // teammates; knocked enemies matter less than ones still shooting back; whoever
      // just hurt us matters most.
      let dd = o.id === bot.target ? d * 0.7 : d;
      if (focus.has(o.id)) dd *= 0.8;
      if (o.downed) dd *= 1.6;
      if (o.id === bot.attacker && this.match.time - bot.hurtAt < 3) dd *= 0.6;
      if (dd >= bestD) continue;
      if (!this.canSee(p, o, d)) continue;
      best = o;
      bestD = dd;
    }
    return best;
  }

  /** True once the same loot has been chased for 12 s (unreachable: upstairs, walled in...). */
  private lootTooLong(bot: Bot, key: number): boolean {
    if (bot.lootKey !== key) {
      bot.lootKey = key;
      bot.lootSince = this.match.time;
      return false;
    }
    return this.match.time - bot.lootSince > 12;
  }

  /** Has a loaded gun (or ammo for it) and is in decent shape: up for a fight. */
  private ready(p: MatchPlayer): boolean {
    return p.health + p.shield >= 60 && p.slots.some((it) => it && isWeapon(it.id) && (it.mag > 0 || p.ammo[WEAPONS[it.id].ammo] > 0));
  }

  private canSee(p: MatchPlayer, o: MatchPlayer, d: number): boolean {
    const s = p.state;
    const ex = s.x, ey = s.y + PLAYER.eyeHeight, ez = s.z;
    const tx = o.state.x - ex, ty = o.state.y + 1.2 - ey, tz = o.state.z - ez;
    const hit = raycastWorld(this.match.world, ex, ey, ez, tx / d, ty / d, tz / d, d);
    return !hit || hit.distance > d - 0.6;
  }

  private findPickup(bot: Bot, p: MatchPlayer, range: number, wantWeapon: boolean) {
    const s = p.state;
    let best = null;
    let bestScore = Infinity;
    for (const pk of this.match.pickups.values()) {
      const loot = pk.loot;
      if (!('item' in loot) || bot.skip.has(pk.id)) continue;
      const d = Math.hypot(pk.x - s.x, pk.z - s.z) + Math.abs(pk.y - s.y) * 8;
      if (d > range) continue;
      const weapon = isWeapon(loot.item);
      if (weapon && p.slots.some((it) => it?.id === loot.item)) continue; // already has one
      const score = d * (weapon && wantWeapon ? 0.5 : 1);
      if (score < bestScore) {
        bestScore = score;
        best = pk;
      }
    }
    return best;
  }

  /** Nearest closed chest worth walking to. */
  private findChest(bot: Bot, p: MatchPlayer) {
    const s = p.state;
    let best = null;
    let bestD = p.slots.some((it) => it && isWeapon(it.id)) ? 30 : 50;
    for (const c of this.match.chests.values()) {
      if (c.open || bot.skip.has(-1 - c.id)) continue;
      const d = Math.hypot(c.x - s.x, c.z - s.z) + Math.abs(c.y - s.y) * 8;
      if (d < bestD) { best = c; bestD = d; }
    }
    return best;
  }

  private treePart(i: number): number {
    return this.match.map.firstTreePart + i;
  }

  private findTree(bot: Bot, p: MatchPlayer): number {
    const m = this.match;
    if (bot.treeIndex >= 0 && m.resources.kindOf(this.treePart(bot.treeIndex)) !== null) return bot.treeIndex;
    const s = p.state;
    let best = -1;
    let bestD = 30;
    m.map.trees.forEach((t, i) => {
      const d = Math.abs(t.x - s.x) + Math.abs(t.z - s.z);
      if (d < bestD && m.resources.kindOf(this.treePart(i)) !== null) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  /** Best weapon slot for a distance (with ammo), or -1. */
  private bestWeapon(p: MatchPlayer, dist: number): number {
    let best = -1;
    let bestScore = -Infinity;
    p.slots.forEach((it, i) => {
      if (!it || !isWeapon(it.id)) return;
      const w = WEAPONS[it.id];
      if (it.mag <= 0 && p.ammo[w.ammo] <= 0) return;
      const score = fit(it.id, dist) + (it.mag > 0 ? 0.3 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    return best;
  }

  // ------------------------------------------------------------------ every tick

  private act(bot: Bot, p: MatchPlayer): void {
    const m = this.match;
    const s = p.state;
    let fwd = 1, right = 0, sprint = true;
    let moveYaw = Math.atan2(-(bot.gx - s.x), -(bot.gz - s.z));
    let facing = moveYaw;
    const dGoal = Math.hypot(bot.gx - s.x, bot.gz - s.z);

    if (bot.goal === 'fight' && bot.target) {
      const t = m.players.get(bot.target);
      if (!t || !t.alive) {
        bot.target = null;
        bot.goal = 'roam';
      } else {
        const tx = t.state.x, tz = t.state.z;
        const d = Math.hypot(tx - s.x, tz - s.z);
        const aimYaw = Math.atan2(-(tx - s.x), -(tz - s.z));
        facing = aimYaw;
        moveYaw = aimYaw;
        sprint = false;
        // Strafe, and keep the right distance for the weapon in hand.
        if (m.time >= bot.strafeUntil) {
          bot.strafe = this.rng() < 0.5 ? -1 : 1;
          bot.strafeUntil = m.time + 0.6 + this.rng() * 1.4;
        }
        right = bot.strafe;
        // Better players hop while fighting up close.
        if (d < 10 && this.rng() < 0.004 * bot.skill) bot.jump = true;
        const slot = this.bestWeapon(p, d);
        const held = slot >= 0 ? p.slots[slot]!.id as WeaponId : null;
        const ideal = held === 'shotgun' || held === 'tactical' ? 4 : held === 'smg' ? 9 : held === 'sniper' ? 45 : held === 'dmr' ? 32 : held ? 18 : 1.5;
        fwd = d > ideal + 4 ? 1 : d < ideal - 3 ? -0.7 : 0;

        // Long range: crouch and stand still for steadier shots (good players).
        bot.crouch = d > 30 && bot.skill > 0.6 && held !== 'shotgun' && held !== 'tactical';
        if (bot.crouch) { right = 0; fwd = 0; }
        if (slot >= 0) {
          const w = p.slots[slot]!;
          if (p.selected !== slot) m.requestEquip(p.id, slot);
          else if (w.mag <= 0) {
            // Empty: swap to another loaded gun rather than reload in the open.
            const other = p.slots.findIndex((it, i) => i !== slot && it && isWeapon(it.id) && it.mag > 0);
            if (other >= 0) m.requestEquip(p.id, other);
          } else if (m.time >= bot.shootAfter) {
            // Rifles tap in bursts at range rather than spraying.
            const burstOff = (held === 'ar' || held === 'lmg') && d > 35 && (m.time % 0.9) > 0.5;
            if (!burstOff) this.shoot(bot, p, t, d);
          }
        } else if (d < 2.5) {
          // No gun: pickaxe it out.
          if (p.selected !== -1) m.requestEquip(p.id, -1);
          m.requestSwing(p.id, this.aimAt(p, tx, t.state.y + 1.2, tz, 0));
        }
        this.maybeBuild(bot, p, t);
      }
    } else if (bot.goal === 'heal' || (bot.goal === 'harvest' && dGoal < 1.9) || (bot.goal === 'revive' && dGoal < 1.6)) {
      fwd = 0;
    } else if (dGoal < 1.2) {
      fwd = 0;
    }
    // Out of the storm fast; otherwise sprint only when far.
    if (bot.goal !== 'storm' && bot.goal !== 'fight') sprint = dGoal > 15 || bot.goal === 'revive';
    if (bot.goal !== 'fight') bot.crouch = false;
    bot.yaw = moveYaw;
    this.send(bot, p, fwd, right, moveYaw, sprint, facing);
  }

  private shoot(bot: Bot, p: MatchPlayer, t: MatchPlayer, d: number): void {
    // Aim at the chest with an error that grows with distance and shrinks with skill, and
    // tightens the longer it has been tracking this target (first shots miss more).
    if (bot.engagedAt === 0 || this.match.time - bot.engagedAt > 6) bot.engagedAt = this.match.time;
    const settle = Math.max(0.45, 1.3 - (this.match.time - bot.engagedAt) * 0.45);
    const err = (0.011 + (1 - bot.skill) * 0.04) * (1 + d / 80) * settle * (bot.crouch ? 0.7 : 1);
    // Better bots go for the head more often.
    const head = this.rng() < (bot.skill > 0.6 ? 0.15 + (bot.skill - 0.6) * 0.9 : 0.05);
    const ty = t.state.y + (t.state.crouching ? 0.8 : head ? 1.6 : 1.2);
    // Lead a moving target a little (as a player tracking them would).
    const lead = 0.06 + bot.skill * 0.06;
    const r = this.aimAt(p, t.state.x + t.state.vx * lead, ty, t.state.z + t.state.vz * lead, err);
    this.match.requestFire(p.id, r, 0);
  }

  /** Under fire with materials: throw up a wall (or a ramp at someone above) between us. */
  private maybeBuild(bot: Bot, p: MatchPlayer, t: MatchPlayer): void {
    const m = this.match;
    if (m.time < bot.nextBuildAt) return;
    const mat = p.materials.wood >= BUILD.cost ? 'wood' : p.materials.stone >= BUILD.cost ? 'stone' : p.materials.metal >= BUILD.cost ? 'metal' : null;
    if (!mat) return;
    const hurt = m.time - bot.hurtAt < 1.2;
    const s = p.state;
    const d = Math.hypot(t.state.x - s.x, t.state.z - s.z);
    const above = t.state.y > s.y + 2.5;
    // Build when shot at, to take height on someone above, or now and then mid-fight for cover.
    if (!hurt && !above && this.rng() > 0.15 * bot.skill) return;
    bot.nextBuildAt = m.time + 0.7 + (1 - bot.skill) * 1.6;
    if (this.rng() > 0.45 + bot.skill * 0.5) return;
    const yaw = Math.atan2(-(t.state.x - s.x), -(t.state.z - s.z));
    // Ramp toward someone above or at mid range (take height); otherwise a wall, and a
    // ramp behind it sometimes, the classic wall-and-ramp.
    const type = above || (d > 12 && d < 40 && this.rng() < 0.35) ? 'ramp' : 'wall';
    const place = (kind: 'wall' | 'ramp') => {
      const spec = chooseBuildTarget(kind, s, yaw, 0, 0, PLAYER.radius, (x, z) => m.world.terrain.heightAt(x, z),
        (key) => m.build.pieceInSlot(key) !== undefined);
      p.nextPlaceAt = 0;
      m.requestBuild(p.id, { spec, material: mat });
    };
    place(type);
    if (type === 'wall' && bot.skill > 0.55 && this.rng() < 0.5) place('ramp');
  }

  /** A ray from the bot's eye toward a point, with random angular error. */
  private aimAt(p: MatchPlayer, x: number, y: number, z: number, err: number): AimRay {
    const s = p.state;
    const ox = s.x, oy = s.y + PLAYER.eyeHeight, oz = s.z;
    let dx = x - ox, dy = y - oy, dz = z - oz;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx = dx / len + (this.rng() - 0.5) * 2 * err;
    dy = dy / len + (this.rng() - 0.5) * 2 * err;
    dz = dz / len + (this.rng() - 0.5) * 2 * err;
    return { ox, oy, oz, dx, dy, dz };
  }

  private send(bot: Bot, p: MatchPlayer, forward: number, right: number, yaw: number, sprint: boolean, facing: number): void {
    const jump = bot.jump;
    bot.jump = false;
    const frame = packInput(++bot.seq, { forward, right, yaw, jump, sprint, crouch: bot.crouch }, facing);
    this.match.queueInputs(p.id, [frame]);
  }
}

/** How well a weapon suits a distance (higher is better). */
function fit(id: WeaponId, d: number): number {
  switch (id) {
    case 'shotgun': return d < 8 ? 3 : d < 14 ? 1 : -1;
    case 'smg': return d < 15 ? 2.2 : d < 25 ? 1 : 0;
    case 'ar': return d < 50 ? 2 : 1.2;
    case 'sniper': return d > 35 ? 3 : d > 15 ? 0.8 : -1;
    case 'tactical': return d < 7 ? 2.8 : d < 13 ? 1.2 : -1;
    case 'lmg': return d < 40 ? 2.1 : 1.3;
    case 'handcannon': return d < 45 ? 2 : 1.1;
    case 'dmr': return d > 30 ? 2.6 : d > 12 ? 1.5 : 0.3;
    case 'pistol': return d < 25 ? 1 : 0.4;
  }
}
