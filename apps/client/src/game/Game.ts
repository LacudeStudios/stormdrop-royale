import { SunFx } from './world/sunFx.ts';
import { DOWNED, downedInput, isWeapon } from '@stormdrop/shared';
import { renderPortraits } from './Portraits.ts';
import type { Cosmetic } from '@stormdrop/shared';
import * as THREE from 'three';
import { sound } from './audio/Sound.ts';
import {
  BuildSystem, emptyMaterials, ResourceNodes,
  createCharacter, createGameMap, findSafeSpot, groundBelow, locationAt, packInput, SIM_DT, stepCharacter,
  type CharacterState, type CollisionWorld, type GameMap, type MoveInput, type MovementMode, type SelfUpdate,
  decodeLook, encodeLook, randomLook,
} from '@stormdrop/shared';
import { NetSession, type NetStatus } from '../net/NetSession.ts';
import { RemotePlayers } from '../net/RemotePlayers.ts';
import type { FeedMessage, MatchResultMessage, RewardsMessage } from '../net/NetSession.ts';
import { CombatController, type CombatHud } from './combat/CombatController.ts';
import { Effects } from './combat/Effects.ts';
import { PickupView } from './combat/PickupView.ts';
import { BusView, setGliderModel } from './combat/BusView.ts';
import { StormView, type StormInfo } from './combat/StormView.ts';
import { CharacterModel } from './CharacterModel.ts';
import { Input } from './Input.ts';
import { qualitySettings, type QualityLevel, type QualitySettings } from './quality.ts';
import { ThirdPersonCamera } from './ThirdPersonCamera.ts';
import { loadAssets, type GameAssets } from './assets.ts';
import { World } from './world/index.ts';
import { installAtmosphere } from './world/atmosphere.ts';
import type { PostFX } from './postfx.ts';
import { BuildController, type BuildHud } from './building/BuildController.ts';
import { StructureView } from './building/StructureView.ts';

/** What the React HUD needs, pushed ~10 times a second (not every frame). */
export interface HudSnapshot {
  fps: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  mode: MovementMode;
  speed: number;
  crouchToggled: boolean;
  location: string | null;
  locked: boolean;
  build: BuildHud;
  net: { status: NetStatus; players: number; ping: number };
  /** Online only. */
  match: MatchHud | null;
}

export interface MatchHud {
  phase: string;
  startsIn: number;
  alive: number;
  mode: string;
  storm: StormInfo | null;
  inStorm: boolean;
  /** On the bus: show the jump prompt. */
  inBus: boolean;
  combat: CombatHud;
  feed: (FeedMessage & { at: number; mine: boolean })[];
  /** Name of who we're watching once out. */
  spectating: string | null;
  /** Direction damage came from, radians relative to where we look, and when. */
  hurt: { angle: number; at: number } | null;
  /** "You eliminated X" banner. */
  elimBanner: { name: string; at: number } | null;
  /** Big centre notice, e.g. a supply drop incoming. */
  notice: { text: string; sub: string; at: number } | null;
  result: MatchResultMessage | null;
  /** XP, Bolts and unlocks the server saved to the account (signed-in players). */
  rewards: RewardsMessage | null;
  me: string;
  myTeam: number;
  /** Knocked (team modes): bleed-out health and a teammate's revive progress 0-100. */
  downed: { health: number; revive: number } | null;
  /** A knocked teammate in reach: press E to revive (progress 0-100 once started). */
  revivePrompt: { name: string; revive: number } | null;
  /** Tab: the inventory screen is open (mouse freed, Drop buttons). */
  inventory: boolean;
}

export interface GameOptions {
  quality: QualityLevel;
  onHud: (s: HudSnapshot) => void;
}

/**
 * Owns the renderer, scene and fixed-step simulation loop for a single-player
 * Stage 1 session. Rendering is interpolated between fixed 60 Hz physics steps
 * so movement is smooth at any frame rate and identical to what the server will run.
 */
