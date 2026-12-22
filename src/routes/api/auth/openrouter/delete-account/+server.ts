import { json, type RequestHandler } from '@sveltejs/kit';
import { errorResponse, readJsonBody, requireDb, requireSession } from '$lib/server/actor';
import { PKCE_COOKIE, SESSION_COOKIE } from '$lib/server/auth';
import { cleanupOrphanGroupData, err } from '$lib/server/presets';

/**
 * アカウント削除（587.B/605〜614.A）。
 * - 自分の投稿・サーバー分のお気に入り・いいねを全部物理削除する（605.A/607.A）。ブラウザ分は消さない。
 * - ゲストは対象外（608.A: ログイン必須）。取り消せない（609.A）ため確認済みフラグを必須にする（606.A）。
 * - 完了したらログアウトする（612.A）。同じOpenRouterアカウントで再び使える（613.A: 記録を残して塞がない）。
 * - 入口は設定ページ（614.A）。書き出しの案内も設定ページ側で出す（611.A）。
 */
export const POST: RequestHandler = async ({ cookies, request }) => {
	try {
		// 608.A: ゲストは対象外。未ログインは401。
		const { hash } = requireSession(cookies);
		const body = await readJsonBody(request).catch(() => ({}) as Record<string, unknown>);
		if (body.confirm !== true) {
			throw err('confirmation_required', 'アカウント削除の確認が必要です。削除は取り消せません。', 400);
		}
		const sql = await requireDb();

		// 件数を先に数えて完了表示に使う（610.A）。
		const counts = (await sql.query(
			`SELECT
				(SELECT COUNT(*)::int FROM preset_posts WHERE author_type = 'openrouter' AND author_hash = $1) AS posts,
				(SELECT COUNT(*)::int FROM favorites WHERE user_hash = $1) AS favorites,
				(SELECT COUNT(*)::int FROM likes WHERE actor_type = 'openrouter' AND actor_hash = $1) AS likes`,
			[hash]
		)) as Array<{ posts: number; favorites: number; likes: number }>;

		// 投稿・実測値・編集転送・お気に入り・いいねを1文で物理削除する（605.A/607.A）。
		await sql.query(
			`WITH my_posts AS (
				SELECT id FROM preset_posts WHERE author_type = 'openrouter' AND author_hash = $1
			),
			del_measured AS (
				DELETE FROM preset_measured_values WHERE post_id IN (SELECT id FROM my_posts) RETURNING 1
			),
			del_redirects AS (
				DELETE FROM preset_edit_redirects
				WHERE new_id IN (SELECT id FROM my_posts) OR old_id IN (SELECT id FROM my_posts)
				RETURNING 1
			),
			del_posts AS (
				DELETE FROM preset_posts WHERE id IN (SELECT id FROM my_posts) RETURNING 1
			),
			del_favorites AS (
				DELETE FROM favorites WHERE user_hash = $1 RETURNING 1
			),
			del_likes AS (
				DELETE FROM likes WHERE actor_type = 'openrouter' AND actor_hash = $1 RETURNING 1
			)
			SELECT
				(SELECT COUNT(*)::int FROM del_posts) AS posts,
				(SELECT COUNT(*)::int FROM del_favorites) AS favorites,
				(SELECT COUNT(*)::int FROM del_likes) AS likes`,
			[hash]
		);
		// グループが消えた他者のサーバー分お気に入り・いいねも追随して消す（181.A/187.A）。
		await cleanupOrphanGroupData(sql);

		// 612.A: 削除したらログアウトもする。
		cookies.delete(SESSION_COOKIE, { path: '/' });
		cookies.delete(PKCE_COOKIE, { path: '/' });

		return json({
			ok: true,
			deleted: {
				posts: Number(counts[0]?.posts ?? 0),
				favorites: Number(counts[0]?.favorites ?? 0),
				likes: Number(counts[0]?.likes ?? 0)
			}
		});
	} catch (e) {
		return errorResponse(e, 'アカウントを削除できませんでした。');
	}
};
