import { json, type RequestHandler } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/admin';
import { errorResponse, requireDb } from '$lib/server/actor';
import { getCapacityStatus, publicCapacity } from '$lib/server/capacity';

/** 513.A/837.A: 容量の残量は管理者ページを開いたときに取得して出す。管理者以外には存在を明かさない（404）。 */
export const GET: RequestHandler = async ({ cookies }) => {
	try {
		requireAdmin(cookies);
		const sql = await requireDb();
		const status = await getCapacityStatus(sql);
		return json({ capacity: publicCapacity(status) });
	} catch (e) {
		return errorResponse(e, '容量の残量を取得できませんでした。');
	}
};
