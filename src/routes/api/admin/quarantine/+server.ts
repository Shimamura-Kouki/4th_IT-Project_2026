import { json, type RequestHandler } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/admin';
import { errorResponse, requireDb } from '$lib/server/actor';
import { parsePositiveInt } from '$lib/server/presets';
import { restoreQuarantinedPost, type QuarantineRow } from '$lib/server/migration';

/** 562.A: 隔離した投稿は管理者ページで見られる。非管理者は404（431.A）。 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	try {
		requireAdmin(cookies);
		const sql = await requireDb();
		const limit = parsePositiveInt(url.searchParams.get('limit'), 20, 1, 100);
		// 902.A: 復旧は移行が成功した場合のみ。手動復旧は付けず、取得時に自動で移行を試みる。
		const pending = (await sql.query('SELECT id FROM preset_quarantine ORDER BY quarantined_at DESC LIMIT $1', [limit])) as Array<{ id: string }>;
		for (const q of pending) {
			try { await restoreQuarantinedPost(sql, q.id); } catch { /* 移行できなければ隔離のまま */ }
		}
		const rows = (await sql.query(
			`SELECT id, original_id, title, reason, row_json, original_created_at, quarantined_at
			 FROM preset_quarantine ORDER BY quarantined_at DESC LIMIT $1`,
			[limit]
		)) as QuarantineRow[];
		return json({
			items: rows.map((r) => ({
				id: r.id,
				originalId: r.original_id,
				title: r.title,
				reason: r.reason,
				settings: r.row_json?.settings_json ?? null,
				authorType: r.row_json?.author_type ?? null,
				originalCreatedAt: r.original_created_at,
				quarantinedAt: r.quarantined_at
			}))
		});
	} catch (e) {
		return errorResponse(e, '隔離した投稿を取得できませんでした。');
	}
};
