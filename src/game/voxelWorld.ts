import * as THREE from 'three';
import type { VoxelType } from './types';

export const WORLD_W = 48;
export const WORLD_H = 16;
export const WORLD_D = 48;
export const HALF_W = WORLD_W / 2;
export const HALF_D = WORLD_D / 2;

export const VOXEL_MAX_HP: Record<VoxelType, number> = {
  ground: Infinity,
  asphalt: Infinity,
  border: Infinity,
  concrete: 140,
  brick: 90,
  wood: 40,
  glass: 15,
};

export interface VoxelEntry {
  x: number;
  y: number;
  z: number;
  type: VoxelType;
  hp: number;
  maxHp: number;
  baseColor: THREE.Color;
  instanceIndex: number;
}

export interface VoxelRaycastHit {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  distance: number;
  point: THREE.Vector3;
  entry: VoxelEntry;
}

const _dummy = new THREE.Object3D();
const _tempColor = new THREE.Color();
const _scorchColor = new THREE.Color(0x231d19);

export function packKey(x: number, y: number, z: number): string {
  return `${x}_${y}_${z}`;
}

export function unpackKey(key: string): [number, number, number] {
  const parts = key.split('_');
  return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
}

function numKey(x: number, y: number, z: number): number {
  return x + y * WORLD_W + z * WORLD_W * WORLD_H;
}

function createVoxelTexture(kind: 'brick' | 'concrete' | 'wood' | 'asphalt' | 'glass', maxAniso: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  if (kind === 'brick') {
    ctx.fillStyle = '#c8c3bc';
    ctx.fillRect(0, 0, 64, 64);
    const rows = 4;
    const rh = 64 / rows;
    for (let r = 0; r < rows; r++) {
      const offset = (r % 2) * 16;
      for (let c = -1; c < 3; c++) {
        const shade = 218 + Math.floor(Math.sin(r * 7 + c * 13) * 20);
        ctx.fillStyle = `rgb(${shade},${shade - 6},${shade - 10})`;
        ctx.fillRect(c * 32 + offset + 2, r * rh + 2, 28, rh - 4);
      }
    }
    // subtle speckle
    for (let i = 0; i < 120; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.06)';
      ctx.fillRect((i * 19) % 64, (i * 37) % 64, 2, 2);
    }
  } else if (kind === 'concrete') {
    ctx.fillStyle = '#dadde0';
    ctx.fillRect(0, 0, 64, 64);
    ctx.strokeStyle = 'rgba(0,0,0,0.12)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, 62, 62);
    for (let i = 0; i < 200; i++) {
      const v = i % 3 === 0 ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.08)';
      ctx.fillStyle = v;
      ctx.fillRect((i * 23) % 64, (i * 41) % 64, 2, 2);
    }
    // Subtle corner form-tie holes
    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    ctx.fillRect(10, 10, 3, 3);
    ctx.fillRect(51, 10, 3, 3);
    ctx.fillRect(10, 51, 3, 3);
    ctx.fillRect(51, 51, 3, 3);
  } else if (kind === 'wood') {
    ctx.fillStyle = '#d4b896';
    ctx.fillRect(0, 0, 64, 64);
    for (let y = 0; y < 64; y += 8) {
      ctx.fillStyle = y % 16 === 0 ? 'rgba(90,55,25,0.16)' : 'rgba(255,240,210,0.12)';
      ctx.fillRect(0, y, 64, 7);
      ctx.fillStyle = 'rgba(55,30,10,0.22)';
      ctx.fillRect(0, y + 7, 64, 1);
    }
    ctx.strokeStyle = 'rgba(65,40,18,0.32)';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 60, 60);
    ctx.beginPath();
    ctx.moveTo(4, 4);
    ctx.lineTo(60, 60);
    ctx.stroke();
  } else if (kind === 'asphalt') {
    ctx.fillStyle = '#c9cdd1';
    ctx.fillRect(0, 0, 64, 64);
    for (let i = 0; i < 280; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(0,0,0,0.11)' : 'rgba(255,255,255,0.08)';
      ctx.fillRect((i * 17) % 64, (i * 29) % 64, 2, 2);
    }
  } else {
    // glass
    ctx.fillStyle = '#dff2fa';
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.beginPath();
    ctx.moveTo(6, 0);
    ctx.lineTo(24, 0);
    ctx.lineTo(0, 24);
    ctx.lineTo(0, 6);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(32, 0);
    ctx.lineTo(44, 0);
    ctx.lineTo(0, 44);
    ctx.lineTo(0, 32);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(40,65,85,0.45)';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, 61, 61);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAniso);
  tex.needsUpdate = true;
  return tex;
}

