import { json, type RequestHandler } from '@sveltejs/kit';
import { errorResponse, requireDb, requireSession } from '$lib/server/actor';
import { isWithinEditDeleteDeadline, parsePositiveInt, publicPreset, type PresetPostRow } from '$lib/server/presets';

/**
 * 自分の投稿一覧: 193.A /presets/mine、415.A/844.A 新しい順だけ、424.A 検索可。
 * 44.A 履歴は本人（と管理者）のみ。ここでは本人の分だけを返し、他人の履歴は取得できない。
 * ゲストは編集・削除不可のためログイン必須（234.A）。
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	try {
		const sql = await requireDb();
		const { hash } = requireSession(cookies);
		const limit = parsePositiveInt(url.searchParams.get('limit'), 20, 1, 100);
		const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
		const cursorRaw = url.searchParams.get('cursor');
		let cursor: { created_at: string; id: string } | null = null;
		if (cursorRaw) {
			try {
				const o = JSON.parse(Buffer.from(cursorRaw, 'base64url').toString('utf8'));
				if (o && typeof o.created_at === 'string' && typeof o.id === 'string') cursor = o;
			} catch {
				cursor = null;
			}
		}

		const params: unknown[] = [hash];
		const p = (v: unknown) => {
			params.push(v);
			return `$${params.length}`;
		};
		let where = `author_type = 'openrouter' AND author_hash = $1`;
		if (q) {
			const qp = p(`%${q}%`);
			where += ` AND (title ILIKE ${qp} OR COALESCE(description,'') ILIKE ${qp} OR video_codec ILIKE ${qp})`;
		}
		if (cursor) {
			const cAt = p(cursor.created_at);
			const cId = p(cursor.id);
			where += ` AND (created_at < ${cAt}::timestamptz OR (created_at = ${cAt}::timestamptz AND id < ${cId}::uuid))`;
		}
		const limitP = p(limit + 1);

		const rows = (await sql.query(
			`SELECT p.*,
				(SELECT COUNT(*)::int FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_post_count,
				(SELECT MIN(g.created_at) FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_first_at,
				(SELECT MAX(g.created_at) FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_latest_at,
				(SELECT BOOL_OR(g.author_type = 'openrouter') FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_has_verified,
				(SELECT g.id FROM preset_posts g WHERE g.fingerprint = p.fingerprint ORDER BY g.created_at DESC LIMIT 1) AS group_representative_id,
				(SELECT COUNT(*)::int FROM likes l WHERE l.fingerprint = p.fingerprint) AS like_count
			FROM preset_posts p
			WHERE ${where}
			ORDER BY p.created_at DESC, p.id DESC
			LIMIT ${limitP}`,
			params
		)) as PresetPostRow[];

		const totalParams: unknown[] = [hash];
		let totalWhere = `author_type = 'openrouter' AND author_hash = $1`;
		if (q) {
			totalParams.push(`%${q}%`);
			totalWhere += ` AND (title ILIKE $2 OR COALESCE(description,'') ILIKE $2 OR video_codec ILIKE $2)`;
		}
		const totalRows = (await sql.query(`SELECT COUNT(*)::int AS c FROM preset_posts WHERE ${totalWhere}`, totalParams)) as Array<{ c: number }>;

		const now = new Date();
		const items = rows.slice(0, limit).map((r) => ({
			...publicPreset(r),
			// 262.A: 期限切れは編集・削除ボタンを出さないための判定。残り日数・期限切れ印は出さない（422.B/423.B）。
			editable: isWithinEditDeleteDeadline(r.created_at, now)
		}));
		const last = rows.length > limit ? rows[limit - 1] : null;
		return json({
			items,
			total: Number(totalRows[0]?.c ?? items.length),
			nextCursor: last
				? Buffer.from(JSON.stringify({ created_at: String(last.created_at), id: String(last.id) })).toString('base64url')
				: null
		});
	} catch (e) {
		return errorResponse(e, '自分の投稿を取得できませんでした。');
	}
};
