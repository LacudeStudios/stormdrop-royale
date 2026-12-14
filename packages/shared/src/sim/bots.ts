import { PLAYER, WATER_LEVEL } from '../constants.ts';
import { BUILD, chooseBuildTarget } from '../building/pieces.ts';
import { raycastWorld } from '../physics/raycast.ts';
import { CONSUMABLES, PICKUP_RANGE, WEAPONS, isConsumable, isWeapon, type WeaponId } from '../combat/items.ts';
import { packInput, type AimRay } from '../net/protocol.ts';
import { Rng } from '../math/rng.ts';
import type { Match, MatchPlayer } from './Match.ts';

/**
 * Server-side bots. Each bot is an ordinary match player: it moves by sending the same
 * input frames a browser would, and fires, builds, harvests and loots through the same
 * request methods, so every rule (speed, fire rate, reach, materials, storm) applies to
 * bots exactly as it does to people. Nothing here touches match state directly.
 *
 * Decisions run about 5 times a second per bot (staggered); movement frames every tick.
 */

const BOT_NAMES = [
  'Vortexa', 'NovaKnight', 'PixelPanda', 'Brickfall', 'Zephyr_27', 'GlitchRunner', 'TideBreaker', 'Ember', 'Quillshot',
  'MossyMaverick', 'Sunspire_Sam', 'CrateHunter', 'Driftwood', 'Kestrel', 'RampRat', 'Orbitz', 'Lumen', 'NightOwl88',
  'Cobalt', 'Rookie_Ray', 'SaltyScout', 'Frostbyte', 'Wildcard', 'Bramble', 'Juniper', 'Hexa', 'Quasar_Q', 'Ironclad',
  'Marigold', 'Rustbucket', 'Pebbles', 'Nimbus', 'Tango', 'Sprocket', 'Wren', 'Boulder', 'Flicker', 'Captain_Kelp',
  'Static', 'Cinder', 'Maple', 'Talon', 'Jetsam', 'Clover', 'Ridge', 'Pip', 'Lynx', 'Saber', 'Comet', 'Dusk',
];

type Goal = 'roam' | 'loot' | 'storm' | 'fight' | 'harvest' | 'heal';