export class Game {
  readonly map: GameMap;
  readonly world: CollisionWorld;
  readonly input: Input;
  readonly quality: QualitySettings;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly cam: ThirdPersonCamera;
  private readonly sun: THREE.DirectionalLight;
  private readonly sunOffset: THREE.Vector3;
  private readonly worldView: World;
  private character: CharacterModel;
  private readonly characterAssets: GameAssets['characters'];
  private state: CharacterState;
  private prev: CharacterState;
  private accumulator = 0;
  private lastTime = 0;
  private facing = 0;
  private readonly renderPos = new THREE.Vector3();
  private hudTimer = 0;
  private fpsFrames = 0;
  private fpsTime = 0;
  private fps = 0;
  private readonly resizeObserver: ResizeObserver;
  private readonly post: PostFX | null;
  private readonly sunFx: SunFx;
  private shadowTexel = 0;
  private readonly shadowCentre = new THREE.Vector3();
  readonly build: BuildSystem;
  readonly resources: ResourceNodes;
  readonly builder: BuildController;
  private readonly camDir = new THREE.Vector3();
  readonly net: NetSession | null;
  private readonly remotes: RemotePlayers | null = null;
  /** Online: inputs simulated locally but not yet confirmed by the server. */
  private pending: { seq: number; input: MoveInput }[] = [];
  private seq = 0;
  /** Visual-only offset that eases out server corrections instead of snapping. */
  private readonly correction = new THREE.Vector3();
  corrections = 0;
  private readonly combat: CombatController | null = null;
  private readonly effects: Effects | null = null;
  private readonly pickups: PickupView | null = null;
  private readonly storm: StormView | null = null;
  private readonly items: Map<string, THREE.Object3D>;
  private lastReload = 0;
  private feed: MatchHud['feed'] = [];
  private hurt: MatchHud['hurt'] = null;
  private elimBanner: MatchHud['elimBanner'] = null;
  private notice: MatchHud['notice'] = null;
  private result: MatchResultMessage | null = null;
  private rewards: RewardsMessage | null = null;
  private selfEmotes = -1;
  private selfDown = { downed: false, revive: 0, health: 0 };
  /** The lobby lineup: party members standing on the island, camera in front. */
  private showcase: { models: CharacterModel[]; looks: string; centre: THREE.Vector3; yaw: number } | null = null;
  private spectateId: string | null = null;
  private readonly muzzle = new THREE.Vector3();

