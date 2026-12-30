import * as THREE from 'three';
import type { MoveState, WeaponId } from './types';

function makeMat(color: number, roughness: number, metalness: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function makeCharMat(color: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color });
}

const _sharedHpGeo = new THREE.PlaneGeometry(1, 1);
const _sharedHpBgMat = new THREE.MeshBasicMaterial({
  color: 0x0f1720,
  transparent: true,
  opacity: 0.78,
  depthTest: false,
});

function addBox(
  parent: THREE.Object3D,
  w: number, h: number, d: number,
  x: number, y: number, z: number,
  mat: THREE.Material,
  rx = 0, ry = 0, rz = 0,
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

/**
 * Composite 6-10 part first-person 3D weapon viewmodel.
 * Barrel points down -Z (camera forward direction).
 */
export function createWeaponViewModel(weaponId: WeaponId): {
  group: THREE.Group;
  muzzleLocal: THREE.Vector3;
} {
  const group = new THREE.Group();

  const steel = makeMat(0x2a3138, 0.34, 0.85);
  const darkMetal = makeMat(0x1b2026, 0.42, 0.78);
  const polymer = makeMat(0x24282e, 0.78, 0.08);
  const walnut = makeMat(0x7c4a26, 0.68, 0.04);
  const olive = makeMat(0x4b5842, 0.65, 0.14);
  const opticGlass = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0c4a6e,
    emissiveIntensity: 0.45,
    roughness: 0.12,
    metalness: 0.9,
  });
  const amberSight = new THREE.MeshBasicMaterial({ color: 0xf59e0b });

  let muzzleLocal = new THREE.Vector3(0, 0.025, -0.78);

  if (weaponId === 'ak47') {
    // Receiver + top dust cover
    addBox(group, 0.068, 0.085, 0.38, 0, 0, -0.05, steel);
    addBox(group, 0.058, 0.032, 0.32, 0, 0.045, -0.02, darkMetal);
    // Wooden stock
    addBox(group, 0.056, 0.095, 0.28, 0, -0.032, 0.28, walnut, -0.1, 0, 0);
    // Wooden handguard
    addBox(group, 0.062, 0.068, 0.22, 0, 0.008, -0.34, walnut);
    // Barrel + gas tube + front sight
    addBox(group, 0.024, 0.024, 0.36, 0, 0.015, -0.58, darkMetal);
    addBox(group, 0.02, 0.02, 0.2, 0, 0.046, -0.46, steel);
    addBox(group, 0.016, 0.055, 0.018, 0, 0.055, -0.68, darkMetal);
    // Curved banana magazine
    addBox(group, 0.042, 0.19, 0.082, 0, -0.12, -0.18, steel, 0.28, 0, 0);
    // Pistol grip
    addBox(group, 0.042, 0.12, 0.055, 0, -0.095, 0.07, polymer, -0.25, 0, 0);
    muzzleLocal = new THREE.Vector3(0, 0.02, -0.79);
  } else if (weaponId === 'm4a1') {
    // Upper/lower receiver
    addBox(group, 0.064, 0.082, 0.34, 0, 0.005, -0.04, steel);
    // Railed handguard
    addBox(group, 0.06, 0.062, 0.28, 0, 0.012, -0.34, darkMetal);
    // Barrel + suppressor/flash hider
    addBox(group, 0.022, 0.022, 0.32, 0, 0.015, -0.6, darkMetal);
    // Collapsible stock
    addBox(group, 0.03, 0.03, 0.22, 0, 0.012, 0.24, darkMetal);
    addBox(group, 0.05, 0.11, 0.1, 0, -0.018, 0.32, polymer);
    // Straight tactical magazine
    addBox(group, 0.04, 0.17, 0.072, 0, -0.11, -0.15, darkMetal, 0.12, 0, 0);
    // Holographic sight housing + glowing dot
    addBox(group, 0.054, 0.045, 0.085, 0, 0.072, -0.06, darkMetal);
    addBox(group, 0.036, 0.028, 0.01, 0, 0.074, -0.09, opticGlass);
    addBox(group, 0.008, 0.008, 0.008, 0, 0.074, -0.06, amberSight);
    // Pistol grip
    addBox(group, 0.04, 0.11, 0.05, 0, -0.09, 0.06, polymer, -0.22, 0, 0);
    muzzleLocal = new THREE.Vector3(0, 0.018, -0.78);
  } else if (weaponId === 'mp5') {
    // Compact receiver
    addBox(group, 0.06, 0.078, 0.3, 0, 0, -0.03, steel);
    // Rounded polymer forend
    addBox(group, 0.056, 0.062, 0.18, 0, -0.004, -0.26, polymer);
    // Short barrel + cocking tube
    addBox(group, 0.022, 0.022, 0.18, 0, 0.012, -0.4, darkMetal);
    addBox(group, 0.024, 0.024, 0.22, 0, 0.045, -0.24, darkMetal);
    // Curved slim magazine
    addBox(group, 0.032, 0.165, 0.054, 0, -0.11, -0.14, darkMetal, 0.22, 0, 0);
    // Compact wire stock
    addBox(group, 0.048, 0.09, 0.04, 0, -0.01, 0.22, polymer);
    addBox(group, 0.014, 0.016, 0.16, 0.026, 0.02, 0.14, steel);
    addBox(group, 0.014, 0.016, 0.16, -0.026, 0.02, 0.14, steel);
    // Grip
    addBox(group, 0.038, 0.1, 0.048, 0, -0.088, 0.06, polymer, -0.2, 0, 0);
    // Small reflex dot
    addBox(group, 0.012, 0.028, 0.02, 0, 0.062, -0.34, darkMetal);
    muzzleLocal = new THREE.Vector3(0, 0.015, -0.52);
  } else if (weaponId === 'm870') {
    // Heavy receiver
    addBox(group, 0.072, 0.09, 0.3, 0, 0, -0.04, steel);
    // Walnut stock
    addBox(group, 0.058, 0.105, 0.3, 0, -0.038, 0.26, walnut, -0.14, 0, 0);
    // Long barrel + under-tube magazine
    addBox(group, 0.032, 0.032, 0.56, 0, 0.028, -0.44, darkMetal);
    addBox(group, 0.028, 0.028, 0.44, 0, -0.014, -0.38, steel);
    // Wood pump forend
    addBox(group, 0.068, 0.064, 0.22, 0, -0.022, -0.34, walnut);
    // Front bead sight
    addBox(group, 0.012, 0.018, 0.012, 0, 0.05, -0.7, amberSight);
    // Pistol grip bridge
    addBox(group, 0.046, 0.08, 0.07, 0, -0.065, 0.09, walnut, -0.3, 0, 0);
    muzzleLocal = new THREE.Vector3(0, 0.026, -0.74);
  } else {
    // AWP - Olive chassis + long fluted barrel + large sniper scope
    addBox(group, 0.068, 0.09, 0.44, 0, -0.01, -0.02, olive);
    addBox(group, 0.058, 0.11, 0.32, 0, -0.022, 0.32, olive);
    addBox(group, 0.062, 0.04, 0.16, 0, 0.038, 0.28, darkMetal); // cheek rest
    // Heavy barrel + muzzle brake
    addBox(group, 0.028, 0.028, 0.62, 0, 0.022, -0.52, darkMetal);
    addBox(group, 0.042, 0.038, 0.09, 0, 0.022, -0.85, steel);
    // Scope rings + long optic tube + lenses
    addBox(group, 0.024, 0.048, 0.028, 0, 0.06, -0.14, darkMetal);
    addBox(group, 0.024, 0.048, 0.028, 0, 0.06, 0.02, darkMetal);
    addBox(group, 0.056, 0.056, 0.32, 0, 0.095, -0.06, darkMetal);
    addBox(group, 0.072, 0.072, 0.08, 0, 0.095, -0.24, steel);
    addBox(group, 0.06, 0.06, 0.01, 0, 0.095, -0.282, opticGlass);
    // Bolt handle + mag
    addBox(group, 0.06, 0.016, 0.016, 0.052, 0.018, 0.06, steel);
    addBox(group, 0.044, 0.1, 0.078, 0, -0.09, -0.14, darkMetal);
    muzzleLocal = new THREE.Vector3(0, 0.022, -0.92);
  }

  return { group, muzzleLocal };
}

