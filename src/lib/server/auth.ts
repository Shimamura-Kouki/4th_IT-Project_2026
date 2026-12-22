import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { err } from './presets';

export const PKCE_COOKIE = 'bvth_or_pkce';
export const SESSION_COOKIE = 'bvth_or_session';
const AUTHORIZE_URL = 'https://openrouter.ai/auth';
const TOKEN_URL = 'https://openrouter.ai/api/v1/auth/keys';
const KEY_URL = 'https://openrouter.ai/api/v1/key';

type Cookies = { get: (name: string) => string | undefined };

export const oauthConfigured = () => Boolean(process.env.OPENROUTER_CLIENT_ID?.trim() && process.env.OPENROUTER_CLIENT_SECRET?.trim());
export const adminConfigured = () => Boolean(process.env.ADMIN_OPENROUTER_USER_ID?.trim());
export const adminUserId = () => process.env.ADMIN_OPENROUTER_USER_ID?.trim() ?? null;

function secret() {
	return process.env.OPENROUTER_CLIENT_SECRET?.trim() ?? '';
}

function sign(value: string) {
	return createHmac('sha256', secret()).update(value).digest('base64url');
}

function safeEqual(a: string, b: string) {
	const ba = Buffer.from(a);
	const bb = Buffer.from(b);
	return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function pack(value: unknown) {
	const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
	return `${payload}.${sign(payload)}`;
}

function unpack<T>(raw: string | undefined | null): T | null {
	if (!raw) return null;
	const [payload, signature, ...extra] = raw.split('.');
	if (!payload || !signature || extra.length) return null;
	if (!safeEqual(signature, sign(payload))) return null;
	try {
		return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as T;
	} catch {
		return null;
	}
}

interface PkceState {
	state: string;
	verifier: string;
	challenge: string;
	redirectTo: string;
	expiresAt: number;
	cookie: string;
}

/** 認可リクエストごとに state と PKCE verifier を生成し、署名付き HttpOnly Cookie に退避する。 */
export function createPkceState(redirectTo: string): PkceState {
	const verifier = randomBytes(32).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	const state = randomBytes(24).toString('base64url');
	const value = { state, verifier, redirectTo, expiresAt: Date.now() + 10 * 60 * 1000 };
	return { state, verifier, challenge, redirectTo, expiresAt: value.expiresAt, cookie: pack(value) };
}

export function readPkceState(raw: string | undefined): { state: string; verifier: string; redirectTo: string } | null {
	const v = unpack<{ state: string; verifier: string; redirectTo: string; expiresAt: number }>(raw);
	if (!v || !v.state || !v.verifier || typeof v.expiresAt !== 'number' || v.expiresAt < Date.now()) return null;
	return { state: v.state, verifier: v.verifier, redirectTo: validateRedirect(v.redirectTo) };
}

/** ログイン前の画面へ戻るための相対パスのみ許可（外部URLへのオープンリダイレクトを防ぐ）。 */
export function validateRedirect(value: unknown): string {
	if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || /[\r\n\\]/.test(value)) return '/';
	return value.slice(0, 300);
}

export function authorizeUrl(callbackUrl: string, challenge: string, state: string) {
	const url = new URL(AUTHORIZE_URL);
	url.searchParams.set('callback_url', callbackUrl);
	url.searchParams.set('code_challenge', challenge);
	url.searchParams.set('code_challenge_method', 'S256');
	url.searchParams.set('state', state);
	// 登録済みクライアントがある場合は識別子も渡す（未設定でもPKCEフローは動作する）。
	const clientId = process.env.OPENROUTER_CLIENT_ID?.trim();
	if (clientId) url.searchParams.set('client_id', clientId);
	return url.toString();
}

interface VerifiedKey {
	key: string;
	userId: string;
	name: string | null;
}

/** 認可コードをユーザー所有キーと交換し、公式APIでキーと所有者IDをサーバー側確認する。キーはDBに保存しない。 */
export async function exchangeCode(code: string, verifier: string): Promise<VerifiedKey> {
	const res = await fetch(TOKEN_URL, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
		signal: AbortSignal.timeout(10_000)
	}).catch(() => null);
	if (!res?.ok) throw err('oauth_exchange_failed', 'OpenRouterとの認証に失敗しました。もう一度お試しください。', 401);
	const data = (await res.json().catch(() => null)) as { key?: string; user_id?: string | null } | null;
	if (!data?.key) throw err('oauth_exchange_failed', '認証情報を取得できませんでした。', 401);
	const verified = await verifyKey(data.key);
	if (!verified) throw err('oauth_key_invalid', 'OpenRouter接続を確認できませんでした。再認証してください。', 401);
	return verified;
}

/** 保存しないキーをリクエスト時だけ照会し、有効性と所有者IDを確認する（53.A 再認証の根拠）。 */
export async function verifyKey(key: string): Promise<VerifiedKey | null> {
	const res = await fetch(KEY_URL, {
		headers: { Authorization: `Bearer ${key}` },
		signal: AbortSignal.timeout(10_000)
	}).catch(() => null);
	if (!res?.ok) return null;
	const body = (await res.json().catch(() => null)) as Record<string, any> | null;
	const data = (body?.data ?? body) as Record<string, any> | null;
	const userId = data?.id ?? data?.user_id ?? data?.user?.id;
	if (typeof userId !== 'string' || !userId) return null;
	const name = typeof data?.name === 'string' ? data.name.slice(0, 80) : null;
	return { key, userId, name };
}

function aesKey() {
	return createHash('sha256').update(`bvth-session:${secret()}`).digest();
}

/** セッションは HttpOnly Cookie のみ。APIキーは暗号化して Cookie 内に置き、JS/DB/ログには出さない。 */
export function createSessionCookie(userId: string, key: string, name: string | null) {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', aesKey(), iv);
	const payload = Buffer.from(JSON.stringify({ userId, key, name, issuedAt: Date.now() }));
	const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
	return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

export interface Session {
	userId: string;
	key: string;
	name: string | null;
}

export function readSession(raw: string | undefined | null): Session | null {
	if (!raw) return null;
	const [ivRaw, tagRaw, dataRaw, ...extra] = raw.split('.');
	if (!ivRaw || !tagRaw || !dataRaw || extra.length) return null;
	try {
		const decipher = createDecipheriv('aes-256-gcm', aesKey(), Buffer.from(ivRaw, 'base64url'));
		decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'));
		const plain = Buffer.concat([decipher.update(Buffer.from(dataRaw, 'base64url')), decipher.final()]);
		const v = JSON.parse(plain.toString('utf8')) as Session;
		if (typeof v?.userId !== 'string' || typeof v?.key !== 'string') return null;
		return v;
	} catch {
		return null;
	}
}

export const getSession = (cookies: Cookies) => readSession(cookies.get(SESSION_COOKIE));

export const isAdmin = (session: Session) => Boolean(adminConfigured() && session.userId === adminUserId());

export function publicSession(session: Session | null) {
	return {
		authenticated: Boolean(session),
		// 906.B: 投稿者表示は名前ではなくOpenRouter認証済み。識別子は公開しない。
		user: session ? { name: null } : null, // 906.B: 表示名は出さない
		admin: Boolean(session && isAdmin(session)),
		// 893.A/910.A: OAuthで取得したキーもクラウドAI/ヘルプAIに使えるよう、認証済み本人へだけ返す。
		hasKey: Boolean(session?.key),
		key: session?.key ?? null
	};
}

export function cookieOptions(url: URL) {
	return { httpOnly: true, sameSite: 'lax' as const, secure: url.protocol === 'https:', path: '/' };
}