  /** Create the renderer, download the art and build the island. */
  static async create(
    canvas: HTMLCanvasElement, opts: GameOptions, onProgress: (fraction: number) => void = () => {},
  ): Promise<Game> {
    const q = qualitySettings(opts.quality);
    // Medium/high anti-alias in post (SMAA), so the canvas itself doesn't need MSAA.
    const renderer = new THREE.WebGLRenderer({
      canvas, antialias: q.antialias && !q.postFx, powerPreference: 'high-performance', stencil: false,
    });
    try {
      // Post-processing (AO etc.) is a separate chunk: low quality never downloads it.
      const offline = new URLSearchParams(location.search).has('offline');
      // Connect while the art downloads. No server: single-player practice, clearly labelled.
      const [assets, postModule, net] = await Promise.all([
        loadAssets(renderer, q, onProgress),
        q.postFx ? import('./postfx.ts') : Promise.resolve(null),
        offline ? Promise.resolve(null) : NetSession.acquire(),
      ]);
      return new Game(canvas, opts, renderer, assets, postModule?.PostFX ?? null, net);
    } catch (e) {
      renderer.dispose();
      if (!new URLSearchParams(location.search).has('offline')) NetSession.release();
      throw e;
    }
  }

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly opts: GameOptions,
    private readonly renderer: THREE.WebGLRenderer,
    assets: GameAssets,
    PostFXClass: typeof PostFX | null,
    net: NetSession | null,
  ) {
    this.net = net;
    this.quality = qualitySettings(opts.quality);
    const q = this.quality;

    this.renderer.setPixelRatio(q.pixelRatio);
    this.renderer.shadowMap.enabled = q.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    this.camera = new THREE.PerspectiveCamera(70, 1, 0.1, q.cameraFar);
    this.cam = new ThirdPersonCamera(this.camera);
    // Aerial perspective: distant land fades into the sky's horizon colour.
    // Height fog does the aerial perspective; the linear part only hides the far edge.
    installAtmosphere(assets.sky.sunDirection, { density: 0.00055, falloff: 0.02 });
    this.scene.fog = new THREE.Fog(assets.sky.horizon, q.fogFar * 0.72, q.fogFar);
    this.scene.background = assets.sky.horizon;
    this.scene.environment = assets.sky.environment;
    this.scene.environmentIntensity = assets.sky.environmentScale * 0.5;

    // A little warm bounce light from the ground, which the sky environment lacks.
    this.scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x7a6a4c, 0.6));
    this.sun = new THREE.DirectionalLight(0xfff1d8, 4.4);
    this.sunOffset = assets.sky.sunDirection.clone().multiplyScalar(160);
    if (q.shadows) {
      this.sun.castShadow = true;
      this.sun.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
      const s = this.sun.shadow.camera;
      const r = q.level === 'high' ? 90 : 65;
      this.shadowTexel = (2 * r) / q.shadowMapSize;
      s.left = -r; s.right = r; s.top = r; s.bottom = -r; s.near = 20; s.far = 400;
      this.sun.shadow.bias = -0.0005;
      this.sun.shadow.normalBias = 0.04;
      // Softer penumbra (PCF kernel radius in texels).
      this.sun.shadow.radius = q.level === 'high' ? 2.5 : 1.5;
    }
    this.scene.add(this.sun, this.sun.target);
    // Visible sun disc + halo, and a lens flare on medium and high.
    this.sunFx = new SunFx(assets.sky.sunDirection, q.cameraFar, q.postFx);
    this.scene.add(this.sunFx.group);

    const t0 = performance.now();
    this.map = createGameMap();
    this.world = { terrain: this.map.terrain, grid: this.map.grid };
    this.worldView = new World(this.scene, this.map, assets, q);
    console.info(`[stormdrop] world built in ${(performance.now() - t0).toFixed(0)} ms: ${this.map.parts.length} boxes, ${this.map.trees.length} trees, ${this.map.buildings.length} buildings`);

    // Building and harvesting: shared authoritative logic, run locally until Stage 3.
    this.build = new BuildSystem(this.world, this.map.parts.length);
    this.resources = new ResourceNodes(this.map, this.map.grid);
    const structures = new StructureView(assets, q);
    this.scene.add(structures.group);
    this.builder = new BuildController(this.build, this.resources, this.world, structures, emptyMaterials(), net);
    this.items = assets.items;
    if (net) {
      this.remotes = new RemotePlayers(assets.characters, q.shadows, this.world, assets.items);
      this.bus.setModel(assets.items.get('vehicle_bus'));
      setGliderModel(assets.items.get('vehicle_glider'));
      this.effects = new Effects();
      this.pickups = new PickupView(assets.items, assets.surfaces.wood_siding);
      this.pickups.onSupply = (x, z) => {
        const loc = locationAt(x, z);
        this.notice = { text: 'Supply drop incoming', sub: loc ? `Near ${loc}` : 'Watch the sky', at: performance.now() };
        sound.supply();
      };
      this.storm = new StormView();
      this.combat = new CombatController(net, this.builder, this.effects, this.pickups);
      this.combat.onFire = () => {
        this.character.shoot();
        const h = this.combat?.holding;
        if (h && isWeapon(h)) sound.shot(h);
      };
      this.scene.add(this.remotes.group, this.effects.group, this.pickups.group, this.storm.group, this.bus.group);
    }

    // A random default look; online, the server's pick for us replaces it (see syncLook).
    this.characterAssets = assets.characters;
    this.character = new CharacterModel(assets.characters, randomLook(), q.shadows);
    this.scene.add(this.character.root, this.character.shadow);
    this.builder.onSwing = () => { this.character.swing(); sound.swing(); };

    const sp = this.map.spawn;
    this.state = createCharacter(sp.x, sp.y, sp.z);
    this.prev = { ...this.state };
    // Face the plaza centre at spawn.
    const plaza = this.map.locations[0];
    this.cam.yaw = Math.atan2(-(plaza.x - sp.x), -(plaza.z - sp.z));
    this.facing = this.cam.yaw;

    this.input = new Input(canvas);
    this.input.onLockChange = () => this.pushHud();

    this.post = PostFXClass ? new PostFXClass(this.renderer, this.scene, this.camera, q, this.sunFx.disc) : null;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  start(): void {
    // Network handlers are attached here, not in the constructor: in development React
    // builds a throw-away copy of the game that shares the same connection.
    if (this.net) {
      const net = this.net;
      net.onSelf = (m) => {
        this.combat!.onSelf(m);
        if (m.alive) this.reconcile(m);
      };
      this.builder.attachNet();
      net.onShot = (m) => {
        this.effects!.shot(m.w, m.f, m.t);
        if (m.s !== net.id) sound.shot(m.w, m.f);
        if (m.s) this.remotes?.shoot(m.s);
      };
      net.onDamage = (d) => {
        if (d.attacker === net.id) {
          this.effects!.damageNumber(d.amount, new THREE.Vector3(...d.at), d.head, d.shield);
          this.combat!.onHitConfirmed(d.head);
          sound.hitmarker(d.head);
        }
        if (d.target === net.id) {
          sound.hurt();
          const src = d.attacker ? this.remotes!.drawn.get(d.attacker) : null;
          const ang = src ? Math.atan2(-(src.x - this.state.x), -(src.z - this.state.z)) - this.cam.yaw : 0;
          this.hurt = { angle: src ? Math.atan2(Math.sin(ang), Math.cos(ang)) : NaN, at: performance.now() };
        }
      };
      net.onFeed = (f) => {
        const mine = f.killerId === net.id || f.victimId === net.id;
        this.feed.push({ ...f, at: performance.now(), mine });
        if (this.feed.length > 6) this.feed.shift();
        if (f.revive) {
          if (f.victimId === net.id) sound.revived();
          return;
        }
        if (f.killerId === net.id && f.victimId !== net.id) sound.elim();
        if (f.victimId === net.id && f.knock) sound.knocked();
        if (f.killerId === net.id && f.victimId !== net.id) this.elimBanner = { name: (f.knock ? 'Knocked ' : '') + f.victim, at: performance.now() };
        if (f.victimId === net.id && !f.knock) this.spectateId = f.killerId;
      };
      // Free the mouse so the results screen can be clicked.
      net.onRewards = (r) => {
        this.rewards = r;
        this.pushHud();
      };
      net.onOver = (res) => {
        this.result = res;
        const myTeam = this.remotes?.myTeam ?? -1;
        if (res.winnerTeam !== null && res.winnerTeam === myTeam) sound.victory();
        else sound.defeat();
        this.pushHud();
        if (document.pointerLockElement) document.exitPointerLock();
      };
    }
    this.lastTime = performance.now();
    this.renderer.setAnimationLoop((t) => this.frame(t));
  }

  private resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.post?.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private frame(now: number): void {
    const dt = Math.min((now - this.lastTime) / 1000, 0.25);
    this.lastTime = now;

    const [mdx, mdy] = this.input.consumeMouse();
    // Slower look while aiming down sights (more so with the sniper scope).
    const ads = this.combat?.ads ? (this.combat.holding === 'sniper' ? 0.3 : this.combat.holding === 'dmr' ? 0.45 : 0.65) : 1;
    this.cam.applyMouse(mdx * ads, mdy * ads);
    let pressed = this.input.consumePressed();
    if (this.combat) pressed = this.combat.handleKeys(pressed);
    if (pressed.includes('Tab') && this.net && this.combat?.self?.alive) this.openInventory();
    if (pressed.includes('KeyB') && !this.showcase) {
      // Online the server picks your equipped emote and everyone sees it; offline, the dance.
      if (this.net) this.net.emote();
      else this.character.emote('dance');
    }
    if (this.net) {
      this.selfDown = this.net.selfDowned();
      const e = this.net.selfEmote();
      if (e && e.emotes !== this.selfEmotes) {
        if (this.selfEmotes !== -1) this.character.emote(e.emote);
        this.selfEmotes = e.emotes;
      }
    }

    if (this.input.respawnQueued && this.net) {
      this.input.respawnQueued = false;
      this.net.dev({ op: 'respawn' });
    }
    if (this.input.respawnQueued) {
      this.input.respawnQueued = false;
      const sp = findSafeSpot(this.map.spawn.x, this.map.spawn.z, this.world);
      this.state = createCharacter(sp.x, sp.y, sp.z);
      this.prev = { ...this.state };
    }

    // Fixed-step simulation.
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= SIM_DT && steps < 8) {
      this.prev = { ...this.state };
      const axis = this.input.axis();
      let input: MoveInput = {
        forward: axis.forward,
        right: axis.right,
        yaw: this.cam.yaw,
        jump: this.input.jumpQueued,
        sprint: this.input.sprint,
        crouch: this.input.crouchToggled,
      };
      // Knocked: crawl only (the server applies the same rule).
      if (this.selfDown.downed) input = downedInput(input);
      if (this.net) {
        // Predict locally, send the same input to the server, keep it until acknowledged.
        const seq = ++this.seq;
        this.net.queueInput(packInput(seq, input, this.facing));
        this.pending.push({ seq, input });
        if (this.pending.length > 240) this.pending.shift();
      }
      stepCharacter(this.state, input, SIM_DT, this.world);
      this.input.jumpQueued = false;
      this.accumulator -= SIM_DT;
      steps++;
    }
    if (steps === 8) this.accumulator = 0; // tab was in the background: don't spiral
    if (this.net) {
      this.net.flush();
      this.net.syncWorld(this.build, this.resources);
    }

    // Interpolate between the last two physics states for smooth rendering.
    const a = this.accumulator / SIM_DT;
    const s = this.state;
    const p = this.prev;
    this.renderPos.set(p.x + (s.x - p.x) * a, p.y + (s.y - p.y) * a, p.z + (s.z - p.z) * a);
    // Ease server corrections out over ~0.1 s.
    this.correction.multiplyScalar(Math.exp(-dt * 14));
    this.renderPos.add(this.correction);

    const speed = Math.hypot(s.vx, s.vz);
    // Face the crosshair while building or swinging, otherwise face where we're going.
    const aiming = this.builder.hand !== 'pickaxe' || this.input.primaryDown;
    if (aiming || speed > 0.4) {
      const target = aiming ? this.cam.yaw : Math.atan2(-s.vx, -s.vz);
      let d = target - this.facing;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.facing += d * Math.min(1, dt * 12);
    }
    this.character.root.position.copy(this.renderPos);
    this.character.root.rotation.y = this.facing;
    this.character.setAimPitch(this.cam.pitch);
    this.character.update(dt, s.mode, speed, groundBelow(this.renderPos.x, this.renderPos.y + 0.05, this.renderPos.z, this.world));

    const out = this.combat?.self && !this.combat.self.alive;
    const watch = out ? this.spectateTarget() : null;
    if (this.inBus && this.bus.group.visible) {
      const d = this.cam.distance;
      this.cam.distance = 30;
      this.cam.update(this.busCamTarget.copy(this.bus.group.position).setY(this.bus.group.position.y - 4), false, dt, this.world);
      this.cam.distance = d;
    } else if (watch) this.cam.update(new THREE.Vector3(watch.x, watch.y, watch.z), false, dt, this.world);
    else this.cam.update(this.renderPos, s.crouching, dt, this.world);
    // In tight spaces the camera can end up inside the character: hide it rather than fill the screen.
    this.character.root.visible = !out && !this.inBus && this.cam.boomLength > 1.0;
    this.character.shadow.visible = !out && !this.quality.shadows;
    if (this.showcase) this.updateShowcase(dt);

    this.camera.getWorldDirection(this.camDir);
    this.remotes?.update(dt, this.net!.snapshots, this.camera);
    const held = this.builder.hand === 'item' ? this.combat?.holding : this.builder.hand === 'pickaxe' ? 'pickaxe' : null;
    this.character.setHeld(held ?? '', this.items);
    const alive = this.combat?.self?.alive ?? true;
    this.character.setDead(!alive);
    this.character.setDowned(this.selfDown.downed);
    // Reload animation: starts when the server says this player began reloading.
    const reloading = this.combat?.self?.reload ?? 0;
    if (reloading > 0 && this.lastReload <= 0) this.character.reload(reloading);
    this.lastReload = reloading;
    if (alive) this.builder.update(dt, this.input, pressed, this.state, this.camera.position, this.camDir, this.cam.yaw, this.cam.pitch);
    else this.builder.update(dt, this.input, [], this.state, this.camera.position, this.camDir, this.cam.yaw, this.cam.pitch);
    if (this.combat) this.updateCombat(dt);
    for (const part of this.resources.drainRemoved()) this.worldView.hidePart(part);

    // Keep the shadow-casting sun centred on the player, snapped to whole shadow-map
    // texels so shadow edges don't shimmer as the player moves.
    this.snapShadowCentre(this.renderPos, this.shadowCentre);
    this.sun.position.copy(this.shadowCentre).add(this.sunOffset);
    this.sun.target.position.copy(this.shadowCentre);
    this.camera.updateMatrixWorld();
    this.worldView.update(dt, this.camera, this.renderPos);

    this.draw(dt);

    this.fpsFrames++;
    this.fpsTime += dt;
    if (this.fpsTime >= 0.5) {
      this.fps = Math.round(this.fpsFrames / this.fpsTime);
      this.fpsFrames = 0;
      this.fpsTime = 0;
    }
    this.hudTimer += dt;
    if (this.hudTimer >= 0.1) {
      this.hudTimer = 0;
      this.pushHud();
    }
  }

  private updateCombat(dt: number): void {
    const net = this.net!;
    const combat = this.combat!;
    // Muzzle: in front of the right shoulder, where the character faces.
    const f = this.facing;
    const s = this.state;
    this.muzzle.set(
      this.renderPos.x - Math.sin(f) * 0.55 + Math.cos(f) * 0.18,
      this.renderPos.y + (s.crouching ? 1.0 : 1.42),
      this.renderPos.z - Math.cos(f) * 0.55 - Math.sin(f) * 0.18,
    );
    const r0 = combat.recoil;
    combat.update(dt, this.input, s, this.camera.position, this.camDir, this.muzzle);
    if (combat.recoil > r0) this.cam.pitch = Math.min(1.1, this.cam.pitch + (combat.recoil - r0));
    this.syncLook();

    // Aim down sights: zoom in.
    const fov = combat.ads ? (combat.holding === 'sniper' ? 22 : combat.holding === 'dmr' ? 34 : 52) : 70;
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov += (fov - this.camera.fov) * Math.min(1, dt * 14);
      this.camera.updateProjectionMatrix();
    }

    const room = net.room;
    this.pickups!.sync(room);
    this.pickups!.update(dt, this.renderPos);
    const st = room.state?.storm;
    if (st) this.storm!.set({ cx: st.cx, cz: st.cz, r: st.r, nx: st.nx, nz: st.nz, nr: st.nr, stage: st.stage, remaining: st.remaining, dps: st.dps, phase: st.phase });
    this.storm!.update(dt);
    this.bus.update(dt, room.state?.bus);
    this.inBus = !!(room.state?.players?.get(room.sessionId) as { bus?: boolean } | undefined)?.bus;
    this.effects!.update(dt, this.camera);
    this.remotes!.myTeam = room.state?.players?.get(net.id)?.team ?? -1;
  }

  /** Use the look the server picked for us (everyone else sees that one too). */
  private syncLook(): void {
    const code = this.net?.room.state?.players?.get(this.net.id)?.look as string | undefined;
    if (!code || code === encodeLook(this.character.look)) return;
    const old = this.character;
    this.scene.remove(old.root, old.shadow);
    old.dispose();
    this.character = new CharacterModel(this.characterAssets, decodeLook(code), this.quality.shadows);
    this.character.root.position.copy(old.root.position);
    this.scene.add(this.character.root, this.character.shadow);
  }

  /** Once out: follow the player who got us, else any teammate, else anyone still in. */
  private spectateTarget(): { x: number; y: number; z: number; name: string } | null {
    const drawn = this.remotes?.drawn;
    if (!drawn) return null;
    const cur = this.spectateId ? drawn.get(this.spectateId) : undefined;
    if (cur?.alive) return cur;
    const myTeam = this.remotes!.myTeam;
    let pick: string | null = null;
    for (const [id, d] of drawn) {
      if (!d.alive) continue;
      if (d.team === myTeam) { pick = id; break; }
      pick ??= id;
    }
    this.spectateId = pick;
    return pick ? drawn.get(pick)! : null;
  }

  /**
   * The server's authoritative state for us arrived: rewind to it and replay the inputs
   * it hasn't processed yet. With the same simulation on both sides this is normally a
   * no-op; after a disagreement (lag, someone else's wall) the difference is eased out.
   */
  private readonly bus = new BusView();
  private readonly busCamTarget = new THREE.Vector3();
  inBus = false;

  private reconcile(m: SelfUpdate): void {
    this.builder.setMaterials({ wood: m.mat[0], stone: m.mat[1], metal: m.mat[2] });
    while (this.pending.length && this.pending[0].seq <= m.ack) this.pending.shift();
    const before = { x: this.state.x, y: this.state.y, z: this.state.z };
    const [x, y, z, vx, vy, vz, airTime, flags] = m.s;
    const s = this.state;
    Object.assign(s, { x, y, z, vx, vy, vz, airTime, grounded: (flags & 1) !== 0, crouching: (flags & 2) !== 0, dive: (flags >> 2) & 3 });
    for (const { input } of this.pending) stepCharacter(s, input, SIM_DT, this.world);
    const err = Math.hypot(before.x - s.x, before.y - s.y, before.z - s.z);
    const shift = { x: s.x - before.x, y: s.y - before.y, z: s.z - before.z };
    this.prev.x += shift.x; this.prev.y += shift.y; this.prev.z += shift.z;
    if (err > 0.01) this.corrections++;
    // Small errors are smoothed; big ones (respawn, teleport) snap.
    if (err < 4) this.correction.sub(new THREE.Vector3(shift.x, shift.y, shift.z));
    else this.correction.set(0, 0, 0);
  }

  private snapShadowCentre(p: THREE.Vector3, out: THREE.Vector3): void {
    if (!this.shadowTexel) {
      out.copy(p);
      return;
    }
    // Same basis as the light's shadow camera (lookAt with world up).
    const L = this.sunOffset.clone().normalize();
    const X = new THREE.Vector3(0, 1, 0).cross(L).normalize();
    const Y = L.clone().cross(X);
    const t = this.shadowTexel;
    const sx = Math.round(p.dot(X) / t) * t;
    const sy = Math.round(p.dot(Y) / t) * t;
    out.copy(X).multiplyScalar(sx).addScaledVector(Y, sy).addScaledVector(L, p.dot(L));
  }

  private draw(dt: number): void {
    this.updateSound(dt);
    this.sunFx.update(this.camera);
    if (this.post) this.post.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  private pushHud(): void {
    const s = this.state;
    const loc = locationAt(s.x, s.z);
    this.opts.onHud({
      fps: this.fps,
      x: s.x, y: s.y, z: s.z,
      yaw: this.cam.yaw,
      mode: s.mode,
      speed: Math.hypot(s.vx, s.vz),
      crouchToggled: this.input.crouchToggled,
      location: loc ? loc.name : null,
      locked: this.input.locked,
      build: this.builder.hud(),
      net: this.net
        ? { status: this.net.status, players: this.net.playerCount, ping: this.net.ping }
        : { status: 'offline', players: 1, ping: 0 },
      match: this.matchHud(),
    });
  }

  private matchHud(): MatchHud | null {
    if (!this.net || !this.combat) return null;
    const st = this.net.room.state;
    const now = performance.now();
    this.feed = this.feed.filter((f) => now - f.at < 7000);
    const out = this.combat.self && !this.combat.self.alive;
    const storm = st?.storm
      ? { cx: st.storm.cx, cz: st.storm.cz, r: st.storm.r, nx: st.storm.nx, nz: st.storm.nz, nr: st.storm.nr, stage: st.storm.stage, remaining: st.storm.remaining, dps: st.storm.dps, phase: st.storm.phase }
      : null;
    return {
      phase: st?.phase ?? 'warmup',
      startsIn: st?.startsIn ?? 0,
      alive: st?.alive ?? 0,
      mode: st?.mode ?? 'solo',
      storm,
      inStorm: (st?.phase === 'battle') && !out && !this.inBus && this.storm!.outside(this.state.x, this.state.z),
      inBus: this.inBus,
      combat: this.combat.hud(),
      feed: this.feed.slice(),
      spectating: out ? (this.spectateTarget()?.name ?? null) : null,
      hurt: this.hurt && now - this.hurt.at < 1200 ? this.hurt : null,
      elimBanner: this.elimBanner && now - this.elimBanner.at < 3000 ? this.elimBanner : null,
      notice: this.notice && now - this.notice.at < 4500 ? this.notice : null,
      result: this.result,
      rewards: this.rewards,
      me: this.net.id,
      myTeam: this.remotes?.myTeam ?? -1,
      downed: this.selfDown.downed ? { health: this.selfDown.health, revive: this.selfDown.revive } : null,
      revivePrompt: this.revivePrompt(),
      inventory: this.inventoryOpen,
    };
  }

  private stepDist = 0;
  private wasGrounded = true;
  private airTime = 0;

  /** Listener position, footsteps, landing thumps and the storm rumble. */
  /** Music that was playing before the emote started (restored when it ends). */
  private musicBeforeDance: 'off' | 'lobby' | null = null;

  private updateSound(dt: number): void {
    // Emoting plays the dance track; moving (which ends the emote) brings back what was on before.
    const dancing = this.character.isEmoting && !this.showcase;
    if (dancing && this.musicBeforeDance === null) {
      const now = sound.musicPlaying;
      this.musicBeforeDance = now === 'dance' ? 'off' : now;
      sound.music('dance');
    } else if (!dancing && this.musicBeforeDance !== null) {
      sound.music(this.musicBeforeDance);
      this.musicBeforeDance = null;
    }
    if (this.showcase) return;
    sound.setListener(this.camera.position.x, this.camera.position.y, this.camera.position.z, this.cam.yaw);
    const s = this.state;
    const speed = Math.hypot(s.vx, s.vz);
    const alive = !this.net || !!this.combat?.self?.alive;
    if (s.grounded && alive) {
      if (!this.wasGrounded && this.airTime > 0.45) sound.land();
      this.airTime = 0;
      if (speed > 1.2 && s.mode !== 'crouch' && s.mode !== 'crouchWalk') {
        this.stepDist += speed * dt;
        const stride = s.mode === 'sprint' ? 2.3 : 1.8;
        if (this.stepDist > stride) {
          this.stepDist = 0;
          sound.footstep(s.mode === 'sprint');
        }
      }
    } else this.airTime += dt;
    this.wasGrounded = s.grounded;
    const inStorm = !!this.net && this.net.room.state?.phase === 'battle' && alive && !!this.storm?.outside(s.x, s.z);
    sound.storm(inStorm);
  }

  /** Tab: free the mouse and show the inventory (the pause menu stays shut). */
  inventoryOpen = false;
  openInventory(): void {
    this.inventoryOpen = true;
    if (document.pointerLockElement) document.exitPointerLock();
    this.pushHud();
  }

  /** Close the inventory and capture the mouse again (call from a click or key press). */
  closeInventory(): void {
    if (!this.inventoryOpen) return;
    this.inventoryOpen = false;
    void this.input.requestLock();
    this.pushHud();
  }

  /** Drop an inventory slot, an ammo type or 30 of a material (the server checks it). */
  swapSlots(a: number, b: number): void {
    this.net?.swap(a, b);
  }

  drop(what: { slot: number } | { ammo: string } | { material: string }): void {
    this.net?.drop(what);
  }

  /** Knocked teammate close enough to revive (same range as the server). */
  private revivePrompt(): { name: string; revive: number } | null {
    if (!this.net || this.selfDown.downed || !this.combat?.self?.alive) return null;
    const team = this.remotes?.myTeam ?? -1;
    let best: { name: string; revive: number } | null = null;
    let bestD: number = DOWNED.reviveRange;
    for (const m of this.net.downedMates(team)) {
      const d = Math.hypot(m.x - this.state.x, m.y - this.state.y, m.z - this.state.z);
      if (d < bestD) { bestD = d; best = { name: m.name, revive: m.revive }; }
    }
    return best;
  }

  /** Teleport (debug/testing helper). */
  teleport(x: number, z: number): void {
    if (this.net) {
      this.net.dev({ op: 'teleport', x, z });
      return;
    }
    const sp = findSafeSpot(x, z, this.world);
    this.state = createCharacter(sp.x, sp.y, sp.z);
    this.prev = { ...this.state };
  }

  /** Dev helper: render one frame and return it as a JPEG data URL. */
  snapshot(quality = 0.85): string {
    this.draw(0);
    return this.canvas.toDataURL('image/jpeg', quality);
  }

  /** Dev helper: point the camera (radians). */
  setView(yaw: number, pitch: number): void {
    this.cam.yaw = yaw;
    this.cam.pitch = pitch;
  }

  get player(): Readonly<CharacterState> {
    return this.state;
  }

  /**
   * Lobby view: stand these characters (look strings, party order) in a row on the
   * island and park the camera in front of them. null: back to normal play.
   */
  /** Pictures of cosmetics for the lobby (data URLs by cosmetic id). */
  portraits(list: readonly Cosmetic[]): Promise<Record<string, string>> {
    return renderPortraits(list, this.characterAssets, this.items);
  }

  setShowcase(looks: string[] | null): void {
    const key = looks ? looks.join('|') : '';
    if (this.showcase && this.showcase.looks === key) return;
    const old = this.showcase;
    if (old) for (const m of old.models) {
      this.scene.remove(m.root, m.shadow);
      m.dispose();
    }
    this.showcase = null;
    if (!looks) return;
    // A fixed spot near spawn, facing the plaza: a nice backdrop with the town behind.
    const sp = this.map.spawn;
    const plaza = this.map.locations[0];
    const centre = new THREE.Vector3(sp.x, sp.y, sp.z);
    // Turn until the camera and the lineup have open ground between them (no walls).
    const base = Math.atan2(-(plaza.x - sp.x), -(plaza.z - sp.z));
    let yaw = base;
    for (let k = 0; k < 16; k++) {
      const y0 = base + k * (Math.PI / 8);
      if (this.showcaseClear(centre, y0)) {
        yaw = y0;
        break;
      }
    }
    const models = looks.map((code, i) => {
      const m = new CharacterModel(this.characterAssets, decodeLook(code), this.quality.shadows);
      // Leader in the middle, others either side and a little behind.
      const side = i === 0 ? 0 : (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 1.15;
      const back = i === 0 ? 0 : 0.45 * Math.ceil(i / 2);
      const rx = Math.cos(yaw), rz = -Math.sin(yaw);
      const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      const x = centre.x + rx * side + fx * back;
      const z = centre.z + rz * side + fz * back;
      m.root.position.set(x, groundBelow(x, centre.y + 3, z, this.world), z);
      // Face the camera, turned slightly toward the middle.
      m.root.rotation.y = yaw + side * 0.12;
      this.scene.add(m.root, m.shadow);
      return m;
    });
    this.showcase = { models, looks: key, centre, yaw };
  }

  /** Is the area from the lineup to where its camera would be free of walls and props? */
  private showcaseClear(c: THREE.Vector3, yaw: number): boolean {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const boxes = this.world.grid.boxes;
    for (let d = -1; d <= 7; d += 0.5) {
      for (const side of [-2.6, 0, 1.1, 2.6]) {
        const x = c.x + fx * d + rx * side, z = c.z + fz * d + rz * side;
        const ground = this.world.terrain.heightAt(x, z);
        if (Math.abs(ground - c.y) > 1.2) return false;
        for (let i = 0; i < boxes.length; i++) {
          const b = boxes[i];
          if (x > b.minX - 0.3 && x < b.maxX + 0.3 && z > b.minZ - 0.3 && z < b.maxZ + 0.3 && b.maxY > c.y + 0.2 && b.minY < c.y + 2.2) return false;
        }
      }
    }
    return true;
  }

  /** Lobby: play an emote on your own character in the lineup (the middle one). */
  lobbyEmote(clip: string): void {
    const me = this.showcase?.models[0];
    if (!me) return;
    me.emote(clip);
    if (sound.musicPlaying !== 'dance') sound.music('dance');
  }

  private updateShowcase(dt: number): void {
    const sc = this.showcase!;
    this.character.root.visible = false;
    this.character.shadow.visible = false;
    for (const m of sc.models) m.update(dt, 'idle' as MovementMode, 0, m.root.position.y);
    // The lobby dance track plays while you emote, then the lobby music comes back.
    if (!sc.models[0].isEmoting && sound.musicPlaying === 'dance') sound.music('lobby');
    // Camera ahead of the lineup (toward the plaza), framing it a bit left of centre
    // so the lobby panels on the right don't cover anyone.
    const fx = -Math.sin(sc.yaw), fz = -Math.cos(sc.yaw);
    const rx = Math.cos(sc.yaw), rz = -Math.sin(sc.yaw);
    const n = sc.models.length;
    const dist = n > 2 ? 5.2 : n > 1 ? 4.2 : 3.4;
    const off = n > 2 ? 1.6 : 1.0;
    const y = sc.models[0].root.position.y;
    this.camera.position.set(sc.centre.x + fx * dist + rx * off, y + 1.3, sc.centre.z + fz * dist + rz * off);
    this.camera.lookAt(sc.centre.x + rx * off, y + 1.0, sc.centre.z + rz * off);
    this.renderPos.set(sc.centre.x, y, sc.centre.z);
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    if (this.net) NetSession.release();
    this.remotes?.dispose();
    this.effects?.dispose();
    this.pickups?.dispose();
    this.storm?.dispose();
    this.resizeObserver.disconnect();
    this.input.dispose();
    this.character.dispose();
    this.post?.dispose();
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const m = o.material;
        (Array.isArray(m) ? m : [m]).forEach((x) => {
          for (const v of Object.values(x)) if (v instanceof THREE.Texture) v.dispose();
          x.dispose();
        });
      }
    });
    this.renderer.dispose();
  }
}
