import { json, type RequestHandler } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/admin';
import { UUID_RE, errorResponse, requireDb } from '$lib/server/actor';
import { err, publicPreset } from '$lib/server/presets';
import { restoreQuarantinedPost } from '$lib/server/migration';

function requireId(id: string | undefined) {
	if (!id || !UUID_RE.test(id)) throw err('invalid_id', 'IDの形式が不正です。', 400);
	return id;
}

/** 831.A: 隔離した投稿は通常の投稿へ戻せる（戻すときに移行を試みる）。 */
export const POST: RequestHandler = async ({ params, cookies }) => {
	try {
		requireAdmin(cookies);
		const sql = await requireDb();
		const row = await restoreQuarantinedPost(sql, requireId(params.id));
		return json({ ok: true, post: publicPreset(row) });
	} catch (e) {
		return errorResponse(e, '隔離した投稿を戻せませんでした。');
	}
};

/** 830.A: 隔離した投稿は管理者が消せる。 */
export const DELETE: RequestHandler = async ({ params, cookies }) => {
	try {
		requireAdmin(cookies);
		const sql = await requireDb();
		const rows = (await sql.query('DELETE FROM preset_quarantine WHERE id = $1::uuid RETURNING id', [requireId(params.id)])) as Array<{ id: string }>;
		if (!rows.length) throw err('not_found', '隔離した投稿が見つかりません。', 404);
		return json({ ok: true });
	} catch (e) {
		return errorResponse(e, '隔離した投稿を削除できませんでした。');
	}
};