export interface CharacterModel {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  headMesh: THREE.Mesh;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
  weaponProxy: THREE.Group;
  nameSprite: THREE.Sprite;
  hpBarGroup: THREE.Group;
  hpFillMesh: THREE.Mesh;
  hpFillMat: THREE.MeshBasicMaterial;
  hpCanvas: HTMLCanvasElement;
  hpTex: THREE.CanvasTexture;
  lastHp: number;
  lastName: string;
}

export function createCharacterModel(
  displayName: string,
  accentHex: number,
  isBot: boolean,
): CharacterModel {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  const suitMat = makeCharMat(isBot ? 0x3b444e : 0x26323e);
  const vestMat = makeCharMat(accentHex);
  const helmetMat = makeCharMat(0x1f2730);
  const visorMat = new THREE.MeshLambertMaterial({
    color: isBot ? 0xf59e0b : 0x38bdf8,
    emissive: isBot ? 0x92400e : 0x075985,
    emissiveIntensity: 0.45,
  });
  const bootMat = makeCharMat(0x181c20);
  const skinMat = makeCharMat(0xdcb898);

  // Legs (pivot at hip y = 0.82)
  const legGeo = new THREE.BoxGeometry(0.22, 0.74, 0.24);
  legGeo.translate(0, -0.37, 0);
  const leftLeg = new THREE.Mesh(legGeo, suitMat);
  leftLeg.position.set(-0.15, 0.82, 0);
  leftLeg.castShadow = true;
  bodyPivot.add(leftLeg);

  const leftBoot = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.16, 0.3), bootMat);
  leftBoot.position.set(0, -0.74, -0.04);
  leftLeg.add(leftBoot);

  const rightLeg = new THREE.Mesh(legGeo, suitMat);
  rightLeg.position.set(0.15, 0.82, 0);
  rightLeg.castShadow = true;
  bodyPivot.add(rightLeg);

  const rightBoot = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.16, 0.3), bootMat);
  rightBoot.position.set(0, -0.74, -0.04);
  rightLeg.add(rightBoot);

  // Torso + tactical vest (accent color for high contrast against daylight urban voxels!)
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.68, 0.32), suitMat);
  torso.position.set(0, 1.14, 0);
  torso.castShadow = true;
  bodyPivot.add(torso);

  const vest = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.5, 0.36), vestMat);
  vest.position.set(0, 1.16, 0);
  vest.castShadow = true;
  bodyPivot.add(vest);

  // Shoulder pads
  addBox(bodyPivot, 0.16, 0.16, 0.28, -0.35, 1.38, 0, vestMat);
  addBox(bodyPivot, 0.16, 0.16, 0.28, 0.35, 1.38, 0, vestMat);

  // Head + tactical helmet + visor
  const headMesh = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.36, 0.36), skinMat);
  headMesh.position.set(0, 1.66, 0);
  headMesh.castShadow = true;
  bodyPivot.add(headMesh);

  const helmet = new THREE.Mesh(new THREE.BoxGeometry(0.41, 0.2, 0.42), helmetMat);
  helmet.position.set(0, 0.12, 0.01);
  headMesh.add(helmet);

  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.1, 0.05), visorMat);
  visor.position.set(0, 0.02, -0.185);
  headMesh.add(visor);

  // Arms (pivot at shoulder y = 1.40)
  const armGeo = new THREE.BoxGeometry(0.18, 0.58, 0.18);
  armGeo.translate(0, -0.24, 0);
  const leftArm = new THREE.Mesh(armGeo, suitMat);
  leftArm.position.set(-0.37, 1.38, -0.05);
  leftArm.rotation.x = Math.PI * 0.36;
  bodyPivot.add(leftArm);

  const rightArm = new THREE.Mesh(armGeo, suitMat);
  rightArm.position.set(0.37, 1.38, -0.05);
  rightArm.rotation.x = Math.PI * 0.42;
  bodyPivot.add(rightArm);

  // Third-person weapon proxy
  const weaponProxy = new THREE.Group();
  const gunMat = makeCharMat(0x1f252b);
  addBox(weaponProxy, 0.07, 0.09, 0.62, 0, 0, -0.22, gunMat);
  addBox(weaponProxy, 0.05, 0.14, 0.07, 0, -0.08, -0.14, gunMat, 0.2, 0, 0);
  weaponProxy.position.set(0.24, 1.24, -0.35);
  bodyPivot.add(weaponProxy);

  // Static name canvas sprite (redrawn ONLY when name changes — zero GPU upload on bullet hit!)
  const hpCanvas = document.createElement('canvas');
  hpCanvas.width = 256;
  hpCanvas.height = 48;
  const hpTex = new THREE.CanvasTexture(hpCanvas);
  hpTex.colorSpace = THREE.SRGBColorSpace;
  const spriteMat = new THREE.SpriteMaterial({ map: hpTex, transparent: true, depthTest: false });
  const nameSprite = new THREE.Sprite(spriteMat);
  nameSprite.scale.set(1.65, 0.31, 1);
  nameSprite.position.set(0, 2.34, 0);
  root.add(nameSprite);

  // Zero-upload 3D HP bar (scales a shared quad mesh on damage — 0.001ms, zero canvas redraw!)
  const hpBarGroup = new THREE.Group();
  hpBarGroup.position.set(0, 2.13, 0);
  const hpBgMesh = new THREE.Mesh(_sharedHpGeo, _sharedHpBgMat);
  hpBgMesh.scale.set(1.38, 0.11, 1);
  hpBgMesh.renderOrder = 998;
  const hpFillMat = new THREE.MeshBasicMaterial({ color: accentHex, depthTest: false });
  const hpFillMesh = new THREE.Mesh(_sharedHpGeo, hpFillMat);
  hpFillMesh.scale.set(1.3, 0.068, 1);
  hpFillMesh.position.z = 0.001;
  hpFillMesh.renderOrder = 999;
  hpBarGroup.add(hpBgMesh, hpFillMesh);
  root.add(hpBarGroup);

  const model: CharacterModel = {
    root,
    bodyPivot,
    headMesh,
    leftLeg,
    rightLeg,
    leftArm,
    rightArm,
    weaponProxy,
    nameSprite,
    hpBarGroup,
    hpFillMesh,
    hpFillMat,
    hpCanvas,
    hpTex,
    lastHp: -1,
    lastName: '',
  };

  updateCharacterNameplate(model, displayName, 150, accentHex);
  return model;
}

