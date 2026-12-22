import { json, type RequestHandler } from '@sveltejs/kit';
import { adminConfigured, oauthConfigured } from '$lib/server/auth';
import { AUTH_POST_LIMIT, GUEST_POST_LIMIT } from '$lib/server/rateLimit';
import { turnstileConfigured, turnstileSiteKey } from '$lib/server/turnstile';
import { getSql, hasDatabase } from '$lib/server/db';
import { ensurePresetSchema } from '$lib/server/presets';
import { getCapacityStatus, publicCapacity } from '$lib/server/capacity';

/**
 * 公開しても安全な設定フラグのみ。シークレット値は一切返さない。
 * 容量状態（279.A/280.A）も、ゲスト停止中かどうかを投稿前に出すために含める
 * （使用量の詳細は管理者ページのみ。ここでは停止状態だけ）。
 */
export const GET: RequestHandler = async () => {
	let capacity: { known: boolean; guestStopped: boolean } | null = null;
	if (hasDatabase()) {
		try {
			const sql = getSql();
			if (sql) {
				await ensurePresetSchema(sql);
				const status = await getCapacityStatus(sql);
				const pub = publicCapacity(status);
				capacity = { known: pub.known, guestStopped: pub.guestStopped };
			}
		} catch {
			capacity = { known: false, guestStopped: true };
		}
	}
	return json({
		database: hasDatabase(),
		oauth: oauthConfigured(),
		turnstile: turnstileConfigured(),
		turnstileSiteKey: turnstileSiteKey(),
		admin: adminConfigured(),
		limits: { guest: GUEST_POST_LIMIT, authenticated: AUTH_POST_LIMIT },
		capacity
	});
};
