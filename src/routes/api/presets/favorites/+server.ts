import { json, type RequestHandler } from '@sveltejs/kit';
import { randomUUID } from 'node:crypto';
import { errorResponse, readJsonBody, requireDb, requireSession, resolveGroupFingerprint, targetFromRequest } from '$lib/server/actor';
import { FAVORITES_LIMIT, cleanupOrphanGroupData, err, parsePositiveInt } from '$lib/server/presets';

/**
 * お気に入り（サーバー分）: 180/186.A グループ単位、ログイン時のみサーバーにも保存する。
 * ゲストはブラウザのみのため、このAPIはログイン必須。191.B ブラウザ分とは合わせない。
 */

function encodeCursor(row: { created_at: string; id: string }) {
	return Buffer.from(JSON.stringify(row)).toString('base64url');
}
function decodeCursor(v: string | null) {
	if (!v) return null;
	try {
		const o = JSON.parse(Buffer.from(v, 'base64url').toString('utf8'));
		if (o && typeof o.created_at === 'string' && typeof o.id === 'string') return o as { created_at: string; id: string };
		return null;
	} catch {
		return null;
	}
}

export const GET: RequestHandler = async ({ url, cookies }) => {
	try {
		const sql = await requireDb();
		const { hash } = requireSession(cookies);
		// 181.A/187.A: グループが消えたサーバー分お気に入りは消える。
		await cleanupOrphanGroupData(sql);

		const limit = parsePositiveInt(url.searchParams.get('limit'), 20, 1, 100);
		const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
		const cursor = decodeCursor(url.searchParams.get('cursor'));

		const params: unknown[] = [hash];
		const p = (v: unknown) => {
			params.push(v);
			return `$${params.length}`;
		};
		let searchSql = '';
		if (q) {
			const qp = p(`%${q}%`);
			searchSql = `AND EXISTS (SELECT 1 FROM preset_posts s WHERE s.fingerprint = f.fingerprint
				AND (s.title ILIKE ${qp} OR COALESCE(s.description,'') ILIKE ${qp} OR s.video_codec ILIKE ${qp}))`;
		}
		let cursorSql = '';
		if (cursor) {
			const cAt = p(cursor.created_at);
			const cId = p(cursor.id);
			cursorSql = `AND (f.created_at < ${cAt}::timestamptz OR (f.created_at = ${cAt}::timestamptz AND f.id < ${cId}::uuid))`;
		}
		const limitP = p(limit + 1);

		// 188.A/406.A: 付けたのが新しい順だけ。代表はグループ内最新投稿（64.A）。
		const rows = (await sql.query(
			`SELECT f.id AS favorite_id, f.fingerprint, f.created_at AS favorited_at,
				rep.id AS representative_id, rep.title, rep.description, rep.video_codec, rep.audio_codec,
				rep.container, rep.settings_json, rep.author_type, rep.created_at,
				(SELECT COUNT(*)::int FROM preset_posts g WHERE g.fingerprint = f.fingerprint) AS post_count,
				(SELECT COUNT(*)::int FROM likes l WHERE l.fingerprint = f.fingerprint) AS like_count,
				(SELECT BOOL_OR(g.author_type = 'openrouter') FROM preset_posts g WHERE g.fingerprint = f.fingerprint) AS has_verified
			FROM favorites f
			JOIN preset_posts rep ON rep.id = (
				SELECT g.id FROM preset_posts g WHERE g.fingerprint = f.fingerprint ORDER BY g.created_at DESC LIMIT 1
			)
			WHERE f.user_hash = $1 ${searchSql} ${cursorSql}
			ORDER BY f.created_at DESC, f.id DESC
			LIMIT ${limitP}`,
			params
		)) as Array<any>;

		const totalRows = (await sql.query(
			`SELECT COUNT(*)::int AS c FROM favorites f WHERE f.user_hash = $1 ${q ? searchSql : ''}`,
			q ? [hash, `%${q}%`] : [hash]
		)) as Array<{ c: number }>;

		const items = rows.slice(0, limit).map((r) => ({
			id: r.representative_id,
			representativeId: r.representative_id,
			title: r.title,
			description: r.description,
			fingerprint: r.fingerprint,
			postCount: Number(r.post_count),
			likeCount: Number(r.like_count),
			hasVerified: Boolean(r.has_verified),
			videoCodec: r.video_codec,
			audioCodec: r.audio_codec,
			container: r.container,
			settings: r.settings_json,
			authorType: r.author_type,
			favoritedAt: r.favorited_at
		}));
		const last = rows.length > limit ? rows[limit - 1] : null;
		return json({
			items,
			total: Number(totalRows[0]?.c ?? items.length),
			limit: FAVORITES_LIMIT,
			nextCursor: last ? encodeCursor({ created_at: String(last.favorited_at), id: String(last.favorite_id) }) : null
		});
	} catch (e) {
		return errorResponse(e, 'お気に入りを取得できませんでした。');
	}
};

export const POST: RequestHandler = async ({ request, cookies }) => {
	try {
		const sql = await requireDb();
		const { hash } = requireSession(cookies);
		const body = await readJsonBody(request);
		const fingerprint = await resolveGroupFingerprint(sql, { fingerprint: body.fingerprint, postId: body.postId });

		const existing = (await sql.query('SELECT id FROM favorites WHERE user_hash = $1 AND fingerprint = $2 LIMIT 1', [
			hash,
			fingerprint
		])) as Array<unknown>;
		if (existing.length) return json({ ok: true, favorited: true, fingerprint, already: true });

		// 184.B/185.A: 100件を超えるときは追加できないと知らせる。
		const countRows = (await sql.query('SELECT COUNT(*)::int AS c FROM favorites WHERE user_hash = $1', [hash])) as Array<{ c: number }>;
		if (Number(countRows[0]?.c ?? 0) >= FAVORITES_LIMIT) {
			throw err('favorites_limit', `お気に入りは${FAVORITES_LIMIT}件までです。これ以上追加できません。`, 409);
		}
		await sql.query(
			'INSERT INTO favorites (id, user_hash, fingerprint) VALUES ($1::uuid, $2, $3) ON CONFLICT (user_hash, fingerprint) DO NOTHING',
			[randomUUID(), hash, fingerprint]
		);
		return json({ ok: true, favorited: true, fingerprint }, { status: 201 });
	} catch (e) {
		return errorResponse(e, 'お気に入りに追加できませんでした。');
	}
};

export const DELETE: RequestHandler = async ({ request, url, cookies }) => {
	try {
		const sql = await requireDb();
		const { hash } = requireSession(cookies);
		const target = await targetFromRequest(request, url);
		// 取り消しはグループが消えていても通すため、存在確認はしない（405.A 確認なしで取り消せる）。
		const fingerprint = typeof target.fingerprint === 'string' ? target.fingerprint : null;
		if (fingerprint) {
			await sql.query('DELETE FROM favorites WHERE user_hash = $1 AND fingerprint = $2', [hash, fingerprint]);
			return json({ ok: true, favorited: false, fingerprint });
		}
		const resolved = await resolveGroupFingerprint(sql, target).catch(() => null);
		if (resolved) await sql.query('DELETE FROM favorites WHERE user_hash = $1 AND fingerprint = $2', [hash, resolved]);
		return json({ ok: true, favorited: false, fingerprint: resolved });
	} catch (e) {
		return errorResponse(e, 'お気に入りを取り消せませんでした。');
	}
};
