import { json, type RequestHandler } from '@sveltejs/kit';
import { getSession, oauthConfigured, publicSession } from '$lib/server/auth';

/** APIキー・識別子の生値は返さない。表示名のみを画面に渡す（29.A）。 */
export const GET: RequestHandler = async ({ cookies }) => {
	return json({ configured: oauthConfigured(), ...publicSession(getSession(cookies)) });
};
