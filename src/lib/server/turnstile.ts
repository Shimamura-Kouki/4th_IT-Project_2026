import { err } from './presets';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export const turnstileConfigured = () => Boolean(process.env.TURNSTILE_SITE_KEY?.trim() && process.env.TURNSTILE_SECRET_KEY?.trim());
export const turnstileSiteKey = () => process.env.TURNSTILE_SITE_KEY?.trim() ?? null;

/** ゲスト投稿専用。未設定・通信障害・検証失敗のいずれも投稿を止め、無条件に無効化しない。 */
export async function verifyTurnstile(token: unknown, remoteip?: string): Promise<void> {
	if (!turnstileConfigured()) {
		throw err('turnstile_unavailable', 'Bot対策（Turnstile）が未設定のため、ゲスト投稿を一時停止しています。設定完了まで投稿できません。', 503);
	}
	if (typeof token !== 'string' || !token || token.length > 2048) {
		throw err('turnstile_required', 'Bot対策の確認が完了していません。少し待ってからもう一度お試しください。', 400);
	}
	const body = new URLSearchParams({ secret: process.env.TURNSTILE_SECRET_KEY!.trim(), response: token });
	if (remoteip) body.set('remoteip', remoteip);
	const res = await fetch(VERIFY_URL, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body,
		signal: AbortSignal.timeout(8_000)
	}).catch(() => null);
	if (!res) throw err('turnstile_unavailable', 'Bot対策の確認サービスに接続できません。投稿を一時停止しています。', 503);
	if (res.status >= 500) throw err('turnstile_unavailable', 'Bot対策の確認サービスが障害中です。投稿を一時停止しています。', 503);
	if (!res.ok) throw err('turnstile_failed', 'Bot対策の確認に失敗しました。もう一度お試しください。', 400);
	const result = (await res.json().catch(() => null)) as { success?: boolean } | null;
	if (!result?.success) throw err('turnstile_failed', 'Bot対策の確認に失敗しました。もう一度お試しください。', 400);
}
