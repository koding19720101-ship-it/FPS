export type WeaponId = 'ak47' | 'm4a1' | 'mp5' | 'm870' | 'awp';

export type MoveState = 'idle' | 'run' | 'slide' | 'air' | 'dead';

export type GamePhase = 'lobby' | 'room_lobby' | 'playing' | 'paused' | 'ended';

export type VoxelType = 'ground' | 'asphalt' | 'concrete' | 'brick' | 'wood' | 'glass' | 'border';

export type TransportMode = 'offline' | 'p2p' | 'hybrid' | 'fallback';

export const MAX_HEALTH = 150;
export const TARGET_KILLS_DEFAULT = 20;
export const MATCH_DURATION_SEC = 300;
export const RESPAWN_SECONDS = 3.0;
export const MAX_PLAYERS = 8;

// Validation constants synced verbatim with firebase-blueprint.json
export const ROOM_CODE_REGEX = /^[A-Z0-9]{6}$/;
export const VALID_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
export const ROOM_NAME_MAX_LEN = 36;
export const DISPLAY_NAME_MAX_LEN = 24;
export const SUMMARY_MAX_LEN = 120;

export interface WeaponSpec {
  id: WeaponId;
  name: string;
  role: string;
  slot: number;
  damageBody: number;
  damageHead: number;
  pellets: number;
  rpm: number;
  magSize: number;
  reloadTime: number;
  voxelDamage: number;
  moveMultiplier: number;
  range: number;
  falloffStart: number;
  minDamageRatio: number;
  hipSpread: number;
  adsSpread: number;
  slideSpread: number;
  airSpread: number;
  recoilPitch: number;
  recoilYaw: number;
  adsFov: number;
  hasScope: boolean;
  auto: boolean;
  shotsToKillBody: string;
  shotsToKillHead: string;
}

export interface RoomInfo {
  id: string;
  roomCode: string;
  name: string;
  hostId: string;
  status: 'lobby' | 'playing' | 'ended';
  isPublic: boolean;
  maxPlayers: number;
  targetKills: number;
  playerCount: number;
  botCount: number;
  roundNumber: number;
}

export interface RoomPlayerInfo {
  uid: string;
  roomId: string;
  displayName: string;
  weaponId: WeaponId;
  kills: number;
  deaths: number;
  hp: number;
  posX: number;
  posY: number;
  posZ: number;
  yaw: number;
  pitch: number;
  moveState: MoveState;
  isBot?: boolean;
  pingMs?: number;
}

export interface KillFeedEntry {
  id: string;
  killerName: string;
  victimName: string;
  weaponId: WeaponId;
  headshot: boolean;
  timestamp: number;
}

export interface ScoreboardRow {
  uid: string;
  displayName: string;
  weaponId: WeaponId;
  kills: number;
  deaths: number;
  assists: number;
  damageDealt: number;
  damageTaken: number;
  pingMs: number;
  isBot: boolean;
  isLocal: boolean;
}

export interface HudSnapshot {
  hp: number;
  maxHp: number;
  weaponId: WeaponId;
  ammo: number;
  magSize: number;
  isReloading: boolean;
  reloadProgress: number;
  isAds: boolean;
  isSliding: boolean;
  slideCooldownRatio: number; // 1 = ready, 0 = just used
  canSlideCancel: boolean;
  crosshairSpread: number;
  hitMarkerType: 'none' | 'hit' | 'headshot' | 'kill';
  damageFlash: number;
  damageDirAngle: number | null;
  isDead: boolean;
  respawnTimer: number;
  killerName: string;
  killerWeapon: WeaponId | null;
  timeRemaining: number;
  targetKills: number;
  kills: number;
  deaths: number;
  leaderName: string;
  leaderKills: number;
  pingMs: number;
  transportMode: TransportMode;
  peerCount: number;
  killFeed: KillFeedEntry[];
  scoreboard: ScoreboardRow[];
  isPointerLocked: boolean;
  mouseSensitivity: number;
  voxelsBroken: number;
  roundNumber: number;
}

// WebRTC Wire Packets
export interface PosPacket {
  t: 'pos';
  u: string; // uid
  n: string; // displayName
  x: number;
  y: number;
  z: number;
  yaw: number;
  p: number; // pitch
  s: MoveState;
  w: WeaponId;
  h: number; // hp
  ts: number; // sender timestamp
  bot?: boolean;
}

export type ReliablePacket =
  | { t: 'fire'; u: string; w: WeaponId; ox: number; oy: number; oz: number; dx: number; dy: number; dz: number; ts: number }
  | { t: 'hit'; pid?: string; from: string; fromName?: string; target: string; dmg: number; w: WeaponId; hs: boolean; ts: number }
  | { t: 'kill'; pid?: string; killer: string; killerName: string; victim: string; victimName: string; w: WeaponId; hs: boolean; ts: number }
  | { t: 'respawn'; pid?: string; u: string; x: number; y: number; z: number; ts: number }
  | { t: 'vdmg'; k: string; d: number; w: WeaponId; ts: number }
  | { t: 'vset'; k: string; hp: number; ts: number }
  | { t: 'score'; u: string; k: number; d: number; n: string; w: WeaponId; bot?: boolean }
  | { t: 'roundStart'; roundNumber: number; startAt: number }
  | { t: 'roundEnd'; winnerName: string; winnerKills: number; roundNumber: number }
  | { t: 'ping'; id: number; ts: number }
  | { t: 'pong'; id: number; ts: number }
  | { t: 'ack'; pid: string }
  | { t: 'welcome'; roundNumber: number; deltas: Record<string, number>; status: 'lobby' | 'playing' | 'ended'; timeRemaining: number };
