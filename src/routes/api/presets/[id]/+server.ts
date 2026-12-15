import { json, type RequestHandler } from '@sveltejs/kit';
import { dbUnavailable, getSql, hasDatabase } from '$lib/server/db';
import { applyPresetSchema, publicPreset, type PresetPostRow } from '$lib/server/presets';

let schemaReady: Promise<void> | null = null;
async function ensureSchema(sql: NonNullable<ReturnType<typeof getSql>>) {
	if (!schemaReady) schemaReady = applyPresetSchema(sql);
	return schemaReady;
}

export const GET: RequestHandler = async ({ params }) => {
	if (!hasDatabase()) return json(dbUnavailable().body, { status: dbUnavailable().status });
	const sql = getSql();
	if (!sql) return json(dbUnavailable().body, { status: dbUnavailable().status });
	await ensureSchema(sql);

	const id = params.id;
	if (!id || !/^[0-9a-fA-F-]{36}$/.test(id)) {
		return json({ error: { code: 'invalid_id', message: 'IDの形式が不正です。' } }, { status: 400 });
	}

	const rows = (await sql.query(
		`SELECT p.*,
			(SELECT COUNT(*)::int FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_post_count,
			(SELECT MIN(g.created_at) FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_first_at,
			(SELECT MAX(g.created_at) FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_latest_at,
			(SELECT BOOL_OR(g.author_type='openrouter') FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_has_verified,
			(SELECT g.id FROM preset_posts g WHERE g.fingerprint = p.fingerprint ORDER BY g.created_at DESC LIMIT 1) AS group_representative_id
		FROM preset_posts p WHERE p.id = $1::uuid LIMIT 1`,
		[id]
	)) as PresetPostRow[];

	if (!rows.length) {
		return json({ error: { code: 'not_found', message: 'プリセットが見つかりません。' } }, { status: 404 });
	}
	return json({ post: publicPreset(rows[0]) });
};
