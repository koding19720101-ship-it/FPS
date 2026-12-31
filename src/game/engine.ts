import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { soundEngine } from './audio';
import {
  animateCharacterPose,
  createCharacterModel,
  createWeaponViewModel,
  disposeCharacterModel,
  updateCharacterNameplate,
  type CharacterModel,
} from './models';
import { NetworkManager } from './network';
import {
  MATCH_DURATION_SEC,
  MAX_HEALTH,
  RESPAWN_SECONDS,
  TARGET_KILLS_DEFAULT,
  type GamePhase,
  type HudSnapshot,
  type KillFeedEntry,
  type MoveState,
  type PosPacket,
  type ReliablePacket,
  type ScoreboardRow,
  type TransportMode,
  type VoxelType,
  type WeaponId,
} from './types';
import { loadMouseSensitivity, saveMouseSensitivity } from './guestIdentity';
import { packKey, VoxelWorld, type VoxelEntry, type VoxelRaycastHit } from './voxelWorld';
import { WEAPON_BY_SLOT, WEAPONS } from './weapons';

// Pre-allocated scratch math helpers (zero GC inside animation loop / shooting)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _rayOrigin = new THREE.Vector3();
const _baseDir = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _muzzleWorld = new THREE.Vector3();
const _hitEnd = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _tmpColor = new THREE.Color();
const _voxelHit: VoxelRaycastHit = {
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
const _shotVoxelHits = new Map<number, { x: number; y: number; z: number; dmg: number }>();
const _curOrigin = new THREE.Vector3();
const _pelletBrokenKeys = new Set<number>();

const PLAYER_RADIUS = 0.34;
const STAND_HEIGHT = 1.78;
const SLIDE_HEIGHT = 0.96;
const STAND_EYE = 1.58;
const SLIDE_EYE = 0.84;
const BASE_FOV = 76;
const SLIDE_FOV_BOOST = 9;
const GRAVITY = 23.0;
const JUMP_VEL = 8.4;
const WALK_SPEED = 6.9;
const SPRINT_SPEED = 8.8;
const SLIDE_INITIAL_SPEED = 14.6;
const SLIDE_DURATION = 0.56;
const SLIDE_COOLDOWN = 0.85;
const SLIDE_CANCEL_BOOST = 1.15;

const BOT_NAMES = ['Ghost-01', 'Viper-02', 'Raven-03', 'Echo-04', 'Kestrel-05', 'Nova-06'];
const BOT_WEAPONS: WeaponId[] = ['ak47', 'm4a1', 'mp5', 'm870', 'awp'];
const ACCENT_COLORS = [0xef4444, 0xf97316, 0xec4899, 0xeab308, 0xa855f7, 0x06b6d4, 0x10b981, 0xf43f5e];

interface RemoteActor {
  uid: string;
  displayName: string;
  weaponId: WeaponId;
  hp: number;
  kills: number;
  deaths: number;
  assists: number;
  damageDealt: number;
  damageTaken: number;
  isBot: boolean;
  accentHex: number;
  model: CharacterModel;
  // Interpolation state
  targetPos: THREE.Vector3;
  pos: THREE.Vector3;
  targetYaw: number;
  yaw: number;
  pitch: number;
  moveState: MoveState;
  lastUpdate: number;
  lastLocalHitAt?: number;
  pingMs: number;
  // Bot-only fields
  botTarget?: THREE.Vector3;
  botShootTimer?: number;
  botSlideTimer?: number;
  botRespawnTimer?: number;
  botStrafeDir?: number;
  botStrafeTimer?: number;
  botVy?: number;
}

const MAX_TRACER_LINES = 16;

export interface EngineCallbacks {
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onPhaseChange: (phase: GamePhase) => void;
  onMatchEnded: (winnerName: string, winnerKills: number, scoreboard: ScoreboardRow[]) => void;
}

export class FpsGameEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private world: VoxelWorld;
  private isSoftwareGl: boolean;
  private isLowPower: boolean;
  private callbacks: EngineCallbacks;
  private network: NetworkManager | null = null;

  private phase: GamePhase = 'lobby';
  private localUid = 'local-player';
  private localName = 'Player';
  private isOfflineBots = true;
  private targetKills = TARGET_KILLS_DEFAULT;
  private roundNumber = 1;
  private timeRemaining = MATCH_DURATION_SEC;

  // Rendering loop management
  private frameId = 0;
  private disposed = false;
  private lastTime = 0;
  private accumulator = 0;
  private elapsed = 0;
  private hudEmitAccum = 0;
  private posSendAccum = 0;

  // Local player physics state
  private pos = new THREE.Vector3(0, 1.05, 18);
  private vel = new THREE.Vector3();
  private yaw = 0;
  private pitch = -0.02;
  private grounded = true;
  private currentEye = STAND_EYE;
  private currentFov = BASE_FOV;
  private cameraRoll = 0;
  private hp = MAX_HEALTH;
  private kills = 0;
  private deaths = 0;
  private localDamageDealt = 0;
  private localDamageTaken = 0;
  private localAssists = 0;
  private recentDamagers = new Map<string, Set<string>>();
  private recentKillKeys = new Set<string>();
  private isDead = false;
  private respawnTimer = 0;
  private killerName = '';
  private killerWeapon: WeaponId | null = null;
  private lastHurtDir: number | null = null;
  private damageFlash = 0;

  // Slide & Slide-Cancel Jump state
  private isSliding = false;
  private slideTimer = 0;
  private slideCooldown = 0;
  private slideDir = new THREE.Vector3();

  // Weapon state
  private weaponId: WeaponId = 'ak47';
  private ammoByWeapon: Record<WeaponId, number> = {
    ak47: WEAPONS.ak47.magSize,
    m4a1: WEAPONS.m4a1.magSize,
    mp5: WEAPONS.mp5.magSize,
    m870: WEAPONS.m870.magSize,
    awp: WEAPONS.awp.magSize,
  };
  private fireCooldown = 0;
  private isReloading = false;
  private reloadTimer = 0;
  private isAds = false;
  private recoilKickPitch = 0;
  private recoilKickYaw = 0;
  private viewModelHolder = new THREE.Group();
  private activeViewModel: { group: THREE.Group; muzzleLocal: THREE.Vector3 } | null = null;
  private muzzleFlash: THREE.Group;
  private muzzleFlashTimer = 0;
  private weaponRecoilOffset = 0;
  private bobPhase = 0;
  private footstepTimer = 0;

  // Hitmarker & killfeed
  private hitMarkerType: HudSnapshot['hitMarkerType'] = 'none';
  private hitMarkerTimer = 0;
  private killFeed: KillFeedEntry[] = [];

  // Input state
  private keys: Record<string, boolean> = {};
  private firing = false;
  private isPointerLocked = false;
  private pointerLockCooldownUntil = 0;
  private pointerLockFallback = false;
  private pointerLockBlocked = false;
  private pointerLockRetryCount = 0;
  private lastFallbackX: number | null = null;
  private lastFallbackY: number | null = null;
  private cursorNormX: number | null = null;
  private mouseSensitivity = loadMouseSensitivity();
  private touchMoveX = 0;
  private touchMoveZ = 0;
  private mouseAdsHeld = false;
  private lastTouchPointerAt = 0;

  // Entities & single-draw-call line-only tracers (ZERO bullet/debris physics)
  private actors = new Map<string, RemoteActor>();
  private tracerLines!: THREE.LineSegments;
  private tracerPosAttr!: THREE.BufferAttribute;
  private tracerColAttr!: THREE.BufferAttribute;
  private tracerLife = new Float32Array(MAX_TRACER_LINES);
  private tracerCursor = 0;
  private activeTracerCount = 0;

  // Network telemetry
  private pingMs = 0;
  private peerPings: Record<string, number> = {};
  private transportMode: TransportMode = 'offline';
  private peerCount = 0;
  private botCountTarget = 5;

  constructor(container: HTMLElement, callbacks: EngineCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    // Detect software WebGL / mobile low-power devices for smooth FPS
    this.isSoftwareGl = (() => {
      try {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
        const gpu = String(gl.getParameter(param));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    const isCoarseMobile =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(pointer: coarse)').matches || /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
    this.isLowPower = this.isSoftwareGl || isCoarseMobile;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xaed0ea);
    this.scene.fog = new THREE.FogExp2(0xb8d4e8, 0.0145);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(BASE_FOV, width / height, 0.08, 220);
    this.scene.add(this.camera);

    // Weapon viewmodel attached to camera
    this.viewModelHolder.position.set(0.24, -0.22, -0.32);
    this.camera.add(this.viewModelHolder);

    // Zero-light-cost emissive muzzle flash attached to viewmodel (avoids dynamic PointLight shading hitch on shot)
    this.muzzleFlash = new THREE.Group();
    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffd166,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    const flashA = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.032, 0.032), flashMat);
    const flashB = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.16, 0.032), flashMat);
    this.muzzleFlash.add(flashA, flashB);
    this.muzzleFlash.visible = false;
    this.viewModelHolder.add(this.muzzleFlash);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isLowPower,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.setPixelRatio(this.isLowPower ? 1 : Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isLowPower;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const canvas = this.renderer.domElement;
    canvas.tabIndex = 0;
    canvas.draggable = false;
    canvas.style.outline = 'none';
    canvas.style.cursor = 'crosshair';
    canvas.style.userSelect = 'none';
    canvas.style.webkitUserSelect = 'none';
    canvas.style.touchAction = 'none';
    container.appendChild(canvas);

    // Studio environment map only on capable desktop GPUs (cuts startup & per-pixel cost on mobile/software)
    if (!this.isLowPower) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
    }

    // Daylight urban 3-point lighting rig
    const hemi = new THREE.HemisphereLight(0xd8ecff, 0x6b675f, this.isLowPower ? 1.15 : 0.85);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff1d6, this.isLowPower ? 1.35 : 1.55);
    sun.position.set(28, 46, 24);
    sun.castShadow = !this.isLowPower;
    sun.shadow.mapSize.width = 1024;
    sun.shadow.mapSize.height = 1024;
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 110;
    sun.shadow.camera.left = -30;
    sun.shadow.camera.right = 30;
    sun.shadow.camera.top = 30;
    sun.shadow.camera.bottom = -30;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x93c5fd, 0.45);
    rim.position.set(-24, 18, -22);
    this.scene.add(rim);

    // Build destructible urban voxel city (Lambert + optional shadows for high FPS)
    this.world = new VoxelWorld(this.isLowPower ? 1 : Math.min(4, this.renderer.capabilities.getMaxAnisotropy()), !this.isLowPower);
    this.scene.add(this.world.group);

    this.initVfxPools();
    this.equipWeapon(this.weaponId, false);
    this.bindEvents();
    this.spawnDemoBotsForLobby();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.lastTime = performance.now();
    this.tick();
  }

  public attachNetwork(net: NetworkManager): void {
    this.network = net;
    net.setWelcomeProvider(() => ({
      deltas: this.world.getDeltas(),
      status: this.phase === 'playing' || this.phase === 'paused' ? 'playing' : this.phase === 'ended' ? 'ended' : 'lobby',
      timeRemaining: this.timeRemaining,
      roundNumber: this.roundNumber,
    }));
  }

  public setLocalIdentity(uid: string, name: string): void {
    this.localUid = uid;
    this.localName = name;
  }

  public setTransportStatus(mode: TransportMode, peerCount: number): void {
    this.transportMode = mode;
    this.peerCount = peerCount;
  }

  public setPingStats(pingMs: number, peerPings: Record<string, number>): void {
    this.pingMs = pingMs;
    this.peerPings = peerPings;
    for (const [uid, p] of Object.entries(peerPings)) {
      const a = this.actors.get(uid);
      if (a) a.pingMs = p;
    }
  }

  public setMouseSensitivity(value: number): number {
    this.mouseSensitivity = saveMouseSensitivity(value);
    this.emitHud();
    return this.mouseSensitivity;
  }

  public getMouseSensitivity(): number {
    return this.mouseSensitivity;
  }

  // Mobile multi-touch control APIs
  public setTouchMove(x: number, z: number): void {
    this.touchMoveX = THREE.MathUtils.clamp(x, -1, 1);
    this.touchMoveZ = THREE.MathUtils.clamp(z, -1, 1);
  }

  public applyTouchLook(dx: number, dy: number): void {
    if (this.phase !== 'playing' || this.isDead) return;
    const spec = WEAPONS[this.weaponId];
    const adsMult = this.isAds ? (spec.hasScope ? 0.34 : 0.62) : 1.0;
    const sens = 0.0052 * this.mouseSensitivity * adsMult;
    this.yaw -= THREE.MathUtils.clamp(dx, -220, 220) * sens;
    this.pitch = THREE.MathUtils.clamp(this.pitch - THREE.MathUtils.clamp(dy, -220, 220) * sens, -Math.PI * 0.48, Math.PI * 0.48);
  }

  public setTouchFire(active: boolean): void {
    if (this.phase !== 'playing') {
      this.firing = false;
      return;
    }
    soundEngine.unlock();
    this.firing = active;
    if (active && !this.isDead) {
      this.tryFire();
    }
  }

  public toggleTouchAds(): void {
    if (this.phase !== 'playing' || this.isDead) return;
    this.isAds = !this.isAds;
    this.emitHud();
  }

  public triggerReload(): void {
    if (this.phase === 'playing' && !this.isDead) {
      this.startReload();
      this.emitHud();
    }
  }

  public triggerSlide(): void {
    if (this.phase === 'playing' && !this.isDead) {
      this.tryStartSlide();
    }
  }

  public triggerJumpOrSlideCancel(): void {
    if (this.phase === 'playing' && !this.isDead) {
      this.tryJumpOrSlideCancel();
    }
  }

  public setTargetKills(target: number): void {
    this.targetKills = target;
  }

  public applyVoxelDeltas(deltas: Record<string, number>, roundNumber: number): void {
    this.roundNumber = roundNumber;
    this.world.applyDeltas(deltas);
  }

  public startBotPractice(weaponId: WeaponId, botCount = 5): void {
    this.isOfflineBots = true;
    this.transportMode = 'offline';
    this.peerCount = 0;
    this.pingMs = 0;
    this.botCountTarget = botCount;
    this.roundNumber = 1;
    this.clearAllActors();
    this.world.reset();
    this.resetMatchState(weaponId);
    this.spawnBots(botCount);
    this.setPhase('playing');
    this.requestPointerLock();
  }

  public startMultiplayerMatch(weaponId: WeaponId, botCount: number, isHost: boolean, roundNumber = 1): void {
    this.isOfflineBots = false;
    this.botCountTarget = isHost ? botCount : 0;
    this.roundNumber = roundNumber;
    // Remove only old bots; keep connected human actors
    for (const [uid, actor] of this.actors.entries()) {
      if (actor.isBot) {
        this.scene.remove(actor.model.root);
        disposeCharacterModel(actor.model);
        this.actors.delete(uid);
      }
    }
    if (roundNumber >= 1) this.world.reset();
    this.resetMatchState(weaponId);
    if (isHost && botCount > 0) {
      this.spawnBots(botCount);
    }
    this.setPhase('playing');
    this.requestPointerLock();
  }

  public returnToLobby(): void {
    this.exitPointerLock();
    this.clearAllActors();
    this.world.reset();
    this.killFeed = [];
    this.spawnDemoBotsForLobby();
    this.setPhase('lobby');
  }

  public setPhase(next: GamePhase): void {
    this.phase = next;
    if (next === 'playing') {
      this.viewModelHolder.visible = true;
      this.lastFallbackX = null;
      this.lastFallbackY = null;
      this.cursorNormX = null;
      this.pointerLockRetryCount = 0;
      try {
        this.renderer.domElement.focus({ preventScroll: true });
      } catch {
        // Ignore focus errors
      }
    } else if (next === 'lobby' || next === 'room_lobby') {
      this.viewModelHolder.visible = false;
      this.isAds = false;
      this.firing = false;
      this.keys = {};
      this.touchMoveX = 0;
      this.touchMoveZ = 0;
      this.cursorNormX = null;
    } else if (next === 'paused' || next === 'ended') {
      this.firing = false;
      this.isAds = false;
      this.touchMoveX = 0;
      this.touchMoveZ = 0;
      this.cursorNormX = null;
    }
    this.callbacks.onPhaseChange(next);
    this.emitHud();
  }

  public resumeGame(): void {
    if (this.phase === 'paused') {
      this.setPhase('playing');
      this.requestPointerLock();
    }
  }

  public requestPointerLock(): void {
    soundEngine.unlock();
    const el = this.renderer.domElement;
    if (!el || !el.requestPointerLock || this.pointerLockBlocked) {
      this.pointerLockFallback = true;
      return;
    }
    if (document.hidden || document.pointerLockElement === el) return;
    const now = performance.now();
    if (now < this.pointerLockCooldownUntil) {
      this.pointerLockFallback = true;
      return;
    }
    try {
      const maybePromise = el.requestPointerLock() as unknown as Promise<void> | undefined;
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise
          .then(() => {
            this.pointerLockFallback = false;
            this.pointerLockBlocked = false;
            this.pointerLockRetryCount = 0;
          })
          .catch(() => {
            // Gracefully absorb Chromium / sandboxed iframe pointer-lock errors
            this.pointerLockFallback = true;
            this.pointerLockBlocked = true;
            this.pointerLockCooldownUntil = performance.now() + 800;
            this.emitHud();
          });
      }
      // Also mark fallback if browser silently ignores pointer lock inside an iframe
      window.setTimeout(() => {
        if (!this.disposed && this.phase === 'playing' && document.pointerLockElement !== el) {
          this.pointerLockFallback = true;
          this.emitHud();
        }
      }, 150);
    } catch {
      this.pointerLockFallback = true;
      this.pointerLockBlocked = true;
      this.pointerLockCooldownUntil = performance.now() + 800;
    }
  }

  public exitPointerLock(): void {
    const el = this.renderer.domElement;
    if (document.pointerLockElement === el && document.exitPointerLock) {
      this.pointerLockCooldownUntil = performance.now() + 500;
      try {
        document.exitPointerLock();
      } catch {
        // Ignore browser exit errors
      }
    }
  }

  public equipWeapon(id: WeaponId, playAudio = true): void {
    this.weaponId = id;
    this.isReloading = false;
    this.reloadTimer = 0;
    this.isAds = false;
    if (this.activeViewModel) {
      this.viewModelHolder.remove(this.activeViewModel.group);
      this.activeViewModel.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
    }
    this.activeViewModel = createWeaponViewModel(id);
    this.viewModelHolder.add(this.activeViewModel.group);
    if (playAudio) soundEngine.playReload();
    this.emitHud();
  }

  private resetMatchState(weaponId: WeaponId): void {
    this.hp = MAX_HEALTH;
    this.kills = 0;
    this.deaths = 0;
    this.localDamageDealt = 0;
    this.localDamageTaken = 0;
    this.localAssists = 0;
    this.recentDamagers.clear();
    for (const a of this.actors.values()) {
      a.kills = 0;
      a.deaths = 0;
      a.assists = 0;
      a.damageDealt = 0;
      a.damageTaken = 0;
    }
    this.isDead = false;
    this.respawnTimer = 0;
    this.killerName = '';
    this.killerWeapon = null;
    this.timeRemaining = MATCH_DURATION_SEC;
    this.damageFlash = 0;
    this.killFeed = [];
    this.ammoByWeapon = {
      ak47: WEAPONS.ak47.magSize,
      m4a1: WEAPONS.m4a1.magSize,
      mp5: WEAPONS.mp5.magSize,
      m870: WEAPONS.m870.magSize,
      awp: WEAPONS.awp.magSize,
    };
    this.equipWeapon(weaponId, false);
    this.respawnLocal();
  }

  private respawnLocal(): void {
    const sp = this.pickSafeSpawnPoint();
    this.pos.copy(sp);
    this.vel.set(0, 0, 0);
    this.hp = MAX_HEALTH;
    this.isDead = false;
    this.respawnTimer = 0;
    this.isSliding = false;
    this.slideTimer = 0;
    this.slideCooldown = 0;
    this.isAds = false;
    this.grounded = true;
    this.currentEye = STAND_EYE;
    this.ammoByWeapon[this.weaponId] = WEAPONS[this.weaponId].magSize;
    this.isReloading = false;
    this.reloadTimer = 0;
    // Face toward map center
    this.yaw = Math.atan2(this.pos.x, this.pos.z);
    this.pitch = 0;

    if (!this.isOfflineBots && this.network) {
      this.network.sendReliable({
        t: 'respawn',
        u: this.localUid,
        x: this.pos.x,
        y: this.pos.y,
        z: this.pos.z,
        ts: Date.now(),
      });
    }
  }

  private pickSafeSpawnPoint(): THREE.Vector3 {
    const clearSpawns = this.world.spawnPoints.filter(
      (sp) => !this.collidesBox(sp.x, sp.y + 0.05, sp.z, STAND_HEIGHT - 0.05),
    );
    const pool = clearSpawns.length > 0 ? clearSpawns : this.world.spawnPoints;

    let best = pool[0];
    let bestDist = -1;
    for (const sp of pool) {
      let minD = 999;
      for (const a of this.actors.values()) {
        if (a.moveState === 'dead') continue;
        const d = a.pos.distanceTo(sp);
        if (d < minD) minD = d;
      }
      if (minD > bestDist) {
        bestDist = minD;
        best = sp;
      }
    }

    // Only apply small jitter if the jittered position is also 100% collision-free
    for (let attempt = 0; attempt < 6; attempt++) {
      const candX = best.x + (Math.random() - 0.5) * 1.1;
      const candZ = best.z + (Math.random() - 0.5) * 1.1;
      if (!this.collidesBox(candX, best.y + 0.05, candZ, STAND_HEIGHT - 0.05)) {
        return new THREE.Vector3(candX, best.y, candZ);
      }
    }
    return best.clone();
  }

  private spawnDemoBotsForLobby(): void {
    this.clearAllActors();
    for (let i = 0; i < 4; i++) {
      this.createActor(`demo-${i}`, BOT_NAMES[i], BOT_WEAPONS[i % BOT_WEAPONS.length], true);
    }
  }

  private spawnBots(count: number): void {
    for (let i = 0; i < count; i++) {
      const uid = `bot-${i}`;
      const name = BOT_NAMES[i % BOT_NAMES.length];
      const wep = BOT_WEAPONS[i % BOT_WEAPONS.length];
      this.createActor(uid, name, wep, true);
    }
  }

  private createActor(uid: string, name: string, weaponId: WeaponId, isBot: boolean): RemoteActor {
    const existing = this.actors.get(uid);
    if (existing) return existing;
    const color = ACCENT_COLORS[this.actors.size % ACCENT_COLORS.length];
    const model = createCharacterModel(name, color, isBot);
    const sp = this.world.spawnPoints[this.actors.size % this.world.spawnPoints.length].clone();
    model.root.position.copy(sp);
    this.scene.add(model.root);

    const actor: RemoteActor = {
      uid,
      displayName: name,
      weaponId,
      hp: MAX_HEALTH,
      kills: 0,
      deaths: 0,
      assists: 0,
      damageDealt: 0,
      damageTaken: 0,
      isBot,
      accentHex: color,
      model,
      pos: sp.clone(),
      targetPos: sp.clone(),
      yaw: 0,
      targetYaw: 0,
      pitch: 0,
      moveState: 'idle',
      lastUpdate: performance.now(),
      pingMs: isBot ? 12 : (this.peerPings[uid] ?? 24),
      botTarget: this.world.botWaypoints[Math.floor(Math.random() * this.world.botWaypoints.length)].clone(),
      botShootTimer: 0.7 + Math.random() * 0.7,
      botSlideTimer: 4 + Math.random() * 5,
      botRespawnTimer: 0,
      botStrafeDir: Math.random() > 0.5 ? 1 : -1,
      botStrafeTimer: 1.5 + Math.random(),
      botVy: 0,
    };
    this.actors.set(uid, actor);
    return actor;
  }

  private clearAllActors(): void {
    for (const a of this.actors.values()) {
      this.scene.remove(a.model.root);
      disposeCharacterModel(a.model);
    }
    this.actors.clear();
  }

  public syncRosterPlayers(uids: string[]): void {
    const keep = new Set(uids);
    for (const [uid, a] of this.actors.entries()) {
      if (!a.isBot && !keep.has(uid)) {
        this.scene.remove(a.model.root);
        disposeCharacterModel(a.model);
        this.actors.delete(uid);
      }
    }
  }

  public handleRemotePos(pkt: PosPacket): void {
    if (pkt.u === this.localUid) return;
    const isBot = Boolean(pkt.bot);
    // Avoid overwriting our own local hosted bots
    if (isBot && this.network?.isHost) return;

    const now = performance.now();
    const actor = this.createActor(pkt.u, pkt.n, pkt.w, isBot);
    actor.displayName = pkt.n;
    actor.weaponId = pkt.w;

    const isRespawn = actor.moveState === 'dead' && pkt.s !== 'dead' && pkt.h >= MAX_HEALTH;
    const hitAge = actor.lastLocalHitAt ? now - actor.lastLocalHitAt : Infinity;
    const recentlyHitLocally = hitAge < (actor.hp <= 0 ? 1800 : 1200);
    if (isRespawn || !recentlyHitLocally || pkt.h < actor.hp || pkt.s === 'dead') {
      actor.hp = pkt.h;
    }
    if (isRespawn || !recentlyHitLocally || pkt.s === 'dead') {
      actor.moveState = pkt.s;
    }

    actor.targetPos.set(pkt.x, pkt.y, pkt.z);
    actor.targetYaw = pkt.yaw;
    actor.pitch = pkt.p;
    actor.lastUpdate = now;
    updateCharacterNameplate(actor.model, actor.displayName, actor.hp, actor.accentHex);
  }

  public handleReliablePacket(pkt: ReliablePacket): void {
    if (pkt.t === 'fire') {
      if (pkt.u === this.localUid) return;
      _v1.set(pkt.ox, pkt.oy, pkt.oz);
      _v2.set(pkt.dx, pkt.dy, pkt.dz);
      _v3.copy(_v1).addScaledVector(_v2, 55);
      this.spawnTracer(_v1, _v3, 0xffd080);
      const dist = _v1.distanceTo(this.pos);
      if (dist < 45) {
        soundEngine.playGunshot(pkt.w, Math.max(0.05, 0.25 * (1 - dist / 45)));
      }
    } else if (pkt.t === 'hit') {
      if (pkt.target === this.localUid && !this.isDead && (this.phase === 'playing' || this.phase === 'paused')) {
        const attacker = this.actors.get(pkt.from);
        this.applyLocalDamage(pkt.dmg, pkt.from, attacker?.displayName ?? pkt.fromName ?? 'Enemy', pkt.w, pkt.hs, attacker?.pos ?? null);
      } else if (this.network?.isHost && pkt.target.startsWith('bot-')) {
        const bot = this.actors.get(pkt.target);
        if (bot && (bot.moveState as string) !== 'dead') {
          bot.hp = Math.max(0, bot.hp - pkt.dmg);
          bot.damageTaken += pkt.dmg;
          updateCharacterNameplate(bot.model, bot.displayName, bot.hp, bot.accentHex);
          if (bot.hp <= 0) {
            const killTs = Date.now();
            const killKey = `${pkt.from}|${bot.uid}|${Math.floor(killTs / 1500)}`;
            if (!this.recentKillKeys.has(killKey)) {
              this.rememberKillKey(killKey);
              bot.moveState = 'dead';
              bot.deaths++;
              bot.botRespawnTimer = RESPAWN_SECONDS;
              const killerName = pkt.fromName ?? this.actors.get(pkt.from)?.displayName ?? 'Operator';
              this.addKillFeed(killerName, bot.displayName, pkt.w, pkt.hs);
              const killerActor = this.actors.get(pkt.from);
              if (killerActor) killerActor.kills++;
              this.network.sendReliable({
                t: 'kill',
                killer: pkt.from,
                killerName,
                victim: bot.uid,
                victimName: bot.displayName,
                w: pkt.w,
                hs: pkt.hs,
                ts: killTs,
              });
            }
          }
        }
      }
    } else if (pkt.t === 'kill') {
      const killKey = `${pkt.killer}|${pkt.victim}|${Math.floor(pkt.ts / 1500)}`;
      if (this.recentKillKeys.has(killKey)) return;
      this.rememberKillKey(killKey);

      this.addKillFeed(pkt.killerName, pkt.victimName, pkt.w, pkt.hs);
      if (pkt.killer === this.localUid) {
        this.kills++;
        if (!this.isOfflineBots && this.network) {
          void this.network.updateLocalScoreAndLoadout(this.kills, this.deaths, this.weaponId, this.hp);
        }
      } else {
        const killer = this.actors.get(pkt.killer);
        if (killer) killer.kills++;
      }

      const victim = this.actors.get(pkt.victim);
      if (victim) {
        if (victim.moveState !== 'dead') victim.deaths++;
        victim.hp = 0;
        victim.moveState = 'dead';
        victim.lastLocalHitAt = undefined;
        if (victim.isBot) {
          victim.botRespawnTimer = RESPAWN_SECONDS;
        }
        updateCharacterNameplate(victim.model, victim.displayName, 0, victim.accentHex);
      }

      const damagers = this.recentDamagers.get(pkt.victim);
      if (damagers) {
        damagers.delete(pkt.killer);
        for (const uid of damagers) {
          if (uid === this.localUid) {
            this.localAssists++;
          } else {
            const a = this.actors.get(uid);
            if (a) a.assists++;
          }
        }
        damagers.clear();
      }

      const killerKills =
        pkt.killer === this.localUid ? this.kills : (this.actors.get(pkt.killer)?.kills ?? 0);
      if ((this.isOfflineBots || this.network?.isHost) && killerKills >= this.targetKills) {
        this.finishMatch(pkt.killerName, killerKills);
      }
    } else if (pkt.t === 'respawn') {
      const a = this.actors.get(pkt.u);
      if (a) {
        a.hp = MAX_HEALTH;
        a.moveState = 'idle';
        a.lastLocalHitAt = undefined;
        a.pos.set(pkt.x, pkt.y, pkt.z);
        a.targetPos.set(pkt.x, pkt.y, pkt.z);
        updateCharacterNameplate(a.model, a.displayName, MAX_HEALTH, a.accentHex);
      }
    } else if (pkt.t === 'vdmg') {
      const [x, y, z] = pkt.k.split('_').map(Number);
      const res = this.world.damageVoxel(x, y, z, pkt.d);
      if (res.changed) {
        if (res.broken && res.type) {
          soundEngine.playVoxelBreak(res.type);
        }
        if (this.network?.isHost) {
          this.network.queueVoxelDeltaSave(pkt.k, res.hp);
        }
      }
    } else if (pkt.t === 'vset') {
      this.world.setVoxelHpByKey(pkt.k, pkt.hp);
    } else if (pkt.t === 'score') {
      if (pkt.u === this.localUid) return;
      const a = this.createActor(pkt.u, pkt.n, pkt.w, Boolean(pkt.bot));
      a.kills = pkt.k;
      a.deaths = pkt.d;
    } else if (pkt.t === 'roundStart') {
      this.roundNumber = pkt.roundNumber;
      this.world.reset();
      this.resetMatchState(this.weaponId);
      if (this.network?.isHost && this.botCountTarget > 0) {
        for (const a of this.actors.values()) {
          if (a.isBot) {
            a.kills = 0;
            a.deaths = 0;
            a.hp = MAX_HEALTH;
            a.moveState = 'idle';
          }
        }
      }
      this.setPhase('playing');
      // Do not call requestPointerLock() from a remote network callback without a user gesture.
      // Clicking the canvas will lock pointer smoothly.
    } else if (pkt.t === 'roundEnd') {
      this.finishMatch(pkt.winnerName, pkt.winnerKills, true);
    } else if (pkt.t === 'welcome') {
      this.roundNumber = pkt.roundNumber;
      this.world.applyDeltas(pkt.deltas);
      this.timeRemaining = pkt.timeRemaining;
    }
  }

  private applyLocalDamage(
    dmg: number,
    attackerUid: string,
    attackerName: string,
    weaponId: WeaponId,
    _headshot: boolean,
    attackerPos: THREE.Vector3 | null,
  ): void {
    if (this.isDead) return;
    this.hp = Math.max(0, this.hp - dmg);
    this.localDamageTaken += dmg;
    const attackerActor = this.actors.get(attackerUid);
    if (attackerActor) {
      attackerActor.damageDealt += dmg;
    }
    this.damageFlash = 1.0;
    if (attackerPos) {
      const dx = attackerPos.x - this.pos.x;
      const dz = attackerPos.z - this.pos.z;
      const worldAngle = Math.atan2(dx, dz);
      this.lastHurtDir = worldAngle - this.yaw;
    }
    soundEngine.playHurt();

    if (this.hp <= 0) {
      this.isDead = true;
      this.deaths++;
      this.respawnTimer = RESPAWN_SECONDS;
      this.killerName = attackerName;
      this.killerWeapon = weaponId;
      this.isAds = false;
      this.isSliding = false;
      const killTs = Date.now();
      this.rememberKillKey(`${attackerUid}|${this.localUid}|${Math.floor(killTs / 1500)}`);
      this.addKillFeed(attackerName, this.localName, weaponId, _headshot);

      if (!this.isOfflineBots && this.network) {
        this.network.sendReliable({
          t: 'kill',
          killer: attackerUid,
          killerName: attackerName,
          victim: this.localUid,
          victimName: this.localName,
          w: weaponId,
          hs: _headshot,
          ts: killTs,
        });
        this.network.sendLocalPos({
          t: 'pos',
          u: this.localUid,
          n: this.localName,
          x: this.pos.x,
          y: this.pos.y,
          z: this.pos.z,
          yaw: this.yaw,
          p: this.pitch,
          s: 'dead',
          w: this.weaponId,
          h: 0,
          ts: killTs,
        });
        void this.network.updateLocalScoreAndLoadout(this.kills, this.deaths, this.weaponId, 0);
        void this.network.recordKillEvent(attackerName, this.localName, weaponId, _headshot);
      }
      this.emitHud();
    }
  }

  private rememberKillKey(key: string): void {
    this.recentKillKeys.add(key);
    if (this.recentKillKeys.size > 120) {
      const oldest = this.recentKillKeys.values().next().value;
      if (oldest) this.recentKillKeys.delete(oldest);
    }
  }

  private addKillFeed(killerName: string, victimName: string, weaponId: WeaponId, headshot: boolean): void {
    this.killFeed.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      killerName,
      victimName,
      weaponId,
      headshot,
      timestamp: performance.now(),
    });
    if (this.killFeed.length > 5) this.killFeed.pop();
  }

  private finishMatch(winnerName: string, winnerKills: number, fromRemote = false): void {
    if (this.phase === 'ended') return;
    this.exitPointerLock();
    this.phase = 'ended';
    if (!fromRemote && !this.isOfflineBots && this.network?.isHost) {
      this.network.sendReliable({
        t: 'roundEnd',
        winnerName,
        winnerKills,
        roundNumber: this.roundNumber,
      });
    }
    this.callbacks.onPhaseChange('ended');
    this.callbacks.onMatchEnded(winnerName, winnerKills, this.buildScoreboard());
  }

  private buildScoreboard(): ScoreboardRow[] {
    const rows: ScoreboardRow[] = [
      {
        uid: this.localUid,
        displayName: this.localName,
        weaponId: this.weaponId,
        kills: this.kills,
        deaths: this.deaths,
        assists: this.localAssists,
        damageDealt: this.localDamageDealt,
        damageTaken: this.localDamageTaken,
        pingMs: this.isOfflineBots ? 0 : this.pingMs,
        isBot: false,
        isLocal: true,
      },
    ];
    for (const a of this.actors.values()) {
      rows.push({
        uid: a.uid,
        displayName: a.displayName,
        weaponId: a.weaponId,
        kills: a.kills,
        deaths: a.deaths,
        assists: a.assists,
        damageDealt: a.damageDealt,
        damageTaken: a.damageTaken,
        pingMs: a.pingMs,
        isBot: a.isBot,
        isLocal: false,
      });
    }
    return rows.sort((a, b) => b.kills - a.kills || b.damageDealt - a.damageDealt || a.deaths - b.deaths);
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('pointercancel', this.onWindowBlur);
    window.addEventListener('dragstart', this.onDragStart);
    window.addEventListener('wheel', this.onWheel, { passive: true });
    window.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('mouseleave', this.onMouseLeave);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('pointerlockerror', this.onPointerLockError);
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
  }

  private onResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private onContextMenu = (e: MouseEvent): void => {
    if (this.phase === 'playing') e.preventDefault();
  };

  private onContextLost = (e: Event): void => {
    e.preventDefault();
  };

  private onDragStart = (e: DragEvent): void => {
    if (this.phase === 'playing') e.preventDefault();
  };

  private onWindowBlur = (): void => {
    this.firing = false;
    this.isAds = false;
    this.mouseAdsHeld = false;
    this.keys = {};
    this.lastFallbackX = null;
    this.lastFallbackY = null;
    this.cursorNormX = null;
  };

  private onMouseLeave = (): void => {
    this.lastFallbackX = null;
    this.lastFallbackY = null;
    this.cursorNormX = null;
  };

  private onPointerLockError = (): void => {
    this.pointerLockFallback = true;
    this.pointerLockBlocked = true;
    this.pointerLockCooldownUntil = performance.now() + 800;
    this.emitHud();
  };

  private onPointerLockChange = (): void => {
    const wasLocked = this.isPointerLocked;
    this.isPointerLocked = document.pointerLockElement === this.renderer.domElement;
    if (this.isPointerLocked) {
      this.pointerLockFallback = false;
      this.pointerLockBlocked = false;
      this.pointerLockRetryCount = 0;
      this.lastFallbackX = null;
      this.lastFallbackY = null;
      this.cursorNormX = null;
    } else if (wasLocked) {
      this.pointerLockCooldownUntil = performance.now() + 450;
      if (this.phase === 'playing') {
        this.firing = false;
        this.isAds = false;
        this.cursorNormX = null;
        this.setPhase('paused');
      }
    }
    this.emitHud();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.phase !== 'playing') return;
    if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
      e.preventDefault();
    }
    if (e.code === 'Escape' && !this.isPointerLocked) {
      this.firing = false;
      this.isAds = false;
      this.setPhase('paused');
      return;
    }
    this.keys[e.code] = true;

    // Optional keyboard fire key (F) for trackpads
    if (e.code === 'KeyF' && !this.isDead) {
      this.firing = true;
      this.tryFire();
      return;
    }

    // Weapon slots 1-5
    const num = Number(e.key);
    if (num >= 1 && num <= 5 && WEAPON_BY_SLOT[num] && WEAPON_BY_SLOT[num] !== this.weaponId) {
      this.equipWeapon(WEAPON_BY_SLOT[num]);
      return;
    }

    if (e.code === 'KeyR' && !this.isDead) {
      this.startReload();
      return;
    }

    // Quick live mouse sensitivity adjustment ([ / ])
    if (e.code === 'BracketLeft') {
      this.setMouseSensitivity(this.mouseSensitivity - 0.1);
      return;
    }
    if (e.code === 'BracketRight') {
      this.setMouseSensitivity(this.mouseSensitivity + 0.1);
      return;
    }

    // Q = Tactical Slide!
    if (e.code === 'KeyQ' && !this.isDead && !e.repeat) {
      this.tryStartSlide();
      return;
    }

    // Space = Jump OR Slide-Cancel Jump!
    if (e.code === 'Space' && !this.isDead && !e.repeat) {
      this.tryJumpOrSlideCancel();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys[e.code] = false;
    if (e.code === 'KeyF') this.firing = false;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.phase !== 'playing' || this.isDead) return;
    // Touch aiming is handled cleanly by MobileControls for multi-touch safety
    if (e.pointerType === 'touch') return;
    const spec = WEAPONS[this.weaponId];
    const adsMult = this.isAds ? (spec.hasScope ? 0.34 : 0.62) : 1.0;
    const locked = this.isPointerLocked || document.pointerLockElement === this.renderer.domElement;

    // Keep mouse hold-to-fire and hold-to-ADS state in sync (without breaking keyboard F or touch toggle ADS)
    if (e.pointerType === 'mouse') {
      this.firing = Boolean((e.buttons & 1) || this.keys['KeyF']);
      if (e.buttons & 2) {
        this.mouseAdsHeld = true;
        this.isAds = true;
      } else if (this.mouseAdsHeld) {
        this.mouseAdsHeld = false;
        this.isAds = false;
      }
    }

    // Coalesced events preserve smooth high-polling-rate mouse micro-movements
    const samples = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    const list = samples.length > 0 ? samples : [e];

    if (locked) {
      const sens = 0.0024 * this.mouseSensitivity * adsMult;
      let totalDx = 0;
      let totalDy = 0;
      for (const s of list) {
        totalDx += THREE.MathUtils.clamp(s.movementX || 0, -300, 300);
        totalDy += THREE.MathUtils.clamp(s.movementY || 0, -300, 300);
      }
      this.yaw -= totalDx * sens;
      this.pitch = THREE.MathUtils.clamp(this.pitch - totalDy * sens, -Math.PI * 0.48, Math.PI * 0.48);
      return;
    }

    // Uniform sensitivity when unlocked — NEVER jump sensitivity when clicking to fire!
    const sens = 0.0046 * this.mouseSensitivity * adsMult;
    const w = window.innerWidth || this.container.clientWidth || 1;
    let totalDx = 0;
    let totalDy = 0;

    for (const s of list) {
      this.cursorNormX = THREE.MathUtils.clamp(s.clientX / w, 0, 1);
      if (this.lastFallbackX !== null && this.lastFallbackY !== null) {
        totalDx += s.clientX - this.lastFallbackX;
        totalDy += s.clientY - this.lastFallbackY;
      } else if (s.movementX || s.movementY) {
        totalDx += s.movementX;
        totalDy += s.movementY;
      }
      this.lastFallbackX = s.clientX;
      this.lastFallbackY = s.clientY;
    }

    if (totalDx !== 0 || totalDy !== 0) {
      const cdx = THREE.MathUtils.clamp(totalDx, -280, 280);
      const cdy = THREE.MathUtils.clamp(totalDy, -280, 280);
      this.yaw -= cdx * sens;
      this.pitch = THREE.MathUtils.clamp(this.pitch - cdy * sens, -Math.PI * 0.48, Math.PI * 0.48);
    }
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.lastTouchPointerAt = performance.now();
      return;
    }
    if (e.pointerType === 'pen') {
      this.handleDesktopButtonDown(e, e.button);
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.lastTouchPointerAt = performance.now();
      return;
    }
    if (e.pointerType === 'pen') {
      this.handleDesktopButtonUp(e.button);
    }
  };

  // Use mousedown/mouseup for desktop mice because pointerdown does NOT fire for
  // chorded button presses (e.g. pressing left-click to fire while holding right-click to ADS).
  private onMouseDown = (e: MouseEvent): void => {
    if (performance.now() - this.lastTouchPointerAt < 500) return;
    this.handleDesktopButtonDown(e, e.button);
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (performance.now() - this.lastTouchPointerAt < 500) return;
    this.handleDesktopButtonUp(e.button);
  };

  private handleDesktopButtonDown(e: MouseEvent, button: number): void {
    if (this.phase !== 'playing') return;
    const target = e.target as HTMLElement | null;
    if (target && target.closest('button, input, select, textarea, a, [data-touch-control="true"]')) return;

    // Prevent browser text/image drag selection so aiming + firing stays uninterrupted
    e.preventDefault();
    soundEngine.unlock();
    try {
      this.renderer.domElement.focus({ preventScroll: true });
    } catch {
      // Ignore focus errors
    }

    // Safely retry pointer lock on explicit canvas click if not blocked by iframe policy
    if (
      !this.isPointerLocked &&
      !this.pointerLockBlocked &&
      this.pointerLockRetryCount < 2 &&
      performance.now() >= this.pointerLockCooldownUntil
    ) {
      this.pointerLockRetryCount++;
      this.requestPointerLock();
    }

    // Prime fallback cursor coordinates on click so immediate drag turns smoothly
    if (!this.isPointerLocked) {
      this.lastFallbackX = e.clientX;
      this.lastFallbackY = e.clientY;
      const w = window.innerWidth || this.container.clientWidth || 1;
      this.cursorNormX = THREE.MathUtils.clamp(e.clientX / w, 0, 1);
    }

    if (button === 0) {
      this.firing = true;
      if (!this.isDead) {
        this.tryFire();
      }
    } else if (button === 2 && !this.isDead) {
      this.mouseAdsHeld = true;
      this.isAds = true;
    }
  }

  private handleDesktopButtonUp(button: number): void {
    if (button === 0) this.firing = Boolean(this.keys['KeyF']);
    else if (button === 2) {
      this.mouseAdsHeld = false;
      this.isAds = false;
    }
  }

  private onWheel = (e: WheelEvent): void => {
    if (this.phase !== 'playing' || this.isDead) return;
    const list: WeaponId[] = ['ak47', 'm4a1', 'mp5', 'm870', 'awp'];
    const idx = list.indexOf(this.weaponId);
    const next = list[(idx + (e.deltaY > 0 ? 1 : -1) + list.length) % list.length];
    this.equipWeapon(next);
  };

  private tryStartSlide(): void {
    if (this.isSliding || this.slideCooldown > 0 || !this.grounded) return;
    this.getWishDirection(_v1);
    if (_v1.lengthSq() < 0.01) {
      // Slide straight forward if no WASD pressed
      _v1.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    }
    _v1.normalize();
    this.slideDir.copy(_v1);
    this.isSliding = true;
    this.slideTimer = SLIDE_DURATION;
    this.slideCooldown = SLIDE_COOLDOWN;
    this.vel.x = this.slideDir.x * SLIDE_INITIAL_SPEED;
    this.vel.z = this.slideDir.z * SLIDE_INITIAL_SPEED;
    soundEngine.playSlide();
  }

  private tryJumpOrSlideCancel(): void {
    if (this.isSliding) {
      // SLIDE-CANCEL JUMP: instantly cancel slide & carry 1.15x horizontal momentum into leap!
      this.isSliding = false;
      this.slideTimer = 0;
      const horizSpeed = Math.hypot(this.vel.x, this.vel.z);
      const boostSpeed = Math.max(SPRINT_SPEED * 1.15, Math.min(16.8, horizSpeed * SLIDE_CANCEL_BOOST));
      const nx = horizSpeed > 0.1 ? this.vel.x / horizSpeed : -Math.sin(this.yaw);
      const nz = horizSpeed > 0.1 ? this.vel.z / horizSpeed : -Math.cos(this.yaw);
      this.vel.x = nx * boostSpeed;
      this.vel.z = nz * boostSpeed;
      this.vel.y = JUMP_VEL * 1.05;
      this.grounded = false;
      soundEngine.playSlideCancelJump();
      return;
    }

    if (this.grounded) {
      this.vel.y = JUMP_VEL;
      this.grounded = false;
      soundEngine.playFootstep();
    }
  }

  private startReload(): void {
    const spec = WEAPONS[this.weaponId];
    if (this.isReloading || this.ammoByWeapon[this.weaponId] >= spec.magSize) return;
    this.isReloading = true;
    this.reloadTimer = spec.reloadTime;
    this.isAds = false;
    soundEngine.playReload();
  }

  private getWishDirection(out: THREE.Vector3): THREE.Vector3 {
    const keyFwd = (this.keys['KeyW'] ? 1 : 0) - (this.keys['KeyS'] ? 1 : 0);
    const keyStr = (this.keys['KeyD'] ? 1 : 0) - (this.keys['KeyA'] ? 1 : 0);
    const fwd = THREE.MathUtils.clamp(keyFwd - this.touchMoveZ, -1, 1);
    const str = THREE.MathUtils.clamp(keyStr + this.touchMoveX, -1, 1);
    _forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    out.set(0, 0, 0).addScaledVector(_forward, fwd).addScaledVector(_right, str);
    if (out.lengthSq() > 1) out.normalize();
    return out;
  }

  private stepPhysics(dt: number): void {
    if (this.phase !== 'playing') return;

    // Match timer countdown
    this.timeRemaining = Math.max(0, this.timeRemaining - dt);
    if (this.timeRemaining <= 0 && (this.isOfflineBots || this.network?.isHost)) {
      const board = this.buildScoreboard();
      this.finishMatch(board[0]?.displayName ?? this.localName, board[0]?.kills ?? this.kills);
      return;
    }

    // Cooldowns
    this.fireCooldown = Math.max(0, this.fireCooldown - dt);
    this.slideCooldown = Math.max(0, this.slideCooldown - dt);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 2.4);
    this.muzzleFlashTimer = Math.max(0, this.muzzleFlashTimer - dt);
    this.weaponRecoilOffset = THREE.MathUtils.damp(this.weaponRecoilOffset, 0, 18, dt);

    if (this.hitMarkerTimer > 0) {
      this.hitMarkerTimer -= dt;
      if (this.hitMarkerTimer <= 0) this.hitMarkerType = 'none';
    }

    // Reloading
    if (this.isReloading) {
      this.reloadTimer -= dt;
      if (this.reloadTimer <= 0) {
        this.isReloading = false;
        this.ammoByWeapon[this.weaponId] = WEAPONS[this.weaponId].magSize;
      }
    }

    // Respawn countdown
    if (this.isDead) {
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) {
        this.respawnLocal();
      }
      return;
    }

    // Subtle 360-degree edge-of-screen rim turning (only outer 4.5% so normal aiming stays dead-steady)
    if (!this.isPointerLocked && this.cursorNormX !== null) {
      const edgeZone = 0.045;
      const edgeTurnRate = 2.2;
      if (this.cursorNormX < edgeZone) {
        const s = (edgeZone - this.cursorNormX) / edgeZone;
        this.yaw += edgeTurnRate * s * s * dt;
      } else if (this.cursorNormX > 1 - edgeZone) {
        const s = (this.cursorNormX - (1 - edgeZone)) / edgeZone;
        this.yaw -= edgeTurnRate * s * s * dt;
      }
    }

    // Arrow-key look fallback for trackpads or non-pointer-locked iframes
    const turnSpeed = 2.4;
    if (this.keys['ArrowLeft']) this.yaw += turnSpeed * dt;
    if (this.keys['ArrowRight']) this.yaw -= turnSpeed * dt;
    if (this.keys['ArrowUp']) this.pitch = THREE.MathUtils.clamp(this.pitch + 1.8 * dt, -Math.PI * 0.48, Math.PI * 0.48);
    if (this.keys['ArrowDown']) this.pitch = THREE.MathUtils.clamp(this.pitch - 1.8 * dt, -Math.PI * 0.48, Math.PI * 0.48);

    // Auto fire (never gate behind pointer lock so iframe users can always shoot)
    if (this.firing && WEAPONS[this.weaponId].auto) {
      this.tryFire();
    }

    // Horizontal movement
    const spec = WEAPONS[this.weaponId];
    if (this.isSliding) {
      this.slideTimer -= dt;
      const damp = Math.exp(-2.6 * dt);
      this.vel.x *= damp;
      this.vel.z *= damp;
      if (this.slideTimer <= 0 || Math.hypot(this.vel.x, this.vel.z) < 4.5) {
        this.isSliding = false;
      }
    } else {
      this.getWishDirection(_v1);
      const sprinting = Boolean(this.keys['ShiftLeft'] || this.keys['ShiftRight']) && !this.isAds;
      const maxSpeed = (sprinting ? SPRINT_SPEED : WALK_SPEED) * spec.moveMultiplier * (this.isAds ? 0.65 : 1);
      const accel = this.grounded ? 14 : 3.2; // Keep juicy air momentum after slide-cancel!
      if (_v1.lengthSq() > 0.001) {
        const targetVx = _v1.x * maxSpeed;
        const targetVz = _v1.z * maxSpeed;
        if (!this.grounded && Math.hypot(this.vel.x, this.vel.z) > maxSpeed) {
          // Preserve high slide-cancel momentum while steering softly in mid-air
          this.vel.x = THREE.MathUtils.lerp(this.vel.x, targetVx, 1.4 * dt);
          this.vel.z = THREE.MathUtils.lerp(this.vel.z, targetVz, 1.4 * dt);
        } else {
          this.vel.x = THREE.MathUtils.lerp(this.vel.x, targetVx, Math.min(1, accel * dt));
          this.vel.z = THREE.MathUtils.lerp(this.vel.z, targetVz, Math.min(1, accel * dt));
        }
      } else if (this.grounded) {
        const friction = Math.exp(-12 * dt);
        this.vel.x *= friction;
        this.vel.z *= friction;
      }
    }

    // Gravity
    this.vel.y -= GRAVITY * dt;

    // Move & resolve voxel AABB collision (with 1-voxel stair auto-step-up!)
    const height = this.isSliding ? SLIDE_HEIGHT : STAND_HEIGHT;
    this.moveAxis('x', this.vel.x * dt, height);
    this.moveAxis('z', this.vel.z * dt, height);

    const prevY = this.pos.y;
    this.pos.y += this.vel.y * dt;
    if (this.collidesBox(this.pos.x, this.pos.y, this.pos.z, height)) {
      if (this.vel.y <= 0) {
        this.pos.y = Math.ceil(this.pos.y - 0.001);
        if (this.pos.y < 1) this.pos.y = 1;
        this.grounded = true;
      } else {
        this.pos.y = prevY;
      }
      this.vel.y = 0;
    } else {
      // Check slightly below feet for grounding
      this.grounded = this.collidesBox(this.pos.x, this.pos.y - 0.06, this.pos.z, height);
    }

    // Safety floor clamp
    if (this.pos.y < 1.0) {
      this.pos.y = 1.0;
      this.vel.y = 0;
      this.grounded = true;
    }

    // Footsteps & headbob
    const horizSpd = Math.hypot(this.vel.x, this.vel.z);
    if (this.grounded && !this.isSliding && horizSpd > 1.8) {
      this.bobPhase += dt * (horizSpd * 1.4);
      this.footstepTimer -= dt;
      if (this.footstepTimer <= 0) {
        this.footstepTimer = horizSpd > 7.5 ? 0.27 : 0.36;
        soundEngine.playFootstep();
      }
    }

    // Smooth camera recoil recovery
    this.recoilKickPitch = THREE.MathUtils.damp(this.recoilKickPitch, 0, 14, dt);
    this.recoilKickYaw = THREE.MathUtils.damp(this.recoilKickYaw, 0, 14, dt);
  }

  private moveAxis(axis: 'x' | 'z', delta: number, height: number): void {
    if (delta === 0) return;
    const orig = this.pos[axis];
    this.pos[axis] += delta;
    if (this.collidesBox(this.pos.x, this.pos.y + 0.05, this.pos.z, height - 0.05)) {
      // Try auto-stepping up 1 full voxel (smoothly climbs urban voxel staircases!)
      if (this.grounded && !this.collidesBox(this.pos.x, this.pos.y + 1.06, this.pos.z, height - 0.05)) {
        this.pos.y += 1.02;
        return;
      }
      this.pos[axis] = orig;
      this.vel[axis] = 0;
    }
  }

  private collidesBox(wx: number, wy: number, wz: number, height: number): boolean {
    const minX = Math.floor(wx - PLAYER_RADIUS + 24);
    const maxX = Math.floor(wx + PLAYER_RADIUS + 24);
    const minY = Math.floor(wy);
    const maxY = Math.floor(wy + height);
    const minZ = Math.floor(wz - PLAYER_RADIUS + 24);
    const maxZ = Math.floor(wz + PLAYER_RADIUS + 24);

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          if (this.world.isSolid(x, y, z)) return true;
        }
      }
    }
    return false;
  }

  private tryFire(): void {
    if (this.fireCooldown > 0 || this.isReloading || this.isDead) return;
    const spec = WEAPONS[this.weaponId];
    if (this.ammoByWeapon[this.weaponId] <= 0) {
      this.startReload();
      return;
    }

    this.ammoByWeapon[this.weaponId]--;
    this.fireCooldown = 60 / spec.rpm;
    this.muzzleFlashTimer = this.isSoftwareGl ? 0.095 : 0.055;
    this.weaponRecoilOffset = spec.hasScope ? 0.14 : spec.id === 'm870' ? 0.12 : 0.048;

    // Sync camera pose before sampling aim ray so fast mouse flicks hit dead-on
    const bobY = this.grounded && !this.isSliding ? Math.sin(this.bobPhase * 2) * 0.032 : 0;
    this.camera.position.set(this.pos.x, this.pos.y + this.currentEye + bobY, this.pos.z);
    _euler.set(this.pitch + this.recoilKickPitch * 0.35, this.yaw + this.recoilKickYaw * 0.35, this.cameraRoll, 'YXZ');
    this.camera.quaternion.setFromEuler(_euler);

    _rayOrigin.copy(this.camera.position);
    _baseDir.set(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();

    // Camera recoil (applied after aim ray sample so the bullet lands strictly on the crosshair)
    this.recoilKickPitch += spec.recoilPitch;
    this.recoilKickYaw += (Math.random() - 0.5) * spec.recoilYaw * 2;
    this.pitch = THREE.MathUtils.clamp(this.pitch + spec.recoilPitch * 0.55, -Math.PI * 0.48, Math.PI * 0.48);
    this.yaw += (Math.random() - 0.5) * spec.recoilYaw * 0.4;

    soundEngine.playGunshot(this.weaponId, 0.3);

    const spread = this.isAds
      ? spec.adsSpread
      : this.isSliding
      ? spec.slideSpread
      : !this.grounded
      ? spec.airSpread
      : spec.hipSpread;

    let anyHit = false;
    let anyHead = false;
    let anyKill = false;
    let netFired = false;

    // Approximate muzzle world position purely from camera vectors (avoids expensive updateMatrixWorld)
    if (this.activeViewModel && this.viewModelHolder.visible) {
      _right.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
      _forward.copy(_baseDir);
      _muzzleWorld
        .copy(_rayOrigin)
        .addScaledVector(_right, this.isAds ? 0.0 : 0.22)
        .addScaledVector(_up, -0.14)
        .addScaledVector(_forward, 0.72);
    } else {
      _muzzleWorld.copy(_rayOrigin);
    }

    _shotVoxelHits.clear();
    const shotActorHits = new Map<string, { actor: RemoteActor; dmg: number; hs: boolean }>();
    const pellets = spec.pellets;

    for (let i = 0; i < pellets; i++) {
      _rayDir.copy(_baseDir);
      if (spread > 0) {
        _rayDir.x += (Math.random() - 0.5) * spread * 2;
        _rayDir.y += (Math.random() - 0.5) * spread * 2;
        _rayDir.z += (Math.random() - 0.5) * spread * 2;
        _rayDir.normalize();
      }

      // Aim-first hitscan with one-shot wallbreak penetration (up to 4 blocks per pellet)
      _curOrigin.copy(_rayOrigin);
      _pelletBrokenKeys.clear();
      let remainingVoxelDmg = spec.voxelDamage;
      let actorDmgMult = 1.0;
      let traveled = 0;
      let penCount = 0;
      const MAX_PEN = 4;

      for (let step = 0; step <= MAX_PEN; step++) {
        const remDist = spec.range - traveled;
        if (remDist <= 0.1) break;

        const actorHit = this.raycastActors(_curOrigin, _rayDir, remDist);
        const voxelMaxDist = actorHit ? actorHit.distance : remDist;
        const voxelHit = this.world.raycastInto(_curOrigin, _rayDir, voxelMaxDist, _voxelHit, _pelletBrokenKeys);

        if (actorHit && (!voxelHit || actorHit.distance <= voxelHit.distance)) {
          const { actor, headshot, distance } = actorHit;
          const totalDist = traveled + distance;
          const rawDmg = headshot ? spec.damageHead : spec.damageBody;
          const falloff = totalDist <= spec.falloffStart
            ? 1
            : Math.max(spec.minDamageRatio, 1 - (totalDist - spec.falloffStart) / (spec.range - spec.falloffStart));
          const dmg = Math.max(1, Math.round(rawDmg * falloff * actorDmgMult));
          this.localDamageDealt += dmg;
          actor.damageTaken += dmg;
          let damagers = this.recentDamagers.get(actor.uid);
          if (!damagers) {
            damagers = new Set();
            this.recentDamagers.set(actor.uid, damagers);
          }
          damagers.add(this.localUid);

          anyHit = true;
          if (headshot) anyHead = true;

          if (actor.isBot) {
            actor.hp = Math.max(0, actor.hp - dmg);
            updateCharacterNameplate(actor.model, actor.displayName, actor.hp, actor.accentHex);
            if (actor.hp <= 0 && actor.moveState !== 'dead') {
              anyKill = true;
              this.handleLocalKillOfActor(actor, spec.id, headshot);
            }
          } else {
            const prevHp = actor.hp;
            actor.hp = Math.max(0, actor.hp - dmg);
            actor.lastLocalHitAt = performance.now();
            updateCharacterNameplate(actor.model, actor.displayName, actor.hp, actor.accentHex);
            if (prevHp > 0 && actor.hp <= 0) anyKill = true;
            const prevShot = shotActorHits.get(actor.uid);
            if (prevShot) {
              prevShot.dmg += dmg;
              prevShot.hs = prevShot.hs || headshot;
            } else {
              shotActorHits.set(actor.uid, { actor, dmg, hs: headshot });
            }
          }

          _hitEnd.copy(_curOrigin).addScaledVector(_rayDir, distance);
          this.spawnTracer(_muzzleWorld, _hitEnd, headshot ? 0x22d3ee : 0xffe4a0);
          break;
        } else if (voxelHit) {
          const vKey = voxelHit.x + voxelHit.y * 48 + voxelHit.z * 48 * 16;
          const prev = _shotVoxelHits.get(vKey);
          const alreadyDmg = prev ? prev.dmg : 0;
          const effectiveHp = voxelHit.entry.hp - alreadyDmg;
          const canBreakThrough =
            Number.isFinite(voxelHit.entry.maxHp) &&
            effectiveHp > 0 &&
            remainingVoxelDmg >= effectiveHp &&
            step < MAX_PEN;
          const appliedDmg = canBreakThrough ? effectiveHp : remainingVoxelDmg;

          if (appliedDmg > 0) {
            if (prev) {
              prev.dmg += appliedDmg;
            } else {
              _shotVoxelHits.set(vKey, { x: voxelHit.x, y: voxelHit.y, z: voxelHit.z, dmg: appliedDmg });
            }
          }

          if (canBreakThrough) {
            remainingVoxelDmg -= effectiveHp;
            if (voxelHit.entry.type !== 'glass') {
              actorDmgMult *= 0.85;
            }
            _pelletBrokenKeys.add(vKey);
            traveled += voxelHit.distance;
            _curOrigin.copy(voxelHit.point);
            penCount++;
            if (remainingVoxelDmg <= 0 && voxelHit.entry.type !== 'glass') {
              // Exact wallbreak: still let the bullet punch straight through the broken face to hit an enemy behind it!
              const nextActor = this.raycastActors(_curOrigin, _rayDir, Math.max(0.1, spec.range - traveled));
              const nextVoxel = this.world.raycastInto(_curOrigin, _rayDir, nextActor ? nextActor.distance : Math.max(0.1, spec.range - traveled), _voxelHit, _pelletBrokenKeys);
              if (nextActor && (!nextVoxel || nextActor.distance <= nextVoxel.distance)) {
                continue;
              }
              this.spawnTracer(_muzzleWorld, nextVoxel ? nextVoxel.point : _hitEnd.copy(_curOrigin).addScaledVector(_rayDir, Math.min(72 - traveled, spec.range - traveled)), 0xffd580);
              break;
            }
            continue;
          }

          // Bullet stopped on wall
          this.spawnTracer(_muzzleWorld, voxelHit.point, 0xffd580);
          break;
        } else {
          const drawLen = Math.min(Math.max(8, 72 - traveled), remDist);
          _hitEnd.copy(_curOrigin).addScaledVector(_rayDir, drawLen);
          this.spawnTracer(_muzzleWorld, _hitEnd, penCount > 0 ? 0xffe4a0 : 0xffd580);
          break;
        }
      }

      if (!netFired && !this.isOfflineBots && this.network) {
        netFired = true;
        this.network.sendReliable({
          t: 'fire',
          u: this.localUid,
          w: spec.id,
          ox: _muzzleWorld.x,
          oy: _muzzleWorld.y,
          oz: _muzzleWorld.z,
          dx: _rayDir.x,
          dy: _rayDir.y,
          dz: _rayDir.z,
          ts: Date.now(),
        });
      }
    }

    // Send 1 aggregated hit packet per struck remote player per shot (huge win for M870 shotgun!)
    if (!this.isOfflineBots && this.network && shotActorHits.size > 0) {
      const hitTs = Date.now();
      for (const hit of shotActorHits.values()) {
        this.network.sendReliable({
          t: 'hit',
          from: this.localUid,
          fromName: this.localName,
          target: hit.actor.uid,
          dmg: hit.dmg,
          w: spec.id,
          hs: hit.hs,
          ts: hitTs,
        });
      }
    }

    // Apply aggregated voxel hits once per hit block (huge win for M870 shotgun!)
    if (_shotVoxelHits.size > 0) {
      for (const vh of _shotVoxelHits.values()) {
        const res = this.world.damageVoxel(vh.x, vh.y, vh.z, vh.dmg);
        if (res.changed) {
          if (res.broken && res.type) {
            soundEngine.playVoxelBreak(res.type);
          }
          if (!this.isOfflineBots && this.network) {
            const key = packKey(vh.x, vh.y, vh.z);
            this.network.sendReliable({ t: 'vdmg', k: key, d: vh.dmg, w: spec.id, ts: Date.now() });
            if (this.network.isHost) {
              this.network.queueVoxelDeltaSave(key, res.hp);
            }
          }
        }
      }
    }

    if (anyHit) {
      this.hitMarkerType = anyKill ? 'kill' : anyHead ? 'headshot' : 'hit';
      this.hitMarkerTimer = anyKill ? 0.28 : 0.16;
      soundEngine.playHitMarker(anyHead, anyKill);
    }

    if (this.ammoByWeapon[this.weaponId] === 0) {
      this.startReload();
    }
  }

  private handleLocalKillOfActor(actor: RemoteActor, weaponId: WeaponId, headshot: boolean): void {
    actor.moveState = 'dead';
    actor.deaths++;
    actor.damageTaken = MAX_HEALTH;
    actor.botRespawnTimer = RESPAWN_SECONDS;
    this.kills++;
    const killTs = Date.now();
    this.rememberKillKey(`${this.localUid}|${actor.uid}|${Math.floor(killTs / 1500)}`);
    this.addKillFeed(this.localName, actor.displayName, weaponId, headshot);

    const damagers = this.recentDamagers.get(actor.uid);
    if (damagers) {
      damagers.delete(this.localUid);
      for (const uid of damagers) {
        if (uid === this.localUid) continue;
        const a = this.actors.get(uid);
        if (a) a.assists++;
      }
      damagers.clear();
    }

    if (!this.isOfflineBots && this.network) {
      this.network.sendReliable({
        t: 'kill',
        killer: this.localUid,
        killerName: this.localName,
        victim: actor.uid,
        victimName: actor.displayName,
        w: weaponId,
        hs: headshot,
        ts: killTs,
      });
      void this.network.updateLocalScoreAndLoadout(this.kills, this.deaths, this.weaponId, this.hp);
      void this.network.recordKillEvent(this.localName, actor.displayName, weaponId, headshot);
    }

    if (this.kills >= this.targetKills && (this.isOfflineBots || this.network?.isHost)) {
      this.finishMatch(this.localName, this.kills);
    }
  }

  private raycastActors(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
  ): { actor: RemoteActor; headshot: boolean; distance: number } | null {
    let best: { actor: RemoteActor; headshot: boolean; distance: number } | null = null;

    for (const actor of this.actors.values()) {
      if (actor.moveState === 'dead' || actor.hp <= 0) continue;
      const isSlide = actor.moveState === 'slide';
      const bodyTop = actor.pos.y + (isSlide ? 0.85 : 1.48);
      const headCenterY = actor.pos.y + (isSlide ? 0.88 : 1.66);

      // Head sphere hit test (generous competitive feel)
      _v2.set(actor.pos.x, headCenterY, actor.pos.z);
      const hDist = this.raySphereDist(origin, dir, _v2, 0.42);
      if (hDist !== null && hDist < maxDist && (!best || hDist < best.distance)) {
        best = { actor, headshot: true, distance: hDist };
        continue;
      }

      // Body cylinder/box approximation
      const bDist = this.rayCylinderDist(origin, dir, actor.pos.x, actor.pos.z, actor.pos.y, bodyTop, 0.65);
      if (bDist !== null && bDist < maxDist && (!best || bDist < best.distance)) {
        best = { actor, headshot: false, distance: bDist };
      }
    }

    return best;
  }

  private raySphereDist(origin: THREE.Vector3, dir: THREE.Vector3, center: THREE.Vector3, radius: number): number | null {
    _v3.copy(origin).sub(center);
    const b = _v3.dot(dir);
    const c = _v3.dot(_v3) - radius * radius;
    const disc = b * b - c;
    if (disc < 0) return null;
    const sqrtDisc = Math.sqrt(disc);
    const t1 = -b - sqrtDisc;
    const t2 = -b + sqrtDisc;
    if (t2 < 0) return null;
    return t1 >= 0 ? t1 : 0;
  }

  private rayCylinderDist(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    cx: number,
    cz: number,
    yMin: number,
    yMax: number,
    radius: number,
  ): number | null {
    const ox = origin.x - cx;
    const oz = origin.z - cz;
    const a = dir.x * dir.x + dir.z * dir.z;
    if (a < 1e-6) {
      if (ox * ox + oz * oz <= radius * radius && origin.y >= yMin && origin.y <= yMax) {
        return 0;
      }
      return null;
    }
    const b = 2 * (ox * dir.x + oz * dir.z);
    const c = ox * ox + oz * oz - radius * radius;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const sqrtDisc = Math.sqrt(disc);
    const t1 = (-b - sqrtDisc) / (2 * a);
    const t2 = (-b + sqrtDisc) / (2 * a);
    if (t2 < 0) return null;
    const t = t1 >= 0 ? t1 : 0;
    const hitY = origin.y + dir.y * t;
    if (hitY < yMin || hitY > yMax) {
      if (t1 < 0 && t2 >= 0) {
        const hitY2 = origin.y + dir.y * t2;
        if (hitY2 >= yMin && hitY2 <= yMax) return 0;
      }
      return null;
    }
    return t;
  }

  private initVfxPools(): void {
    // Single draw-only LineSegments geometry for ALL tracer lines (1 GPU draw call, zero physics, zero allocations)
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(MAX_TRACER_LINES * 2 * 3);
    positions.fill(-999);
    const colors = new Float32Array(MAX_TRACER_LINES * 2 * 3);
    this.tracerPosAttr = new THREE.BufferAttribute(positions, 3);
    this.tracerPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.tracerColAttr = new THREE.BufferAttribute(colors, 3);
    this.tracerColAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.tracerPosAttr);
    geo.setAttribute('color', this.tracerColAttr);
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      depthWrite: false,
    });
    this.tracerLines = new THREE.LineSegments(geo, mat);
    this.tracerLines.frustumCulled = false;
    this.tracerLines.visible = false;
    this.scene.add(this.tracerLines);
  }

  /** Draw-only tracer line (no bullet physics, writes directly into a single LineSegments buffer) */
  private spawnTracer(start: THREE.Vector3, end: THREE.Vector3, colorHex: number): void {
    const idx = this.tracerCursor;
    this.tracerCursor = (idx + 1) % MAX_TRACER_LINES;
    const vBase = idx * 2;

    this.tracerPosAttr.setXYZ(vBase, start.x, start.y, start.z);
    this.tracerPosAttr.setXYZ(vBase + 1, end.x, end.y, end.z);
    this.tracerPosAttr.needsUpdate = true;

    _tmpColor.setHex(colorHex);
    this.tracerColAttr.setXYZ(vBase, _tmpColor.r, _tmpColor.g, _tmpColor.b);
    this.tracerColAttr.setXYZ(vBase + 1, _tmpColor.r, _tmpColor.g, _tmpColor.b);
    this.tracerColAttr.needsUpdate = true;

    if (this.tracerLife[idx] <= 0) this.activeTracerCount++;
    this.tracerLife[idx] = this.isSoftwareGl ? 0.11 : 0.08;
    this.tracerLines.visible = true;
  }

  private updateBots(dt: number): void {
    const isBotHost = this.isOfflineBots || Boolean(this.network?.isHost) || this.phase === 'lobby';
    if (!isBotHost) return;

    for (const bot of this.actors.values()) {
      if (!bot.isBot) continue;

      if (bot.moveState === 'dead') {
        bot.botRespawnTimer = (bot.botRespawnTimer ?? 0) - dt;
        if ((bot.botRespawnTimer ?? 0) <= 0) {
          const sp = this.world.spawnPoints[Math.floor(Math.random() * this.world.spawnPoints.length)].clone();
          bot.pos.copy(sp);
          bot.targetPos.copy(sp);
          bot.hp = MAX_HEALTH;
          bot.moveState = 'idle';
          updateCharacterNameplate(bot.model, bot.displayName, MAX_HEALTH, bot.accentHex);
        }
        continue;
      }

      // Line of sight to local player (when actually playing)
      let seesPlayer = false;
      let distToPlayer = 999;
      if (this.phase === 'playing' && !this.isDead) {
        _v1.set(bot.pos.x, bot.pos.y + 1.45, bot.pos.z);
        _v2.set(this.pos.x, this.pos.y + 1.25, this.pos.z);
        distToPlayer = _v1.distanceTo(_v2);
        if (distToPlayer < 34) {
          _v3.copy(_v2).sub(_v1).normalize();
          const wall = this.world.raycastInto(_v1, _v3, distToPlayer, _voxelHit);
          if (!wall) seesPlayer = true;
        }
      }

      if (seesPlayer) {
        // Face player & strafe!
        const dx = this.pos.x - bot.pos.x;
        const dz = this.pos.z - bot.pos.z;
        bot.targetYaw = Math.atan2(-dx, -dz);

        bot.botStrafeTimer = (bot.botStrafeTimer ?? 1) - dt;
        if (bot.botStrafeTimer <= 0) {
          bot.botStrafeTimer = 0.9 + Math.random() * 1.1;
          bot.botStrafeDir = (bot.botStrafeDir ?? 1) * -1;
        }
        bot.botSlideTimer = (bot.botSlideTimer ?? 4) - dt;
        if (bot.botSlideTimer <= 0 && distToPlayer < 14) {
          bot.moveState = 'slide';
          bot.botSlideTimer = 4.5 + Math.random() * 4;
          setTimeout(() => { if (bot.moveState === 'slide') bot.moveState = 'run'; }, 480);
        } else if (bot.moveState !== 'slide') {
          bot.moveState = 'run';
        }

        const strafeSpeed = bot.moveState === 'slide' ? 8.2 : 3.8;
        const dirX = Math.cos(bot.targetYaw) * (bot.botStrafeDir ?? 1);
        const dirZ = -Math.sin(bot.targetYaw) * (bot.botStrafeDir ?? 1);
        const nx = bot.pos.x + dirX * strafeSpeed * dt;
        const nz = bot.pos.z + dirZ * strafeSpeed * dt;
        if (!this.collidesBox(nx, bot.pos.y + 0.1, nz, 1.5)) {
          bot.pos.x = nx;
          bot.pos.z = nz;
        }

        // Fire balanced bursts
        bot.botShootTimer = (bot.botShootTimer ?? 0.8) - dt;
        if (bot.botShootTimer <= 0) {
          const spec = WEAPONS[bot.weaponId];
          bot.botShootTimer = Math.max(0.28, (60 / spec.rpm) * (spec.id === 'awp' ? 1.4 : 2.3)) + Math.random() * 0.28;
          const accuracy = distToPlayer < 12 ? 0.55 : distToPlayer < 24 ? 0.36 : 0.22;
          const hit = Math.random() < accuracy;

          _v1.set(bot.pos.x, bot.pos.y + 1.38, bot.pos.z);
          _v2.set(
            this.pos.x + (Math.random() - 0.5) * (hit ? 0.4 : 2.6),
            this.pos.y + 1.15 + (Math.random() - 0.5) * (hit ? 0.4 : 1.8),
            this.pos.z + (Math.random() - 0.5) * (hit ? 0.4 : 2.6),
          );
          this.spawnTracer(_v1, _v2, 0xffaa66);
          soundEngine.playGunshot(bot.weaponId, Math.max(0.05, 0.22 * (1 - distToPlayer / 40)));

          if (hit) {
            const botDmg = Math.round(spec.damageBody * 0.65);
            this.applyLocalDamage(botDmg, bot.uid, bot.displayName, bot.weaponId, false, bot.pos);
            if (this.isDead) bot.kills++;
          }
        }
      } else {
        // Patrol waypoints smoothly
        if (!bot.botTarget || bot.pos.distanceTo(bot.botTarget) < 1.8) {
          bot.botTarget = this.world.botWaypoints[Math.floor(Math.random() * this.world.botWaypoints.length)].clone();
        }
        const dx = bot.botTarget.x - bot.pos.x;
        const dz = bot.botTarget.z - bot.pos.z;
        const len = Math.hypot(dx, dz);
        if (len > 0.1) {
          const vx = (dx / len) * 4.4;
          const vz = (dz / len) * 4.4;
          bot.targetYaw = Math.atan2(-vx, -vz);
          const nx = bot.pos.x + vx * dt;
          const nz = bot.pos.z + vz * dt;
          if (!this.collidesBox(nx, bot.pos.y + 0.1, nz, 1.5)) {
            bot.pos.x = nx;
            bot.pos.z = nz;
            bot.moveState = 'run';
          } else {
            // Re-pick waypoint if blocked by a wall
            bot.botTarget = this.world.botWaypoints[Math.floor(Math.random() * this.world.botWaypoints.length)].clone();
          }
        }
      }

      bot.targetPos.copy(bot.pos);
    }
  }

  private updateCameraAndViewModel(dt: number): void {
    if (this.phase === 'lobby' || this.phase === 'room_lobby' || this.phase === 'ended') {
      // Smooth aerial urban voxel orbit camera
      const angle = this.elapsed * 0.14;
      const r = 27;
      this.camera.position.set(Math.cos(angle) * r, 15.5, Math.sin(angle) * r);
      this.camera.lookAt(0, 3.2, 0);
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, 54, 6, dt);
      this.camera.updateProjectionMatrix();
      return;
    }

    const spec = WEAPONS[this.weaponId];
    const targetEye = this.isDead ? 0.55 : this.isSliding ? SLIDE_EYE : STAND_EYE;
    this.currentEye = THREE.MathUtils.damp(this.currentEye, targetEye, 16, dt);

    const targetRoll = this.isSliding ? 0.065 : (this.keys['KeyA'] ? 0.018 : this.keys['KeyD'] ? -0.018 : 0);
    this.cameraRoll = THREE.MathUtils.damp(this.cameraRoll, targetRoll, 12, dt);

    const targetFov = this.isAds
      ? spec.adsFov
      : this.isSliding
      ? BASE_FOV + SLIDE_FOV_BOOST
      : !this.grounded && Math.hypot(this.vel.x, this.vel.z) > 10
      ? BASE_FOV + 6
      : BASE_FOV;
    this.currentFov = THREE.MathUtils.damp(this.currentFov, targetFov, 14, dt);
    if (Math.abs(this.camera.fov - this.currentFov) > 0.01) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    const bobY = this.grounded && !this.isSliding && !this.isDead ? Math.sin(this.bobPhase * 2) * 0.032 : 0;
    this.camera.position.set(this.pos.x, this.pos.y + this.currentEye + bobY, this.pos.z);

    _euler.set(this.pitch + this.recoilKickPitch * 0.35, this.yaw + this.recoilKickYaw * 0.35, this.cameraRoll, 'YXZ');
    this.camera.quaternion.setFromEuler(_euler);

    // Hide viewmodel during AWP scoped zoom for crisp sight picture
    this.viewModelHolder.visible = !this.isDead && !(this.isAds && spec.hasScope);

    if (this.viewModelHolder.visible) {
      const targetX = this.isAds ? 0 : 0.24;
      const targetY = this.isReloading ? -0.36 : this.isAds ? -0.145 : -0.22;
      const bobX = this.isAds ? 0 : Math.cos(this.bobPhase) * 0.012;
      const bobMY = this.isAds ? 0 : Math.abs(Math.sin(this.bobPhase)) * 0.012;
      this.viewModelHolder.position.x = THREE.MathUtils.damp(this.viewModelHolder.position.x, targetX + bobX, 18, dt);
      this.viewModelHolder.position.y = THREE.MathUtils.damp(this.viewModelHolder.position.y, targetY - bobMY, 18, dt);
      this.viewModelHolder.position.z = -0.32 + this.weaponRecoilOffset;
      this.viewModelHolder.rotation.x = this.isReloading ? -0.45 : this.weaponRecoilOffset * 1.4;
      this.viewModelHolder.rotation.z = this.isSliding ? -0.28 : 0;
    }

    if (this.muzzleFlashTimer > 0 && this.activeViewModel) {
      this.muzzleFlash.visible = true;
      this.muzzleFlash.position.copy(this.activeViewModel.muzzleLocal);
      this.muzzleFlash.rotation.z += dt * 42;
    } else {
      this.muzzleFlash.visible = false;
    }
  }

  private updateEffectsAndActors(dt: number): void {
    // Interpolate remote actors smoothly
    for (const actor of this.actors.values()) {
      if (!actor.isBot) {
        actor.pos.lerp(actor.targetPos, Math.min(1, 16 * dt));
        // Shortest-angle yaw lerp
        let diff = actor.targetYaw - actor.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        actor.yaw += diff * Math.min(1, 16 * dt);
      } else {
        let diff = actor.targetYaw - actor.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        actor.yaw += diff * Math.min(1, 10 * dt);
      }
      actor.model.root.position.copy(actor.pos);
      actor.model.root.rotation.y = actor.yaw;
      actor.model.hpBarGroup.quaternion.copy(this.camera.quaternion);
      animateCharacterPose(actor.model, actor.moveState, this.elapsed, actor.moveState === 'run' ? 1 : 0);
    }

    // Draw-only tracer lines expiration (zero physics, single buffer)
    if (this.activeTracerCount > 0) {
      let dirty = false;
      for (let i = 0; i < MAX_TRACER_LINES; i++) {
        if (this.tracerLife[i] <= 0) continue;
        this.tracerLife[i] -= dt;
        if (this.tracerLife[i] <= 0) {
          this.tracerLife[i] = 0;
          this.activeTracerCount--;
          const vBase = i * 2;
          this.tracerPosAttr.setXYZ(vBase, 0, -999, 0);
          this.tracerPosAttr.setXYZ(vBase + 1, 0, -999, 0);
          dirty = true;
        }
      }
      if (dirty) this.tracerPosAttr.needsUpdate = true;
      if (this.activeTracerCount <= 0) {
        this.activeTracerCount = 0;
        this.tracerLines.visible = false;
      }
    }

    // Prune old kill feed entries
    const now = performance.now();
    this.killFeed = this.killFeed.filter((k) => now - k.timestamp < 5500);
  }

  private emitHud(): void {
    const spec = WEAPONS[this.weaponId];
    const board = this.buildScoreboard();
    const leader = board[0];
    const spreadBase = this.isAds
      ? spec.adsSpread
      : this.isSliding
      ? spec.slideSpread
      : !this.grounded
      ? spec.airSpread
      : spec.hipSpread;

    this.callbacks.onHudUpdate({
      hp: Math.round(this.hp),
      maxHp: MAX_HEALTH,
      weaponId: this.weaponId,
      ammo: this.ammoByWeapon[this.weaponId],
      magSize: spec.magSize,
      isReloading: this.isReloading,
      reloadProgress: this.isReloading ? 1 - this.reloadTimer / spec.reloadTime : 0,
      isAds: this.isAds,
      isSliding: this.isSliding,
      slideCooldownRatio: Math.max(0, Math.min(1, 1 - this.slideCooldown / SLIDE_COOLDOWN)),
      canSlideCancel: this.isSliding,
      crosshairSpread: Math.round(spreadBase * 520 + this.weaponRecoilOffset * 180),
      hitMarkerType: this.hitMarkerType,
      damageFlash: this.damageFlash,
      damageDirAngle: this.damageFlash > 0.05 ? this.lastHurtDir : null,
      isDead: this.isDead,
      respawnTimer: Math.max(0, this.respawnTimer),
      killerName: this.killerName,
      killerWeapon: this.killerWeapon,
      timeRemaining: Math.max(0, Math.ceil(this.timeRemaining)),
      targetKills: this.targetKills,
      kills: this.kills,
      deaths: this.deaths,
      leaderName: leader?.displayName ?? this.localName,
      leaderKills: leader?.kills ?? this.kills,
      pingMs: this.isOfflineBots ? 0 : this.pingMs,
      transportMode: this.isOfflineBots ? 'offline' : this.transportMode,
      peerCount: this.peerCount,
      killFeed: [...this.killFeed],
      scoreboard: board,
      isPointerLocked: this.isPointerLocked,
      mouseSensitivity: this.mouseSensitivity,
      voxelsBroken: this.world.brokenCount,
      roundNumber: this.roundNumber,
    });
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl.fenceSync) {
      this.frameId = window.setTimeout(cb, 16);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 4);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 16);
      }
    };
    this.frameId = window.setTimeout(poll, 4);
  }

  private tick = (): void => {
    if (this.disposed) return;
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;
    this.elapsed += dt;

    // 60Hz fixed physics step
    this.accumulator += dt;
    const FIXED_DT = 1 / 60;
    while (this.accumulator >= FIXED_DT) {
      this.stepPhysics(FIXED_DT);
      this.accumulator -= FIXED_DT;
    }

    this.updateBots(dt);
    this.updateEffectsAndActors(dt);
    this.updateCameraAndViewModel(dt);

    // 25Hz network position broadcast over low-latency WebRTC DataChannel
    if (this.phase === 'playing' && !this.isOfflineBots && this.network) {
      this.posSendAccum += dt;
      if (this.posSendAccum >= 0.04) {
        this.posSendAccum = 0;
        const moveState: MoveState = this.isDead
          ? 'dead'
          : this.isSliding
          ? 'slide'
          : !this.grounded
          ? 'air'
          : Math.hypot(this.vel.x, this.vel.z) > 1.2
          ? 'run'
          : 'idle';
        this.network.sendLocalPos({
          t: 'pos',
          u: this.localUid,
          n: this.localName,
          x: this.pos.x,
          y: this.pos.y,
          z: this.pos.z,
          yaw: this.yaw,
          p: this.pitch,
          s: moveState,
          w: this.weaponId,
          h: this.hp,
          ts: Date.now(),
        });

        // Host also broadcasts hosted bots
        if (this.network.isHost) {
          for (const b of this.actors.values()) {
            if (!b.isBot) continue;
            this.network.sendLocalPos({
              t: 'pos',
              u: b.uid,
              n: b.displayName,
              x: b.pos.x,
              y: b.pos.y,
              z: b.pos.z,
              yaw: b.yaw,
              p: 0,
              s: b.moveState,
              w: b.weaponId,
              h: b.hp,
              ts: Date.now(),
              bot: true,
            });
          }
        }
      }
    }

    // Throttled HUD updates (10Hz) so React stays super lightweight during combat
    this.hudEmitAccum += dt;
    if (this.phase === 'playing' && this.hudEmitAccum >= 0.1) {
      this.hudEmitAccum = 0;
      this.emitHud();
    }

    this.renderer.render(this.scene, this.camera);

    if (this.isSoftwareGl) this.afterDraw(this.tick);
    else this.frameId = requestAnimationFrame(this.tick);
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('pointercancel', this.onWindowBlur);
    window.removeEventListener('dragstart', this.onDragStart);
    window.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('mouseleave', this.onMouseLeave);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('pointerlockerror', this.onPointerLockError);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);

    this.clearAllActors();
    this.world.dispose();
    this.tracerLines.geometry.dispose();
    (this.tracerLines.material as THREE.Material).dispose();
    this.muzzleFlash.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
