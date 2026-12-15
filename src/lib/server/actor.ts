import { json } from '@sveltejs/kit';
import { getSession, type Session } from './auth';
import { dbUnavailable, getSql, hasDatabase } from './db';
import { ensurePresetSchema, err, isFingerprint } from './presets';
import { hashGuestToken, hashUserId } from './rateLimit';

export type Sql = NonNullable<ReturnType<typeof getSql>>;
type Cookies = { get: (name: string) => string | undefined };

export interface Actor {
	type: 'guest' | 'openrouter';
	/** DBに保存するハッシュ化済み識別子（生のIDは保存しない: 84.A/102.A）。 */
	hash: string;
	session: Session | null;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GUEST_TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** DB未設定時は既存流儀どおり503。設定済みならマイグレーション済みのsqlを返す。 */
export async function requireDb(): Promise<Sql> {
	if (!hasDatabase()) throw err('database_not_configured', dbUnavailable().body.error.message, 503);
	const sql = getSql();
	if (!sql) throw err('database_not_configured', dbUnavailable().body.error.message, 503);
	await ensurePresetSchema(sql);
	return sql;
}

/** ログイン中はOpenRouterアカウント、そうでなければブラウザのゲスト識別子で行為者を決める。 */
export function resolveActor(cookies: Cookies, request: Request): Actor | null {
	const session = getSession(cookies);
	if (session) return { type: 'openrouter', hash: hashUserId(session.userId), session };
	const guestToken = request.headers.get('x-guest-id') ?? '';
	if (GUEST_TOKEN_RE.test(guestToken)) return { type: 'guest', hash: hashGuestToken(guestToken), session: null };
	return null;
}

export function requireActor(cookies: Cookies, request: Request): Actor {
	const actor = resolveActor(cookies, request);
	if (!actor) throw err('invalid_guest_id', '利用者を識別できません。ページを再読み込みしてください。', 400);
	return actor;
}

/** 自分の投稿・サーバー分お気に入りなど、ログイン必須の操作用。ゲストは不可（234.A）。 */
export function requireSession(cookies: Cookies): { session: Session; hash: string } {
	const session = getSession(cookies);
	if (!session) throw err('auth_required', 'この操作にはOpenRouterでのログインが必要です。ゲストは利用できません。', 401);
	return { session, hash: hashUserId(session.userId) };
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
	const text = await request.text();
	if (!text.trim()) return {};
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		throw err('invalid_json', 'JSONの形式が不正です。', 400);
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) throw err('invalid_body', 'JSONボディが必要です。', 400);
	return body as Record<string, unknown>;
}

/**
 * 対象グループのフィンガープリントを解決する。
 * fingerprint直接指定、または代表などの個別投稿ID（postId）指定のどちらでも受け付ける。
 */
export async function resolveGroupFingerprint(
	sql: Sql,
	input: { fingerprint?: unknown; postId?: unknown }
): Promise<string> {
	if (isFingerprint(input.fingerprint)) {
		const rows = (await sql.query('SELECT 1 AS ok FROM preset_posts WHERE fingerprint = $1 LIMIT 1', [
			input.fingerprint
		])) as Array<unknown>;
		if (!rows.length) throw err('not_found', '対象のプリセットが見つかりません。', 404);
		return input.fingerprint;
	}
	if (typeof input.postId === 'string' && UUID_RE.test(input.postId)) {
		const rows = (await sql.query('SELECT fingerprint FROM preset_posts WHERE id = $1::uuid LIMIT 1', [
			input.postId
		])) as Array<{ fingerprint: string }>;
		if (!rows.length) throw err('not_found', '対象のプリセットが見つかりません。', 404);
		return rows[0].fingerprint;
	}
	throw err('invalid_fingerprint', '対象プリセットの指定が不正です。', 400);
}

/** DELETE等でクエリ・ボディどちらからでも対象指定を受け取る。 */
export async function targetFromRequest(request: Request, url: URL) {
	const fingerprint = url.searchParams.get('fingerprint') ?? undefined;
	const postId = url.searchParams.get('postId') ?? undefined;
	if (fingerprint || postId) return { fingerprint, postId };
	const body = await readJsonBody(request).catch(() => ({}) as Record<string, unknown>);
	return { fingerprint: body.fingerprint, postId: body.postId };
}

/** 103.A: APIエラーは {error:{code,message}} に統一する。 */
export function errorResponse(e: unknown, fallbackMessage = '処理を受け付けられませんでした。') {
	const code = (e as { code?: string }).code ?? 'invalid_request';
	const status = (e as { status?: number }).status ?? 400;
	const message = e instanceof Error ? e.message : fallbackMessage;
	const details = (e as { details?: unknown }).details;
	return json({ error: { code, message, ...(details ? { details } : {}) } }, { status });
}
