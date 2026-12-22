import { json, redirect, type RequestHandler } from '@sveltejs/kit';
import { cookieOptions, createSessionCookie, exchangeCode, oauthConfigured, PKCE_COOKIE, readPkceState, SESSION_COOKIE } from '$lib/server/auth';

/** 90.A: OpenRouter OAuth のコールバックはこのパス固定。state/PKCE を検証してからセッションを発行する。 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	if (!oauthConfigured()) {
		return json(
			{ error: { code: 'oauth_not_configured', message: 'OpenRouter認証は未設定です。' } },
			{ status: 503 }
		);
	}
	const stored = readPkceState(cookies.get(PKCE_COOKIE));
	cookies.delete(PKCE_COOKIE, { path: '/' });
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	let target = '/';
	if (!stored || !code || !state || state !== stored.state) {
		target = '/?auth_error=invalid_state';
	} else {
		try {
			const session = await exchangeCode(code, stored.verifier);
			cookies.set(SESSION_COOKIE, createSessionCookie(session.userId, session.key, session.name), cookieOptions(url));
			target = stored.redirectTo;
		} catch (e) {
			const c = (e as { code?: string }).code ?? 'oauth_failed';
			target = `/?auth_error=${encodeURIComponent(c)}`;
		}
	}
	redirect(302, target);
};
