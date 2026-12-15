import { json, type RequestHandler } from '@sveltejs/kit';
import { PKCE_COOKIE, SESSION_COOKIE } from '$lib/server/auth';

/** 435.A/436.A: 共通の入口から確認なしで、このブラウザのセッションだけを破棄する。 */
export const POST: RequestHandler = async ({ cookies }) => {
	cookies.delete(SESSION_COOKIE, { path: '/' });
	cookies.delete(PKCE_COOKIE, { path: '/' });
	return json({ ok: true });
};
