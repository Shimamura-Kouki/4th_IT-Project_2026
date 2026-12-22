import { json, type RequestHandler } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/admin';
import { errorResponse, requireDb } from '$lib/server/actor';
import { cleanupOldDeletionLogs, parsePositiveInt } from '$lib/server/presets';

/**
 * 削除ログ: 427.A 管理者ページで見られる、428.A 新しい順、429.A/829.A タイトルと管理者で検索、
 * 512.A 削除日時・管理者・投稿タイトルを出す、98.A 90日で消す。
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	try {
		requireAdmin(cookies);
		const sql = await requireDb();
		await cleanupOldDeletionLogs(sql);
		const limit = parsePositiveInt(url.searchParams.get('limit'), 20, 1, 100);
		const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
		const params: unknown[] = [];
		let where = '';
		if (q) {
			params.push(`%${q}%`);
			where = `WHERE post_title ILIKE $1 OR COALESCE(admin_name,'') ILIKE $1 OR admin_hash ILIKE $1`;
		}
		params.push(limit);
		const rows = (await sql.query(
			`SELECT id, post_id, post_title, admin_name, created_at
			FROM admin_deletion_logs ${where}
			ORDER BY created_at DESC, id DESC
			LIMIT $${params.length}`,
			params
		)) as Array<{ id: string; post_id: string; post_title: string; admin_name: string | null; created_at: string }>;
		return json({
			items: rows.map((r) => ({
				id: r.id,
				postId: r.post_id,
				postTitle: r.post_title,
				adminName: r.admin_name,
				deletedAt: r.created_at
			}))
		});
	} catch (e) {
		return errorResponse(e, '削除ログを取得できませんでした。');
	}
};
