import { json, type RequestHandler } from '@sveltejs/kit';
import { adminConfigured, getSession, isAdmin } from '$lib/server/auth';
import { dbUnavailable, getSql, hasDatabase } from '$lib/server/db';
import { applyPresetSchema } from '$lib/server/presets';

let schemaReady: Promise<void> | null = null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 61.A/73.A: 単一の管理者ID照合。未設定時は削除機能そのものを無効化する。 */
export const DELETE: RequestHandler = async ({ cookies, params }) => {
	if (!adminConfigured()) {
		return json({ error: { code: 'admin_disabled', message: '管理者削除は未設定です（ADMIN_OPENROUTER_USER_ID）。' } }, { status: 403 });
	}
	const session = getSession(cookies);
	if (!session || !isAdmin(session)) {
		return json({ error: { code: 'forbidden', message: '管理者のみ利用できます。' } }, { status: 403 });
	}
	if (!hasDatabase()) return json(dbUnavailable().body, { status: dbUnavailable().status });
	const sql = getSql();
	if (!sql) return json(dbUnavailable().body, { status: dbUnavailable().status });
	if (!schemaReady) schemaReady = applyPresetSchema(sql);
	await schemaReady;
	const id = params.id ?? '';
	if (!UUID.test(id)) return json({ error: { code: 'invalid_id', message: 'IDが不正です。' } }, { status: 400 });
	const rows = (await sql.query('DELETE FROM preset_posts WHERE id = $1::uuid RETURNING id', [id])) as Array<{ id: string }> | null;
	return rows?.length ? json({ ok: true }) : json({ error: { code: 'not_found', message: '投稿が見つかりません。' } }, { status: 404 });
};
