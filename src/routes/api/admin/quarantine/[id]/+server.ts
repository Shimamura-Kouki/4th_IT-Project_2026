import { json, type RequestHandler } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/admin';
import { UUID_RE, errorResponse, requireDb } from '$lib/server/actor';
import { err } from '$lib/server/presets';

function requireId(id: string | undefined) {
	if (!id || !UUID_RE.test(id)) throw err('invalid_id', 'IDの形式が不正です。', 400);
	return id;
}

// 902.A: 管理者の手動復旧は付けない。復旧は移行が成功した場合のみ（取得時に自動で試みる）。
export const POST: RequestHandler = async () => {
	return json({ error: { code: 'not_found', message: '見つかりません。' } }, { status: 404 });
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
