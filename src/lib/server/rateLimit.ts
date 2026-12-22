import { createHash } from 'node:crypto';
import { err } from './presets';

export const GUEST_POST_LIMIT = 10;
export const AUTH_POST_LIMIT = 30;

type Sql = { query: (q: string, params?: unknown[]) => Promise<unknown> };

export interface RateResult {
	limit: number;
	remaining: number;
	retryAfterSeconds: number;
	retryAfterLabel: string;
}

/** ブラウザ識別子は生のまま保存せずハッシュ化する（IPは使わない）。 */
export function hashGuestToken(token: string): string {
	return createHash('sha256').update(`guest:${token}`).digest('hex');
}

export function hashUserId(userId: string): string {
	return createHash('sha256').update(`openrouter:${userId}`).digest('hex');
}

/** 275.A〜278.A: 1分以上は分（切り上げ）、1分未満は秒で案内する。 */
export function formatWait(seconds: number): string {
	const s = Math.max(1, Math.ceil(seconds));
	return s < 60 ? `${s}秒` : `${Math.ceil(s / 60)}分`;
}

/** 投稿1件につき1行をDBに記録し、直近1時間の件数で制限する（サーバーレス間で共有）。 */
export async function consumePostQuota(sql: Sql, keyHash: string, authorType: 'guest' | 'openrouter'): Promise<RateResult> {
	const limit = authorType === 'guest' ? GUEST_POST_LIMIT : AUTH_POST_LIMIT;
	let rows: Array<{ c: number; inserted: number; reset_at: string | null }>;
	try {
		rows = (await sql.query(
			`
			WITH cleanup AS (
				DELETE FROM post_rate_limits WHERE created_at < NOW() - INTERVAL '1 hour' RETURNING 1
			),
			counts AS (
				SELECT COUNT(*)::int AS c FROM post_rate_limits
				WHERE key_hash = $1 AND created_at > NOW() - INTERVAL '1 hour'
			),
			ins AS (
				INSERT INTO post_rate_limits (key_hash, author_type)
				SELECT $1, $2 FROM counts WHERE c < $3 RETURNING 1
			),
			reset AS (
				SELECT MIN(created_at) + INTERVAL '1 hour' AS reset_at FROM post_rate_limits
				WHERE key_hash = $1 AND created_at > NOW() - INTERVAL '1 hour'
			)
			SELECT counts.c, (SELECT COUNT(*)::int FROM ins) AS inserted, (SELECT reset_at FROM reset) AS reset_at FROM counts
			`,
			[keyHash, authorType, limit]
		)) as typeof rows;
	} catch {
		throw err('rate_limit_unavailable', '投稿回数の確認ができません。しばらくしてからお試しください。', 503);
	}
	const row = rows?.[0];
	if (!row) throw err('rate_limit_unavailable', '投稿回数の確認ができません。', 503);
	if (row.inserted === 1) {
		return { limit, remaining: Math.max(0, limit - Number(row.c) - 1), retryAfterSeconds: 0, retryAfterLabel: '' };
	}
	const seconds = row.reset_at ? Math.max(1, Math.ceil((new Date(row.reset_at).getTime() - Date.now()) / 1000)) : 3600;
	const label = formatWait(seconds);
	throw Object.assign(err('rate_limit_exceeded', `投稿上限（1時間${limit}件）に達しました。${label}後にもう一度お試しください。`, 429), {
		details: { limit, remaining: 0, retryAfterSeconds: seconds, retryAfterLabel: label }
	});
}