interface Bot {
  id: string;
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
    const name = BOT_NAMES[n % BOT_NAMES.length] + (n >= BOT_NAMES.length ? String(Math.floor(n / BOT_NAMES.length) + 1) : '');
    const p = this.match.addPlayer(id, name, { bot: true, team });
    this.bots.set(id, {
      id, seq: 0, skill: 0.35 + this.rng() * 0.65, goal: 'roam', gx: p.state.x, gz: p.state.z, pickupId: -1, skip: new Set(),
      treeIndex: -1, target: null, shootAfter: 0, thinkAt: this.rng() * 0.2, strafe: 1, strafeUntil: 0,
      checkAt: 1, lastX: p.state.x, lastZ: p.state.z, stuck: 0, jump: false, lastHp: 100, hurtAt: -10, attacker: null,
      nextBuildAt: 0, yaw: this.rng() * Math.PI * 2,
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
      const wants = bot.goal !== 'heal' && bot.goal !== 'harvest' && Math.hypot(bot.gx - s.x, bot.gz - s.z) > 2;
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

    // 1. Enemies.
    const enemy = this.findEnemy(bot, p);
    if (enemy) {
      if (bot.target !== enemy.id) {
        bot.target = enemy.id;
        bot.shootAfter = m.time + 0.45 + (1 - bot.skill) * 0.9;
      }
      if (this.bestWeapon(p, Math.hypot(enemy.state.x - s.x, enemy.state.z - s.z)) >= 0 || Math.hypot(enemy.state.x - s.x, enemy.state.z - s.z) < 6) {
        bot.goal = 'fight';
        bot.gx = enemy.state.x;
        bot.gz = enemy.state.z;
        return;
      }
    } else bot.target = null;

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
    if (p.health < 60 || p.shield < 50) {
      const slot = p.slots.findIndex((it) => it && isConsumable(it.id) && (
        (CONSUMABLES[it.id].shield > 0 && p.shield < 100) || (CONSUMABLES[it.id].heal > 0 && p.health < CONSUMABLES[it.id].healCap)));
      if (slot >= 0 && m.time - bot.hurtAt > 3) {
        bot.goal = 'heal';
        if (p.selected !== slot) m.requestEquip(p.id, slot);
        else if (p.useUntil === 0) m.requestFire(p.id, this.aimAt(p, s.x, s.y + 1, s.z - 1, 0));
        return;
      }
    }
    if (bot.goal === 'heal' && p.useUntil > m.time) return;

    // 4. Loot: weapons first, then anything with a free slot.
    const free = p.slots.some((it) => !it);
    const weapons = p.slots.filter((it) => it && isWeapon(it.id)).length;
    if (free) {
      const pk = this.findPickup(bot, p, weapons === 0 ? 90 : 45, weapons < 2);
      if (pk) {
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
    if (p.materials.wood < 80) {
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

    // 6. Roam somewhere new.
    if (bot.goal !== 'roam' || Math.hypot(bot.gx - s.x, bot.gz - s.z) < 4) this.roam(bot, p);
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
    let bestD = 55;
    for (const o of this.match.players.values()) {
      if (!o.alive || o.team === p.team || o.id === p.id) continue;
      const d = Math.hypot(o.state.x - s.x, o.state.y - s.y, o.state.z - s.z);
      // Keep the current target a little longer than a new one (no flip-flopping).
      const dd = o.id === bot.target ? d * 0.7 : d;
      if (dd >= bestD) continue;
      if (!this.canSee(p, o, d)) continue;
      best = o;
      bestD = dd;
    }
    return best;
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
      const d = Math.hypot(pk.x - s.x, pk.z - s.z) + Math.abs(pk.y - s.y) * 2;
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
        const slot = this.bestWeapon(p, d);
        const held = slot >= 0 ? p.slots[slot]!.id as WeaponId : null;
        const ideal = held === 'shotgun' ? 4 : held === 'smg' ? 9 : held === 'sniper' ? 45 : held ? 20 : 1.5;
        fwd = d > ideal + 4 ? 1 : d < ideal - 3 ? -0.7 : 0;

        if (slot >= 0) {
          if (p.selected !== slot) m.requestEquip(p.id, slot);
          else if (m.time >= bot.shootAfter) this.shoot(bot, p, t, d);
        } else if (d < 2.5) {
          // No gun: pickaxe it out.
          if (p.selected !== -1) m.requestEquip(p.id, -1);
          m.requestSwing(p.id, this.aimAt(p, tx, t.state.y + 1.2, tz, 0));
        }
        this.maybeBuild(bot, p, t);
      }
    } else if (bot.goal === 'heal' || (bot.goal === 'harvest' && dGoal < 1.9)) {
      fwd = 0;
    } else if (dGoal < 1.2) {
      fwd = 0;
    }
    // Out of the storm fast; otherwise sprint only when far.
    if (bot.goal !== 'storm' && bot.goal !== 'fight') sprint = dGoal > 15;
    bot.yaw = moveYaw;
    this.send(bot, p, fwd, right, moveYaw, sprint, facing);
  }

  private shoot(bot: Bot, p: MatchPlayer, t: MatchPlayer, d: number): void {
    // Aim at the chest with an error that grows with distance and shrinks with skill.
    const err = (0.022 + (1 - bot.skill) * 0.07) * (1 + d / 50);
    const ty = t.state.y + (t.state.crouching ? 0.8 : 1.2);
    const r = this.aimAt(p, t.state.x, ty, t.state.z, err);
    this.match.requestFire(p.id, r, 0);
  }

  /** Under fire with materials: throw up a wall (or a ramp at someone above) between us. */
  private maybeBuild(bot: Bot, p: MatchPlayer, t: MatchPlayer): void {
    const m = this.match;
    if (m.time < bot.nextBuildAt || m.time - bot.hurtAt > 0.6) return;
    if (p.materials.wood < BUILD.cost) return;
    bot.nextBuildAt = m.time + 1.5 + (1 - bot.skill) * 3;
    if (this.rng() > 0.35 + bot.skill * 0.5) return;
    const s = p.state;
    const yaw = Math.atan2(-(t.state.x - s.x), -(t.state.z - s.z));
    const type = t.state.y > s.y + 2.5 ? 'ramp' : 'wall';
    const spec = chooseBuildTarget(type, s, yaw, 0, 0, PLAYER.radius, (x, z) => m.world.terrain.heightAt(x, z),
      (key) => m.build.pieceInSlot(key) !== undefined);
    m.requestBuild(p.id, { spec, material: 'wood' });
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
    const frame = packInput(++bot.seq, { forward, right, yaw, jump, sprint, crouch: false }, facing);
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
    case 'pistol': return d < 25 ? 1 : 0.4;
  }
}