export function updateCharacterNameplate(
  model: CharacterModel,
  displayName: string,
  hp: number,
  accentHex: number,
): void {
  const clamped = Math.max(0, Math.min(150, Math.round(hp)));

  // Only redraw static name texture if the name actually changed
  if (model.lastName !== displayName) {
    model.lastName = displayName;
    const ctx = model.hpCanvas.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 48);
    ctx.fillStyle = 'rgba(15, 23, 32, 0.78)';
    ctx.fillRect(18, 4, 220, 40);
    ctx.font = '700 21px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.fillText(displayName.slice(0, 14), 128, 31);
    model.hpTex.needsUpdate = true;
  }

  // Zero-cost HP bar scale update (no canvas draw, no texture upload!)
  if (model.lastHp !== clamped) {
    model.lastHp = clamped;
    const ratio = clamped / 150;
    model.hpFillMesh.visible = ratio > 0;
    model.hpFillMesh.scale.x = Math.max(0.001, 1.3 * ratio);
    model.hpFillMesh.position.x = -0.65 * (1 - ratio);
    model.hpFillMat.color.setHex(ratio > 0.5 ? accentHex : ratio > 0.25 ? 0xf59e0b : 0xef4444);
  }
}

export function animateCharacterPose(
  model: CharacterModel,
  state: MoveState,
  time: number,
  speedRatio: number,
): void {
  if (state === 'dead') {
    model.root.visible = false;
    return;
  }
  model.root.visible = true;

  if (state === 'slide') {
    // Low tactical baseball slide!
    model.bodyPivot.position.y = -0.52;
    model.bodyPivot.rotation.x = 0.92;
    model.leftLeg.rotation.x = -1.1;
    model.rightLeg.rotation.x = -0.45;
    model.nameSprite.position.y = 1.54;
    model.hpBarGroup.position.y = 1.33;
  } else if (state === 'air') {
    model.bodyPivot.position.y = 0;
    model.bodyPivot.rotation.x = 0.08;
    model.leftLeg.rotation.x = 0.35;
    model.rightLeg.rotation.x = -0.35;
    model.nameSprite.position.y = 2.34;
    model.hpBarGroup.position.y = 2.13;
  } else if (state === 'run') {
    model.bodyPivot.position.y = Math.abs(Math.sin(time * 11)) * 0.05 * speedRatio;
    model.bodyPivot.rotation.x = 0.06 * speedRatio;
    const swing = Math.sin(time * 11) * 0.65 * speedRatio;
    model.leftLeg.rotation.x = swing;
    model.rightLeg.rotation.x = -swing;
    model.nameSprite.position.y = 2.34;
    model.hpBarGroup.position.y = 2.13;
  } else {
    model.bodyPivot.position.y = 0;
    model.bodyPivot.rotation.x = 0;
    model.leftLeg.rotation.x = 0;
    model.rightLeg.rotation.x = 0;
    model.nameSprite.position.y = 2.34;
    model.hpBarGroup.position.y = 2.13;
  }
}

export function disposeCharacterModel(model: CharacterModel): void {
  model.hpTex.dispose();
  model.hpFillMat.dispose();
  model.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (obj.geometry !== _sharedHpGeo) obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m !== _sharedHpBgMat && m !== model.hpFillMat) m.dispose();
      }
    }
    if (obj instanceof THREE.Sprite) {
      obj.material.dispose();
    }
  });
}
