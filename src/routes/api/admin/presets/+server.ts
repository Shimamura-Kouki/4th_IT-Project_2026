import { json, type RequestHandler } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/admin';
import { errorResponse, requireDb } from '$lib/server/actor';
import { parsePositiveInt, publicPreset, type PresetPostRow } from '$lib/server/presets';

/** 管理者ページの投稿一覧: 425.A 新しい順、426.A 検索可、95.B 削除は個別投稿のみ。 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	try {
		requireAdmin(cookies);
		const sql = await requireDb();
		const limit = parsePositiveInt(url.searchParams.get('limit'), 20, 1, 100);
		const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
		let cursor: { created_at: string; id: string } | null = null;
		const cursorRaw = url.searchParams.get('cursor');
		if (cursorRaw) {
			try {
				const o = JSON.parse(Buffer.from(cursorRaw, 'base64url').toString('utf8'));
				if (o && typeof o.created_at === 'string' && typeof o.id === 'string') cursor = o;
			} catch {
				cursor = null;
			}
		}
		const params: unknown[] = [];
		const p = (v: unknown) => {
			params.push(v);
			return `$${params.length}`;
		};
		const where: string[] = [];
		if (q) {
			const qp = p(`%${q}%`);
			where.push(`(p.title ILIKE ${qp} OR COALESCE(p.description,'') ILIKE ${qp} OR p.video_codec ILIKE ${qp} OR p.id::text ILIKE ${qp})`);
		}
		if (cursor) {
			const cAt = p(cursor.created_at);
			const cId = p(cursor.id);
			where.push(`(p.created_at < ${cAt}::timestamptz OR (p.created_at = ${cAt}::timestamptz AND p.id < ${cId}::uuid))`);
		}
		const limitP = p(limit + 1);
		const rows = (await sql.query(
			`SELECT p.*,
				(SELECT COUNT(*)::int FROM likes l WHERE l.fingerprint = p.fingerprint) AS like_count
			FROM preset_posts p
			${where.length ? `WHERE ${where.join(' AND ')}` : ''}
			ORDER BY p.created_at DESC, p.id DESC
			LIMIT ${limitP}`,
			params
		)) as PresetPostRow[];
		const items = rows.slice(0, limit).map((r) => publicPreset(r));
		const last = rows.length > limit ? rows[limit - 1] : null;
		return json({
			items,
			nextCursor: last
				? Buffer.from(JSON.stringify({ created_at: String(last.created_at), id: String(last.id) })).toString('base64url')
				: null
		});
	} catch (e) {
		return errorResponse(e, '投稿一覧を取得できませんでした。');
	}
};
