import { json, redirect, type RequestHandler } from '@sveltejs/kit';
import { authorizeUrl, cookieOptions, createPkceState, oauthConfigured, PKCE_COOKIE, validateRedirect } from '$lib/server/auth';

export const GET: RequestHandler = async ({ url, cookies }) => {
	if (!oauthConfigured()) {
		return json(
			{ error: { code: 'oauth_not_configured', message: 'OpenRouter認証は未設定です（OPENROUTER_CLIENT_ID / OPENROUTER_CLIENT_SECRET）。ゲスト投稿は引き続き利用できます。' } },
			{ status: 503 }
		);
	}
	const state = createPkceState(validateRedirect(url.searchParams.get('redirect')));
	cookies.set(PKCE_COOKIE, state.cookie, { ...cookieOptions(url), maxAge: 600 });
	const callbackUrl = `${url.origin}/api/auth/openrouter/callback`;
	redirect(302, authorizeUrl(callbackUrl, state.challenge, state.state));
};
