import { json, type RequestHandler } from '@sveltejs/kit';
import { randomUUID } from 'node:crypto';
import {
	errorResponse,
	readJsonBody,
	requireActor,
	requireDb,
	resolveActor,
	resolveGroupFingerprint,
	targetFromRequest
} from '$lib/server/actor';
import { err, isFingerprint } from '$lib/server/presets';

/**
 * いいね: 575.A グループ単位、576.A 取消可、579.A ゲスト可、580 サーバーのみ保存、
 * 581.A 自分の投稿には不可、584.A 件数上限なし。人気順への反映は一覧API側（578.A）。
 */

async function likeCount(sql: Awaited<ReturnType<typeof requireDb>>, fingerprint: string) {
	const rows = (await sql.query('SELECT COUNT(*)::int AS c FROM likes WHERE fingerprint = $1', [fingerprint])) as Array<{ c: number }>;
	return Number(rows[0]?.c ?? 0);
}

export const GET: RequestHandler = async ({ url, cookies, request }) => {
	try {
		const sql = await requireDb();
		const actor = resolveActor(cookies, request);
		const fingerprint = url.searchParams.get('fingerprint');
		if (fingerprint) {
			if (!isFingerprint(fingerprint)) throw err('invalid_fingerprint', '対象プリセットの指定が不正です。', 400);
			let liked = false;
			if (actor) {
				const rows = (await sql.query(
					'SELECT 1 AS ok FROM likes WHERE actor_type = $1 AND actor_hash = $2 AND fingerprint = $3 LIMIT 1',
					[actor.type, actor.hash, fingerprint]
				)) as Array<unknown>;
				liked = rows.length > 0;
			}
			return json({ fingerprint, likeCount: await likeCount(sql, fingerprint), liked });
		}
		// 795.A: いいね済み表示のため、自分のいいね一覧（フィンガープリント）を返す。582.A 画面としての一覧は作らない。
		if (!actor) return json({ items: [] });
		const rows = (await sql.query(
			`SELECT l.fingerprint,
				(SELECT COUNT(*)::int FROM likes x WHERE x.fingerprint = l.fingerprint) AS like_count
			FROM likes l WHERE l.actor_type = $1 AND l.actor_hash = $2 ORDER BY l.created_at DESC`,
			[actor.type, actor.hash]
		)) as Array<{ fingerprint: string; like_count: number }>;
		return json({ items: rows.map((r) => ({ fingerprint: r.fingerprint, likeCount: Number(r.like_count) })) });
	} catch (e) {
		return errorResponse(e, 'いいねを取得できませんでした。');
	}
};

export const POST: RequestHandler = async ({ request, cookies }) => {
	try {
		const sql = await requireDb();
		const actor = requireActor(cookies, request);
		const body = await readJsonBody(request);
		const fingerprint = await resolveGroupFingerprint(sql, { fingerprint: body.fingerprint, postId: body.postId });

		// 581.A: 自分の投稿（グループ内に自分の投稿がある場合）にはいいねできない。
		const own = (await sql.query(
			'SELECT 1 AS ok FROM preset_posts WHERE fingerprint = $1 AND author_type = $2 AND author_hash = $3 LIMIT 1',
			[fingerprint, actor.type, actor.hash]
		)) as Array<unknown>;
		if (own.length) throw err('own_post_like_forbidden', '自分の投稿にはいいねできません。', 403);

		await sql.query(
			'INSERT INTO likes (id, actor_type, actor_hash, fingerprint) VALUES ($1::uuid, $2, $3, $4) ON CONFLICT (actor_type, actor_hash, fingerprint) DO NOTHING',
			[randomUUID(), actor.type, actor.hash, fingerprint]
		);
		return json({ ok: true, liked: true, fingerprint, likeCount: await likeCount(sql, fingerprint) }, { status: 201 });
	} catch (e) {
		return errorResponse(e, 'いいねできませんでした。');
	}
};

export const DELETE: RequestHandler = async ({ request, url, cookies }) => {
	try {
		const sql = await requireDb();
		const actor = requireActor(cookies, request);
		const target = await targetFromRequest(request, url);
		const fingerprint =
			typeof target.fingerprint === 'string' && isFingerprint(target.fingerprint)
				? target.fingerprint
				: await resolveGroupFingerprint(sql, target).catch(() => null);
		if (!fingerprint) throw err('invalid_fingerprint', '対象プリセットの指定が不正です。', 400);
		await sql.query('DELETE FROM likes WHERE actor_type = $1 AND actor_hash = $2 AND fingerprint = $3', [
			actor.type,
			actor.hash,
			fingerprint
		]);
		return json({ ok: true, liked: false, fingerprint, likeCount: await likeCount(sql, fingerprint) });
	} catch (e) {
		return errorResponse(e, 'いいねを取り消せませんでした。');
	}
};
