import { adminConfigured, getSession, isAdmin, type Session } from './auth';
import { err } from './presets';

type Cookies = { get: (name: string) => string | undefined };

/**
 * 61.A/73.A: 管理者は環境変数の単一IDと照合する。未設定時は管理者機能を無効化する。
 * 431.A: 管理者でない人が /admin を開いたら404。APIも存在を明かさず404で返す
 * （既存の削除APIだけは未設定時403 admin_disabled を維持する）。
 */
export function requireAdmin(cookies: Cookies): Session {
	const session = getSession(cookies);
	if (!adminConfigured() || !session || !isAdmin(session)) {
		throw err('not_found', 'ページが見つかりません。', 404);
	}
	return session;
}
