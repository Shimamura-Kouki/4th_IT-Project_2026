import { json, type RequestHandler } from '@sveltejs/kit';
import { adminConfigured, oauthConfigured } from '$lib/server/auth';
import { AUTH_POST_LIMIT, GUEST_POST_LIMIT } from '$lib/server/rateLimit';
import { turnstileConfigured, turnstileSiteKey } from '$lib/server/turnstile';

/** 公開しても安全な設定フラグのみ。シークレット値は一切返さない。 */
export const GET: RequestHandler = async () => {
	return json({
		database: Boolean(process.env.DATABASE_URL?.trim()),
		oauth: oauthConfigured(),
		turnstile: turnstileConfigured(),
		turnstileSiteKey: turnstileSiteKey(),
		admin: adminConfigured(),
		limits: { guest: GUEST_POST_LIMIT, authenticated: AUTH_POST_LIMIT }
	});
};