export class VoxelWorld {
  public readonly group = new THREE.Group();
  private voxels = new Map<number, VoxelEntry>();
  private solidGrid = new Uint8Array(WORLD_W * WORLD_H * WORLD_D);
  private meshes = new Map<VoxelType, THREE.InstancedMesh>();
  private materials: THREE.Material[] = [];
  private textures: THREE.Texture[] = [];
  private geometry: THREE.BoxGeometry;
  private deltas = new Map<string, number>(); // key -> current hp (0 means destroyed)
  public brokenCount = 0;

  public readonly spawnPoints: THREE.Vector3[] = [
    // Open wide street lanes (verified clear of all 4 corner houses, stairs, barriers, and kiosk)
    new THREE.Vector3(-0.5, 1.01, -7.5),   // North road inner
    new THREE.Vector3(0.5, 1.01, 7.5),     // South road inner
    new THREE.Vector3(-7.5, 1.01, 0.5),    // West road inner
    new THREE.Vector3(7.5, 1.01, -0.5),    // East road inner
    new THREE.Vector3(-1.5, 1.01, -17.5),  // North road far
    new THREE.Vector3(1.5, 1.01, 17.5),    // South road far
    new THREE.Vector3(-17.5, 1.01, 1.5),   // West road far
    new THREE.Vector3(17.5, 1.01, -1.5),   // East road far
    // Open outer corner plazas
    new THREE.Vector3(-20.5, 1.01, -20.5),
    new THREE.Vector3(20.5, 1.01, -20.5),
    new THREE.Vector3(-20.5, 1.01, 20.5),
    new THREE.Vector3(20.5, 1.01, 20.5),
  ];

  public readonly botWaypoints: THREE.Vector3[] = [
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(-6, 1, 0),
    new THREE.Vector3(6, 1, 0),
    new THREE.Vector3(0, 1, -6),
    new THREE.Vector3(0, 1, 6),
    new THREE.Vector3(-16, 1, -16),
    new THREE.Vector3(16, 1, -16),
    new THREE.Vector3(-16, 1, 16),
    new THREE.Vector3(16, 1, 16),
    new THREE.Vector3(0, 1, -16),
    new THREE.Vector3(0, 1, 16),
    new THREE.Vector3(-16, 1, 0),
    new THREE.Vector3(16, 1, 0),
  ];

  constructor(maxAnisotropy: number, enableShadows = true) {
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.buildUrbanLayout(maxAnisotropy, enableShadows);
  }

