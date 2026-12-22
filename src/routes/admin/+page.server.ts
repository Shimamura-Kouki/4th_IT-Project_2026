import { error } from '@sveltejs/kit';
import { adminConfigured, getSession, isAdmin } from '$lib/server/auth';
import type { PageServerLoad } from './$types';

/** 431.A: 管理者でない人が /admin を開いたら404を返す。73.A 未設定時も無効（404）。 */
export const load: PageServerLoad = async ({ cookies }) => {
	const session = getSession(cookies);
	if (!adminConfigured() || !session || !isAdmin(session)) {
		error(404, 'ページが見つかりません。');
	}
	return { adminName: session.name };
};
