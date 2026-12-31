const GUEST_ID_KEY = 'vb_guest_id';
const NICKNAME_KEY = 'vb_nickname';
const SENSITIVITY_KEY = 'vb_mouse_sens';

export const SHARED_SERVER_ROOM_ID = 'MAIN01';

export function generateRandomNickname(): string {
  const num = 100000 + Math.floor(Math.random() * 900000);
  return `Player_${num}`;
}

export function generateGuestId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let suffix = '';
  for (let i = 0; i < 12; i++) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `g-${suffix}`;
}

export function loadOrCreateGuestIdentity(): { uid: string; displayName: string } {
  try {
    // Use sessionStorage for guest UID so opening 2 normal tabs in the same browser
    // creates 2 distinct players instead of colliding on one shared UID.
    let uid = sessionStorage.getItem(GUEST_ID_KEY) || '';
    if (!/^g-[a-z0-9]{6,20}$/.test(uid)) {
      uid = generateGuestId();
      sessionStorage.setItem(GUEST_ID_KEY, uid);
    }
    let displayName = (localStorage.getItem(NICKNAME_KEY) || '').trim();
    // Migrate previous Korean auto-generated names (e.g. 번개_123) to Player_XXXXXX
    if (!displayName || /^[가-힣]+_\d{3}$/.test(displayName)) {
      displayName = generateRandomNickname();
      localStorage.setItem(NICKNAME_KEY, displayName);
    }
    return { uid, displayName: displayName.slice(0, 20) };
  } catch {
    return { uid: generateGuestId(), displayName: generateRandomNickname() };
  }
}

export function saveNickname(name: string): string {
  const cleaned = name.trim().slice(0, 20) || generateRandomNickname();
  try {
    localStorage.setItem(NICKNAME_KEY, cleaned);
  } catch {
    // Ignore storage quota errors
  }
  return cleaned;
}

export function loadMouseSensitivity(): number {
  try {
    const raw = Number(localStorage.getItem(SENSITIVITY_KEY));
    if (Number.isFinite(raw) && raw >= 0.2 && raw <= 3.0) {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 1.0;
}

export function saveMouseSensitivity(value: number): number {
  const clamped = Math.round(Math.max(0.2, Math.min(3.0, value)) * 100) / 100;
  try {
    localStorage.setItem(SENSITIVITY_KEY, String(clamped));
  } catch {
    // Ignore storage errors
  }
  return clamped;
}
