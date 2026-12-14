import * as THREE from 'three';
import { boundsOf, centreOf, pieceColliders } from '@stormdrop/shared';
import { sound } from '../audio/Sound.ts';
import { BUILD, type BuildEvent, type BuildMaterial, type Piece, type PieceSpec, type PieceType } from '@stormdrop/shared';
import type { GameAssets } from '../assets.ts';
import type { QualitySettings } from '../quality.ts';

const C = BUILD.cell;
const H = BUILD.level;

/** World-scale UVs (one texture repeat per `tile` metres) projected along the dominant normal axis. */
function worldUvs(geo: THREE.BufferGeometry, tile: number): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i)), nz = Math.abs(nor.getZ(i));
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    let u: number, v: number;
    if (ny >= nx && ny >= nz) { u = x; v = z; } else if (nx >= nz) { u = z; v = y; } else { u = x; v = y; }
    uv[i * 2] = u / tile;
    uv[i * 2 + 1] = v / tile;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/** Geometry for each piece type in a local frame whose origin is the cell's corner at the piece's base. */
function pieceGeometries(): Record<PieceType, THREE.BufferGeometry> {
  const wall = new THREE.BoxGeometry(C, H, BUILD.wallThickness).translate(C / 2, H / 2, 0);
  const floor = new THREE.BoxGeometry(C, BUILD.floorThickness, C).translate(C / 2, -BUILD.floorThickness / 2, C / 2);
  // Ramp: a slab rising towards -Z from z = C (low) to z = 0 (high). Raised a little so
  // its surface sits between the tops of the stepped treads the physics uses.
  const len = Math.hypot(C, H);
  const ramp = new THREE.BoxGeometry(C, 0.22, len);
  ramp.rotateX(Math.atan2(H, C));
  ramp.translate(C / 2, H / 2 + 0.12, C / 2);
  // Roof: a square pyramid sitting on the cell.
  const roof = new THREE.ConeGeometry(C / Math.SQRT2, BUILD.roofHeight, 4, 1);
  roof.rotateY(Math.PI / 4);
  roof.translate(C / 2, BUILD.roofHeight / 2, C / 2);
  const geos: Record<PieceType, THREE.BufferGeometry> = { wall, floor, ramp, roof };
  for (const k of Object.keys(geos) as PieceType[]) {
    const g = geos[k].toNonIndexed();
    g.computeVertexNormals();
    geos[k] = worldUvs(g, 2);
  }
  return geos;
}

/** Place a piece's local frame into the world (translation + quarter turns). */
export function pieceMatrix(s: PieceSpec, out = new THREE.Matrix4()): THREE.Matrix4 {
  const x0 = s.i * C;
  const z0 = s.j * C;
  const y0 = s.k * H;
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3(x0, y0, z0);
  const up = new THREE.Vector3(0, 1, 0);
  if (s.type === 'wall') {
    // Local wall runs along +X at z = 0; dir 1 runs along +Z at x = x0.
    if ((s.dir & 1) === 1) {
      q.setFromAxisAngle(up, -Math.PI / 2);
    }
  } else if (s.type === 'ramp') {
    // Local ramp rises towards -Z (dir 0). Rotate about the cell centre for the others.
    const turns = [0, -1, 2, 1][s.dir & 3];
    q.setFromAxisAngle(up, (turns * Math.PI) / 2);
    const c = new THREE.Vector3(C / 2, 0, C / 2);
    p.add(c).sub(c.clone().applyQuaternion(q));
  }
  return out.compose(p, q, new THREE.Vector3(1, 1, 1));
}

interface PieceMesh {
  mesh: THREE.Mesh;
  piece: Piece;
  /** Seconds left of the hit "shake". */
  shake: number;
  dying: number;
}

/** Draws player-built pieces and the placement preview. Driven by BuildSystem events. */
export class StructureView {
  readonly group = new THREE.Group();
  private readonly geos = pieceGeometries();
  private readonly solid: Record<BuildMaterial, THREE.MeshStandardMaterial>;
  private readonly meshes = new Map<number, PieceMesh>();
  private readonly dying: PieceMesh[] = [];
  private readonly preview: Record<PieceType, THREE.Mesh>;
  private readonly previewOk: THREE.MeshBasicMaterial;
  private readonly previewBad: THREE.MeshBasicMaterial;
  private readonly tmp = new THREE.Matrix4();