  private buildUrbanLayout(maxAnisotropy: number, enableShadows: boolean): void {
    const raw: Array<{ x: number; y: number; z: number; type: VoxelType; color: number }> = [];
    const occupied = new Map<number, number>();

    const setVox = (x: number, y: number, z: number, type: VoxelType, color: number) => {
      if (x < 0 || x >= WORLD_W || y < 0 || y >= WORLD_H || z < 0 || z >= WORLD_D) return;
      const k = numKey(x, y, z);
      const idx = occupied.get(k);
      if (idx !== undefined) {
        raw[idx] = { x, y, z, type, color };
      } else {
        occupied.set(k, raw.length);
        raw.push({ x, y, z, type, color });
      }
    };

    const clearVox = (x: number, y: number, z: number) => {
      const k = numKey(x, y, z);
      const idx = occupied.get(k);
      if (idx !== undefined) {
        raw[idx] = { x: -1, y: -1, z: -1, type: 'ground', color: 0 };
        occupied.delete(k);
      }
    };

    const fillBox = (
      x0: number, y0: number, z0: number,
      x1: number, y1: number, z1: number,
      type: VoxelType,
      color: number,
    ) => {
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          for (let z = z0; z <= z1; z++) {
            setVox(x, y, z, type, color);
          }
        }
      }
    };

    // 1) Base urban ground (roads, crosswalks, sidewalks)
    for (let x = 0; x < WORLD_W; x++) {
      for (let z = 0; z < WORLD_D; z++) {
        const inNSRoad = x >= 20 && x <= 27;
        const inEWRoad = z >= 20 && z <= 27;
        if (inNSRoad || inEWRoad) {
          const isStripe =
            (inNSRoad && !inEWRoad && (x === 23 || x === 24) && z % 4 < 2) ||
            (inEWRoad && !inNSRoad && (z === 23 || z === 24) && x % 4 < 2);
          const isCrosswalk =
            (inNSRoad && (z === 19 || z === 28) && x % 2 === 0) ||
            (inEWRoad && (x === 19 || x === 28) && z % 2 === 0);
          if (isStripe) {
            setVox(x, 0, z, 'asphalt', 0xe2b13c);
          } else if (isCrosswalk) {
            setVox(x, 0, z, 'asphalt', 0xcbd5e1);
          } else {
            const jitter = ((x * 13 + z * 7) % 3) * 0x030303;
            setVox(x, 0, z, 'asphalt', 0x3b424a + jitter);
          }
        } else if (
          x === 19 || x === 28 || z === 19 || z === 28
        ) {
          setVox(x, 0, z, 'ground', 0xa8adb3); // curb sidewalk
        } else {
          const tile = (x + z) % 2 === 0 ? 0x8e959c : 0x878e96;
          setVox(x, 0, z, 'ground', tile);
        }
      }
    }

    // Crosswalk stripes actually placed inside road edge
    for (let x = 20; x <= 27; x++) {
      if (x % 2 === 0) {
        setVox(x, 0, 19, 'asphalt', 0xdce2e8);
        setVox(x, 0, 20, 'asphalt', 0xdce2e8);
        setVox(x, 0, 27, 'asphalt', 0xdce2e8);
        setVox(x, 0, 28, 'asphalt', 0xdce2e8);
      }
    }
    for (let z = 20; z <= 27; z++) {
      if (z % 2 === 0) {
        setVox(19, 0, z, 'asphalt', 0xdce2e8);
        setVox(20, 0, z, 'asphalt', 0xdce2e8);
        setVox(27, 0, z, 'asphalt', 0xdce2e8);
        setVox(28, 0, z, 'asphalt', 0xdce2e8);
      }
    }

    // Helper: Build a detailed destructible 2-story urban building
    const buildHouse = (
      x0: number, z0: number, w: number, d: number,
      wallColor: number, trimColor: number,
      doorSide: 'n' | 's' | 'e' | 'w',
      stairCorner: 'nw' | 'ne' | 'sw' | 'se',
    ) => {
      const x1 = x0 + w - 1;
      const z1 = z0 + d - 1;
      const floor2 = 5;
      const roof = 9;

      // Ground-floor perimeter walls
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const isEdgeX = x === x0 || x === x1;
          const isEdgeZ = z === z0 || z === z1;
          const isCorner = isEdgeX && isEdgeZ;

          if (isEdgeX || isEdgeZ) {
            for (let y = 1; y <= roof - 1; y++) {
              if (isCorner) {
                setVox(x, y, z, 'concrete', trimColor);
              } else if (y === floor2) {
                setVox(x, y, z, 'concrete', trimColor);
              } else {
                // Windows on y=2..3 and y=6..7
                const winPattern = (isEdgeZ && Math.abs(x - (x0 + Math.floor(w / 2))) === 2) ||
                  (isEdgeX && Math.abs(z - (z0 + Math.floor(d / 2))) === 2);
                const isWindow = winPattern && (y === 2 || y === 3 || y === 6 || y === 7);
                setVox(x, y, z, isWindow ? 'glass' : 'brick', isWindow ? 0x7dc4e4 : wallColor);
              }
            }
          }
        }
      }

      // 2nd floor slab (with stairwell opening)
      fillBox(x0 + 1, floor2, z0 + 1, x1 - 1, floor2, z1 - 1, 'concrete', 0x9ea5ad);

      // Rooftop parapet wall (destructible tactical cover)
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const isEdge = x === x0 || x === x1 || z === z0 || z === z1;
          if (isEdge) {
            const gap = (x === x0 + Math.floor(w / 2) || z === z0 + Math.floor(d / 2));
            setVox(x, roof, z, gap ? 'brick' : 'concrete', gap ? wallColor : trimColor);
            if (!gap) setVox(x, roof + 1, z, 'concrete', trimColor);
          }
        }
      }

      // Interior wood partition & crates on 1st floor
      const mx = x0 + Math.floor(w / 2);
      const mz = z0 + Math.floor(d / 2);
      setVox(mx, 1, mz, 'wood', 0xb6864f);
      setVox(mx, 2, mz, 'wood', 0xa67741);
      setVox(mx - 1, 1, mz, 'wood', 0xbe8d55);

      // Doorways (wide 2x3 openings on two sides so players flow cleanly!)
      const clearDoorZ = (zz: number) => {
        for (let y = 1; y <= 3; y++) {
          clearVox(mx, y, zz);
          clearVox(mx - 1, y, zz);
        }
      };
      const clearDoorX = (xx: number) => {
        for (let y = 1; y <= 3; y++) {
          clearVox(xx, y, mz);
          clearVox(xx, y, mz - 1);
        }
      };

      clearDoorZ(doorSide === 'n' ? z0 : z1);
      clearDoorX(doorSide === 'e' ? x1 : x0);
      // Extra street-facing doorway on opposite axis
      clearDoorZ(doorSide === 'n' ? z1 : z0);

      // Exterior walkable staircase to 2nd floor balcony
      const sx = stairCorner.includes('w') ? x0 + 1 : x1 - 1;
      const sz = stairCorner.includes('n') ? z0 - 1 : z1 + 1;
      const dirX = stairCorner.includes('w') ? 1 : -1;
      for (let i = 0; i < 5; i++) {
        const cx = sx + dirX * i;
        for (let sy = 1; sy <= i + 1; sy++) {
          setVox(cx, sy, sz, 'concrete', 0xb4bac0);
        }
      }
      // Door onto 2nd floor from stair landing
      const landX = sx + dirX * 5;
      const wallZ = stairCorner.includes('n') ? z0 : z1;
      for (let y = floor2 + 1; y <= floor2 + 3; y++) {
        clearVox(landX, y, wallZ);
        clearVox(landX - dirX, y, wallZ);
      }
      // Landing platform
      setVox(landX, floor2, sz, 'concrete', 0xb4bac0);
      setVox(landX - dirX, floor2, sz, 'concrete', 0xb4bac0);
    };

    // 4 Urban Buildings around the central crossroads
    buildHouse(5, 5, 11, 11, 0xb66048, 0x727982, 's', 'se');   // NW: Terracotta brick
    buildHouse(32, 5, 11, 11, 0x768594, 0x5d656f, 's', 'sw');  // NE: Slate industrial brick
    buildHouse(5, 32, 11, 11, 0xc29a6c, 0x7d766d, 'n', 'ne');  // SW: Sandstone urban block
    buildHouse(32, 32, 11, 11, 0x9b4d4a, 0x696e75, 'n', 'nw'); // SE: Crimson brick

    // Central tactical street kiosk / bus shelter (glass + concrete + wood)
    fillBox(22, 1, 22, 22, 3, 22, 'concrete', 0x646b73);
    fillBox(25, 1, 25, 25, 3, 25, 'concrete', 0x646b73);
    fillBox(22, 4, 22, 25, 4, 25, 'concrete', 0x8a929b);
    fillBox(23, 1, 22, 24, 3, 22, 'glass', 0x8bd0ec);
    fillBox(23, 1, 25, 24, 3, 25, 'glass', 0x8bd0ec);
    setVox(23, 1, 23, 'wood', 0xb3824c);
    setVox(24, 1, 24, 'wood', 0xb3824c);

    // Tactical concrete jersey barriers & wood crate stacks along streets (slide cover!)
    const barriers: Array<[number, number, number, number, VoxelType, number]> = [
      // North road
      [21, 12, 23, 12, 'concrete', 0xb9bfc6],
      [25, 8, 26, 8, 'wood', 0xb6864f],
      // South road
      [24, 35, 26, 35, 'concrete', 0xb9bfc6],
      [21, 39, 22, 39, 'wood', 0xb6864f],
      // West road
      [12, 24, 12, 26, 'concrete', 0xb9bfc6],
      [8, 21, 8, 22, 'wood', 0xb6864f],
      // East road
      [35, 21, 35, 23, 'concrete', 0xb9bfc6],
      [39, 25, 39, 26, 'wood', 0xb6864f],
      // Alleyway crates & brick cover walls
      [17, 10, 18, 10, 'wood', 0xc29158],
      [29, 10, 30, 10, 'brick', 0xa45d4a],
      [17, 37, 18, 37, 'brick', 0xa45d4a],
      [29, 37, 30, 37, 'wood', 0xc29158],
      [10, 17, 10, 18, 'wood', 0xc29158],
      [37, 17, 37, 18, 'concrete', 0xb9bfc6],
      [10, 29, 10, 30, 'concrete', 0xb9bfc6],
      [37, 29, 37, 30, 'wood', 0xc29158],
    ];

    for (const [x0, z0, x1, z1, t, col] of barriers) {
      fillBox(x0, 1, z0, x1, t === 'wood' ? 2 : 1, z1, t, col);
      if (t === 'concrete') {
        // Low tactical wall height 2 at edges for duck/slide peeking
        setVox(x0, 2, z0, 'concrete', 0xd6a637); // amber hazard top accent!
      }
    }

    // Perimeter alley barricades & extra crates
    fillBox(3, 1, 23, 3, 2, 24, 'wood', 0xb4844e);
    fillBox(44, 1, 23, 44, 2, 24, 'wood', 0xb4844e);
    fillBox(23, 1, 3, 24, 2, 3, 'wood', 0xb4844e);
    fillBox(23, 1, 44, 24, 2, 44, 'wood', 0xb4844e);

    // Tall outer urban perimeter facade walls (indestructible border)
    for (let x = 0; x < WORLD_W; x++) {
      for (let z = 0; z < WORLD_D; z++) {
        if (x === 0 || x === WORLD_W - 1 || z === 0 || z === WORLD_D - 1) {
          const isPillar = x % 6 === 0 || z % 6 === 0;
          const topY = isPillar ? 9 : 6 + ((x + z) % 2);
          for (let y = 1; y <= topY; y++) {
            const col = isPillar ? 0x5c646d : (y <= 2 ? 0x6f7780 : 0x7c858f);
            setVox(x, y, z, 'border', col);
          }
        }
      }
    }

    // Group voxels by type into InstancedMeshes for minimal draw calls
    const byType = new Map<VoxelType, Array<{ x: number; y: number; z: number; type: VoxelType; color: number }>>();
    for (const v of raw) {
      if (v.x < 0) continue;
      const arr = byType.get(v.type) ?? [];
      arr.push(v);
      byType.set(v.type, arr);
    }

    const brickTex = createVoxelTexture('brick', maxAnisotropy);
    const concreteTex = createVoxelTexture('concrete', maxAnisotropy);
    const woodTex = createVoxelTexture('wood', maxAnisotropy);
    const asphaltTex = createVoxelTexture('asphalt', maxAnisotropy);
    const glassTex = createVoxelTexture('glass', maxAnisotropy);
    this.textures.push(brickTex, concreteTex, woodTex, asphaltTex, glassTex);

    const matMap: Record<VoxelType, THREE.MeshLambertMaterial> = {
      ground: new THREE.MeshLambertMaterial({ map: concreteTex }),
      asphalt: new THREE.MeshLambertMaterial({ map: asphaltTex }),
      border: new THREE.MeshLambertMaterial({ map: concreteTex }),
      concrete: new THREE.MeshLambertMaterial({ map: concreteTex }),
      brick: new THREE.MeshLambertMaterial({ map: brickTex }),
      wood: new THREE.MeshLambertMaterial({ map: woodTex }),
      glass: new THREE.MeshLambertMaterial({
        map: glassTex,
        transparent: true,
        opacity: 0.56,
      }),
    };

    for (const [type, list] of byType.entries()) {
      const mat = matMap[type];
      this.materials.push(mat);
      const mesh = new THREE.InstancedMesh(this.geometry, mat, list.length);
      mesh.castShadow = enableShadows && type !== 'ground' && type !== 'asphalt' && type !== 'glass';
      mesh.receiveShadow = enableShadows;
      mesh.frustumCulled = false;

      for (let i = 0; i < list.length; i++) {
        const v = list[i];
        const baseColor = new THREE.Color(v.color);
        _dummy.position.set(v.x - HALF_W + 0.5, v.y + 0.5, v.z - HALF_D + 0.5);
        _dummy.scale.set(1, 1, 1);
        _dummy.rotation.set(0, 0, 0);
        _dummy.updateMatrix();
        mesh.setMatrixAt(i, _dummy.matrix);
        mesh.setColorAt(i, baseColor);

        const maxHp = VOXEL_MAX_HP[type];
        const nk = numKey(v.x, v.y, v.z);
        this.voxels.set(nk, {
          x: v.x,
          y: v.y,
          z: v.z,
          type,
          hp: maxHp,
          maxHp,
          baseColor,
          instanceIndex: i,
        });
        this.solidGrid[nk] = 1;
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.meshes.set(type, mesh);
      this.group.add(mesh);
    }
  }

  public getVoxel(x: number, y: number, z: number): VoxelEntry | undefined {
    if (x < 0 || x >= WORLD_W || y < 0 || y >= WORLD_H || z < 0 || z >= WORLD_D) {
      return undefined;
    }
    return this.voxels.get(numKey(x, y, z));
  }

  public isSolid(x: number, y: number, z: number): boolean {
    if (x < 0 || x >= WORLD_W || y < 0 || y >= WORLD_H || z < 0 || z >= WORLD_D) {
      return false;
    }
    return this.solidGrid[x + y * WORLD_W + z * WORLD_W * WORLD_H] === 1;
  }

  public worldToVoxel(wx: number, wy: number, wz: number): [number, number, number] {
    return [
      Math.floor(wx + HALF_W),
      Math.floor(wy),
      Math.floor(wz + HALF_D),
    ];
  }

  public voxelToWorldCenter(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(x - HALF_W + 0.5, y + 0.5, z - HALF_D + 0.5);
  }

  public damageVoxel(
    x: number,
    y: number,
    z: number,
    dmg: number,
  ): { broken: boolean; changed: boolean; type: VoxelType | null; hp: number; color: number } {
    const entry = this.getVoxel(x, y, z);
    if (!entry || entry.hp <= 0 || !Number.isFinite(entry.maxHp)) {
      return { broken: false, changed: false, type: entry?.type ?? null, hp: entry?.hp ?? 0, color: 0 };
    }
    const nextHp = Math.max(0, entry.hp - dmg);
    return this.setVoxelHp(entry, nextHp);
  }

  public setVoxelHpByKey(key: string, hp: number): boolean {
    const [x, y, z] = unpackKey(key);
    const entry = this.getVoxel(x, y, z);
    if (!entry || !Number.isFinite(entry.maxHp)) return false;
    return this.setVoxelHp(entry, Math.max(0, Math.min(entry.maxHp, hp))).changed;
  }

  private setVoxelHp(
    entry: VoxelEntry,
    nextHp: number,
  ): { broken: boolean; changed: boolean; type: VoxelType; hp: number; color: number } {
    if (nextHp === entry.hp) {
      return { broken: false, changed: false, type: entry.type, hp: entry.hp, color: entry.baseColor.getHex() };
    }
    const wasAlive = entry.hp > 0;
    entry.hp = nextHp;
    const mesh = this.meshes.get(entry.type);
    const key = packKey(entry.x, entry.y, entry.z);
    this.deltas.set(key, nextHp);

    if (nextHp <= 0) {
      if (wasAlive) this.brokenCount++;
      this.solidGrid[numKey(entry.x, entry.y, entry.z)] = 0;
      if (mesh) {
        _dummy.position.set(0, -999, 0);
        _dummy.scale.set(0, 0, 0);
        _dummy.updateMatrix();
        mesh.setMatrixAt(entry.instanceIndex, _dummy.matrix);
        mesh.instanceMatrix.addUpdateRange(entry.instanceIndex * 16, 16);
        mesh.instanceMatrix.needsUpdate = true;
      }
      return { broken: wasAlive, changed: true, type: entry.type, hp: 0, color: entry.baseColor.getHex() };
    }

    // Update crack/scorch darkening proportional to damage ratio
    if (mesh) {
      if (!wasAlive) {
        this.solidGrid[numKey(entry.x, entry.y, entry.z)] = 1;
        _dummy.position.set(entry.x - HALF_W + 0.5, entry.y + 0.5, entry.z - HALF_D + 0.5);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        mesh.setMatrixAt(entry.instanceIndex, _dummy.matrix);
        mesh.instanceMatrix.addUpdateRange(entry.instanceIndex * 16, 16);
        mesh.instanceMatrix.needsUpdate = true;
      }
      const ratio = entry.hp / entry.maxHp;
      const damageAmount = 1 - ratio;
      // Stepped crack readability (100% -> <66% -> <33%)
      const blend = damageAmount < 0.34 ? damageAmount * 0.5 : damageAmount < 0.67 ? 0.38 : 0.64;
      _tempColor.copy(entry.baseColor).lerp(_scorchColor, blend);
      mesh.setColorAt(entry.instanceIndex, _tempColor);
      if (mesh.instanceColor) {
        mesh.instanceColor.addUpdateRange(entry.instanceIndex * 3, 3);
        mesh.instanceColor.needsUpdate = true;
      }
    }

    return { broken: false, changed: true, type: entry.type, hp: nextHp, color: entry.baseColor.getHex() };
  }

  public getDeltas(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, v] of this.deltas.entries()) {
      out[k] = v;
    }
    return out;
  }

  public applyDeltas(deltas: Record<string, number>): void {
    for (const [k, hp] of Object.entries(deltas)) {
      this.setVoxelHpByKey(k, hp);
    }
  }

  public reset(): void {
    this.deltas.clear();
    this.brokenCount = 0;
    for (const entry of this.voxels.values()) {
      if (!Number.isFinite(entry.maxHp)) continue;
      if (entry.hp !== entry.maxHp) {
        entry.hp = entry.maxHp;
        this.solidGrid[numKey(entry.x, entry.y, entry.z)] = 1;
        const mesh = this.meshes.get(entry.type);
        if (mesh) {
          _dummy.position.set(entry.x - HALF_W + 0.5, entry.y + 0.5, entry.z - HALF_D + 0.5);
          _dummy.scale.set(1, 1, 1);
          _dummy.updateMatrix();
          mesh.setMatrixAt(entry.instanceIndex, _dummy.matrix);
          mesh.setColorAt(entry.instanceIndex, entry.baseColor);
          mesh.instanceMatrix.needsUpdate = true;
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        }
      }
    }
  }

  /** Fast 3D DDA voxel raycast (Amanatides & Woo) with flat array lookup, early bounds exit & optional skip set */
  public raycastInto(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    out: VoxelRaycastHit,
    skipKeys?: Set<number>,
  ): VoxelRaycastHit | null {
    const ox = origin.x + HALF_W;
    const oy = origin.y;
    const oz = origin.z + HALF_D;

    let x = Math.floor(ox);
    let y = Math.floor(oy);
    let z = Math.floor(oz);

    const stepX = dir.x > 0 ? 1 : -1;
    const stepY = dir.y > 0 ? 1 : -1;
    const stepZ = dir.z > 0 ? 1 : -1;

    const tDeltaX = dir.x !== 0 ? Math.abs(1 / dir.x) : Infinity;
    const tDeltaY = dir.y !== 0 ? Math.abs(1 / dir.y) : Infinity;
    const tDeltaZ = dir.z !== 0 ? Math.abs(1 / dir.z) : Infinity;

    let tMaxX = dir.x !== 0 ? ((dir.x > 0 ? x + 1 - ox : ox - x) * tDeltaX) : Infinity;
    let tMaxY = dir.y !== 0 ? ((dir.y > 0 ? y + 1 - oy : oy - y) * tDeltaY) : Infinity;
    let tMaxZ = dir.z !== 0 ? ((dir.z > 0 ? z + 1 - oz : oz - z) * tDeltaZ) : Infinity;

    let dist = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let entered = false;
    const grid = this.solidGrid;
    const maxSteps = Math.min(140, Math.ceil(maxDist * 1.8) + 2);

    for (let i = 0; i < maxSteps; i++) {
      const inside = x >= 0 && x < WORLD_W && y >= 0 && y < WORLD_H && z >= 0 && z < WORLD_D;
      if (inside) {
        entered = true;
        const nk = x + y * WORLD_W + z * WORLD_W * WORLD_H;
        if (grid[nk] === 1 && (!skipKeys || !skipKeys.has(nk))) {
          const entry = this.voxels.get(nk);
          if (entry && entry.hp > 0) {
            out.x = x;
            out.y = y;
            out.z = z;
            out.nx = nx;
            out.ny = ny;
            out.nz = nz;
            out.distance = dist;
            out.point.set(
              origin.x + dir.x * dist,
              origin.y + dir.y * dist,
              origin.z + dir.z * dist,
            );
            out.entry = entry;
            return out;
          }
        }
      } else if (entered) {
        // Exited the voxel grid after traversing it — no further voxel can be hit
        return null;
      }

      if (tMaxX < tMaxY) {
        if (tMaxX < tMaxZ) {
          dist = tMaxX;
          if (dist > maxDist) return null;
          x += stepX;
          tMaxX += tDeltaX;
          nx = -stepX; ny = 0; nz = 0;
        } else {
          dist = tMaxZ;
          if (dist > maxDist) return null;
          z += stepZ;
          tMaxZ += tDeltaZ;
          nx = 0; ny = 0; nz = -stepZ;
        }
      } else {
        if (tMaxY < tMaxZ) {
          dist = tMaxY;
          if (dist > maxDist) return null;
          y += stepY;
          tMaxY += tDeltaY;
          nx = 0; ny = -stepY; nz = 0;
        } else {
          dist = tMaxZ;
          if (dist > maxDist) return null;
          z += stepZ;
          tMaxZ += tDeltaZ;
          nx = 0; ny = 0; nz = -stepZ;
        }
      }
    }
    return null;
  }

  public raycast(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): VoxelRaycastHit | null {
    const tmp: VoxelRaycastHit = {
      x: 0,
      y: 0,
      z: 0,
      nx: 0,
      ny: 0,
      nz: 0,
      distance: 0,
      point: new THREE.Vector3(),
      entry: undefined as unknown as VoxelEntry,
    };
    return this.raycastInto(origin, dir, maxDist, tmp);
  }

  public dispose(): void {
    this.geometry.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}
