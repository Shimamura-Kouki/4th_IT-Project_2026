import { json, type RequestHandler } from '@sveltejs/kit';
import { randomUUID } from 'node:crypto';
import { adminConfigured, getSession, isAdmin, verifyKey } from '$lib/server/auth';
import { UUID_RE, errorResponse, readJsonBody, requireDb } from '$lib/server/actor';
import { cleanupOldDeletionLogs, cleanupOrphanGroupData, err } from '$lib/server/presets';
import { hashUserId } from '$lib/server/rateLimit';

/**
 * 管理者削除: 61.A/73.A 単一ID照合、未設定時は無効化。95.B 個別投稿のみ、235.A 30日制限なし、
 * 96.A 確認2回（画面側）+ 432.A 2回目はタイトル入力（サーバーでも照合）、
 * 97.A 削除ログをDBに残す、98.A ログは90日で消す、434.A 取り消せない。
 */
export const DELETE: RequestHandler = async ({ cookies, params, request }) => {
	try {
		if (!adminConfigured()) {
			return json({ error: { code: 'admin_disabled', message: '管理者削除は未設定です（ADMIN_OPENROUTER_USER_ID）。' } }, { status: 403 });
		}
		const session = getSession(cookies);
		if (!session || !isAdmin(session)) {
			return json({ error: { code: 'forbidden', message: '管理者のみ利用できます。' } }, { status: 403 });
		}
		const sql = await requireDb();
		const id = params.id ?? '';
		if (!UUID_RE.test(id)) throw err('invalid_id', 'IDが不正です。', 400);

		const body = await readJsonBody(request).catch(() => ({}) as Record<string, unknown>);
		const confirmTitle = typeof body.title === 'string' ? body.title : '';
		// 909.B: 削除のたびにOpenRouterキーを再確認してから削除する。
		const verified = await verifyKey(session.key);
		if (!verified || !isAdmin(verified)) {
			return json({ error: { code: 'admin_reverify_failed', message: 'OpenRouterキーの再確認に失敗したため削除できません。再ログインしてお試しください。' } }, { status: 403 });
		}

		const rows = (await sql.query('SELECT id, title FROM preset_posts WHERE id = $1::uuid LIMIT 1', [id])) as Array<{
			id: string;
			title: string;
		}>;
		if (!rows.length) throw err('not_found', '投稿が見つかりません。', 404);
		if (confirmTitle !== rows[0].title) {
			throw err('title_mismatch', '確認のため、投稿タイトルを正確に入力してください。', 400);
		}

		// 物理削除とログ記録を1文で行う。管理者IDの生値は保存せずハッシュ化する。
		const deleted = (await sql.query(
			`WITH del AS (
				DELETE FROM preset_posts WHERE id = $1::uuid RETURNING id, title
			),
			log AS (
				INSERT INTO admin_deletion_logs (id, post_id, post_title, admin_hash, admin_name)
				SELECT $2::uuid, del.id, del.title, $3, $4 FROM del
				RETURNING id
			)
			SELECT id, title FROM del`,
			[id, randomUUID(), hashUserId(session.userId), session.name]
		)) as Array<{ id: string; title: string }>;
		if (!deleted.length) throw err('not_found', '投稿が見つかりません。', 404);

		await sql.query('DELETE FROM preset_edit_redirects WHERE new_id = $1::uuid OR old_id = $1::uuid', [id]);
		await cleanupOrphanGroupData(sql);
		await cleanupOldDeletionLogs(sql);
		return json({ ok: true, deletedTitle: deleted[0].title });
	} catch (e) {
		return errorResponse(e, '削除できませんでした。');
	}
};