  constructor(assets: GameAssets, private readonly q: QualitySettings) {
    this.group.name = 'structures';
    const s = assets.surfaces;
    const tex = (name: string) => ({ map: s[name]?.map ?? null, normalMap: s[name]?.normalMap ?? null });
    this.solid = {
      wood: new THREE.MeshStandardMaterial({ ...tex('wood_siding'), color: 0xd9b38c, roughness: 0.85 }),
      stone: new THREE.MeshStandardMaterial({ ...tex('brick'), color: 0xd8d0c8, roughness: 0.9 }),
      metal: new THREE.MeshStandardMaterial({ ...tex('metal_siding'), color: 0xb9c2c8, roughness: 0.45, metalness: 0.55 }),
    };
    this.previewOk = new THREE.MeshBasicMaterial({ color: 0x3fb8ff, transparent: true, opacity: 0.35, depthWrite: false });
    this.previewBad = new THREE.MeshBasicMaterial({ color: 0xff4a5e, transparent: true, opacity: 0.3, depthWrite: false });
    this.preview = {} as Record<PieceType, THREE.Mesh>;
    for (const t of Object.keys(this.geos) as PieceType[]) {
      const m = new THREE.Mesh(this.geos[t], this.previewOk);
      m.visible = false;
      m.matrixAutoUpdate = false;
      m.renderOrder = 2;
      this.preview[t] = m;
      this.group.add(m);
    }
  }

  apply(events: BuildEvent[]): void {
    for (const e of events) {
      if (e.type === 'placed') {
        this.add(e.piece);
        sound.build(centreOf(boundsOf(pieceColliders(e.piece.spec))));
      } else if (e.type === 'removed') {
        const pm = this.meshes.get(e.id);
        if (pm) sound.breakPiece(centreOf(boundsOf(pieceColliders(pm.piece.spec))));
        this.remove(e.id);
      }
      else {
        const pm = this.meshes.get(e.id);
        if (pm) pm.shake = 0.18;
      }
    }
  }

  private add(piece: Piece): void {
    // Pieces still building get their own see-through copy of the material.
    const mat = this.solid[piece.material].clone();
    mat.transparent = true;
    mat.opacity = 0.35;
    mat.color.multiply(new THREE.Color(0.75, 0.9, 1.25));
    const mesh = new THREE.Mesh(this.geos[piece.spec.type], mat);
    mesh.matrixAutoUpdate = false;
    pieceMatrix(piece.spec, mesh.matrix);
    mesh.castShadow = this.q.shadows;
    mesh.receiveShadow = this.q.shadows;
    mesh.userData.pieceId = piece.id;
    if (piece.skirt) {
      // Base under a wall on lower ground, in world space (undo the piece transform).
      const b = piece.skirt;
      const geo = new THREE.BoxGeometry(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ)
        .translate((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2)
        .applyMatrix4(mesh.matrix.clone().invert());
      const skirt = new THREE.Mesh(worldUvs(geo.toNonIndexed(), 2), mat);
      skirt.castShadow = this.q.shadows;
      skirt.receiveShadow = this.q.shadows;
      mesh.add(skirt);
    }
    this.group.add(mesh);
    this.meshes.set(piece.id, { mesh, piece, shake: 0, dying: 0 });
  }

  private remove(id: number): void {
    const pm = this.meshes.get(id);
    if (!pm) return;
    this.meshes.delete(id);
    pm.dying = 0.25;
    this.dying.push(pm);
  }

  /** Show the ghost for `spec` (or hide it with null). */
  showPreview(spec: PieceSpec | null, ok: boolean): void {
    for (const t of Object.keys(this.preview) as PieceType[]) this.preview[t].visible = false;
    if (!spec) return;
    const m = this.preview[spec.type];
    m.visible = true;
    m.material = ok ? this.previewOk : this.previewBad;
    pieceMatrix(spec, m.matrix);
  }

  update(dt: number): void {
    for (const pm of this.meshes.values()) {
      const mat = pm.mesh.material as THREE.MeshStandardMaterial;
      if (mat !== this.solid[pm.piece.material]) {
        if (pm.piece.progress >= 1) {
          mat.dispose();
          pm.mesh.material = this.solid[pm.piece.material];
          for (const c of pm.mesh.children) (c as THREE.Mesh).material = pm.mesh.material;
        } else {
          mat.opacity = 0.35 + 0.55 * pm.piece.progress;
        }
      }
      if (pm.shake > 0) {
        pm.shake -= dt;
        pieceMatrix(pm.piece.spec, pm.mesh.matrix);
        const a = Math.max(0, pm.shake) * 0.35;
        this.tmp.makeTranslation(Math.sin(pm.shake * 90) * a, 0, Math.cos(pm.shake * 70) * a);
        pm.mesh.matrix.premultiply(this.tmp);
      }
    }
    // Destroyed pieces shrink away quickly instead of popping.
    for (let i = this.dying.length - 1; i >= 0; i--) {
      const pm = this.dying[i];
      pm.dying -= dt;
      if (pm.dying <= 0) {
        this.group.remove(pm.mesh);
        const mat = pm.mesh.material as THREE.Material;
        if (mat !== this.solid[pm.piece.material]) mat.dispose();
        this.dying.splice(i, 1);
        continue;
      }
      const s = pm.dying / 0.25;
      const b = pm.piece.bounds;
      const c = new THREE.Vector3((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2);
      pieceMatrix(pm.piece.spec, pm.mesh.matrix);
      this.tmp.makeTranslation(c.x, c.y, c.z).multiply(new THREE.Matrix4().makeScale(s, s, s)).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
      pm.mesh.matrix.premultiply(this.tmp);
    }
  }
}
