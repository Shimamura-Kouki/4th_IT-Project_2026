// 認証情報の暗号化保存（#12 / 11.C / 18.A / 68.A / 672.A / 673.A）。
// 初期状態ではメモリのみ。利用者が明示的に希望した場合だけ、パスフレーズで
// 暗号化してブラウザ（localStorage）に保存する。サーバー・DB・ログには保存しない。
// 暗号化対象はAPIキー・アクセストークン・リフレッシュトークン。モデルIDは別保存（68.A）。
import { aiError } from './ai';

export interface Credentials {
  apiKey: string;
  accessToken?: string;
  refreshToken?: string;
}

const STORAGE_KEY = 'bvth-encrypted-credentials';
const SESSION_KEY = 'bvth-session-credentials';
const ITERATIONS = 600_000; // PBKDF2-HMAC-SHA256

const enc = new TextEncoder();
const dec = new TextDecoder();
const toB64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export interface EncryptedBlob {
  version: 1; kdf: 'PBKDF2-SHA256'; iterations: number;
  salt: string; iv: string; ciphertext: string; createdAt: string;
}

export async function encryptCredentials(creds: Credentials, passphrase: string): Promise<EncryptedBlob> {
  if (!passphrase) throw aiError('passphrase_required', 'パスフレーズを入力してください。');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource }, key, enc.encode(JSON.stringify(creds))
  );
  return {
    version: 1, kdf: 'PBKDF2-SHA256', iterations: ITERATIONS,
    salt: toB64(salt), iv: toB64(iv), ciphertext: toB64(ciphertext),
    createdAt: new Date().toISOString()
  };
}

export async function decryptCredentials(blob: EncryptedBlob, passphrase: string): Promise<Credentials> {
  try {
    const key = await deriveKey(passphrase, fromB64(blob.salt), blob.iterations || ITERATIONS);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(blob.iv) as BufferSource }, key, fromB64(blob.ciphertext) as BufferSource
    );
    const parsed = JSON.parse(dec.decode(plain)) as Credentials;
    if (!parsed || typeof parsed.apiKey !== 'string') throw new Error('形式が不正です');
    return parsed;
  } catch {
    // 673.A: 暗号化の解除に失敗したらエラーで知らせる。
    throw aiError('decrypt_failed', '復号に失敗しました。パスフレーズが違うか、保存データが壊れています。');
  }
}

export function loadEncryptedBlob(): EncryptedBlob | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const blob = JSON.parse(raw) as EncryptedBlob;
    return blob?.version === 1 && blob.ciphertext ? blob : null;
  } catch { return null; }
}
export const saveEncryptedBlob = (blob: EncryptedBlob) => localStorage.setItem(STORAGE_KEY, JSON.stringify(blob));
export const clearEncryptedBlob = () => { try { localStorage.removeItem(STORAGE_KEY); } catch {} };

// --- ブラウザセッション中の保持（68.A: タブを閉じても再入力不要、ブラウザ終了まで） ---
// 平文は localStorage / sessionStorage に置かない（#12）。取り出し不可のセッション鍵を
// IndexedDB に置き、暗号文だけを sessionStorage に置く。ブラウザを閉じると
// sessionStorage が消えるため、再び開いたときはパスフレーズ入力が必要になる（672.A）。
function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('bvth-vault', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('keys');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function sessionKey(create: boolean): Promise<CryptoKey | null> {
  const db = await idb();
  try {
    const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
      const req = db.transaction('keys').objectStore('keys').get('session-key');
      req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
      req.onerror = () => reject(req.error);
    });
    if (existing) return existing;
    if (!create) return null;
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction('keys', 'readwrite').objectStore('keys').put(key, 'session-key');
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    return key;
  } finally { db.close(); }
}

export async function saveSessionCredentials(creds: Credentials): Promise<void> {
  const key = await sessionKey(true);
  if (!key) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource }, key, enc.encode(JSON.stringify(creds))
  );
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ iv: toB64(iv), ciphertext: toB64(ciphertext) }));
}

export async function loadSessionCredentials(): Promise<Credentials | null> {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const key = await sessionKey(false);
    if (!key) return null;
    const { iv, ciphertext } = JSON.parse(raw) as { iv: string; ciphertext: string };
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(iv) as BufferSource }, key, fromB64(ciphertext) as BufferSource
    );
    const parsed = JSON.parse(dec.decode(plain)) as Credentials;
    return typeof parsed?.apiKey === 'string' && parsed.apiKey ? parsed : null;
  } catch { return null; }
}

export function clearSessionCredentials(): void {
  try { sessionStorage.removeItem(SESSION_KEY); } catch {}
}
