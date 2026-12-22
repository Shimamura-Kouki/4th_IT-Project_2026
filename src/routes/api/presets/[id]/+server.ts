import { json, type RequestHandler } from '@sveltejs/kit';
import { randomUUID } from 'node:crypto';
import { UUID_RE, errorResponse, readJsonBody, requireDb, requireSession, resolveActor } from '$lib/server/actor';
import { getSession } from '$lib/server/auth';
import { consumePostQuota, hashUserId } from '$lib/server/rateLimit';
import {
	cleanupOrphanGroupData,
	err,
	isWithinEditDeleteDeadline,
	normalizeSettings,
	normalizeTitleDescription,
	presetFingerprint,
	publicPreset,
	authorDisplayName,
	summarizeMeasured,
	type PresetPostRow
} from '$lib/server/presets';
import { ensureMigratedPost } from '$lib/server/migration';

const DETAIL_SELECT = `SELECT p.*,
	(SELECT COUNT(*)::int FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_post_count,
	(SELECT MIN(g.created_at) FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_first_at,
	(SELECT MAX(g.created_at) FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_latest_at,
	(SELECT BOOL_OR(g.author_type = 'openrouter') FROM preset_posts g WHERE g.fingerprint = p.fingerprint) AS group_has_verified,
	(SELECT g.id FROM preset_posts g WHERE g.fingerprint = p.fingerprint ORDER BY g.created_at DESC LIMIT 1) AS group_representative_id,
	(SELECT COUNT(*)::int FROM likes l WHERE l.fingerprint = p.fingerprint) AS like_count
FROM preset_posts p WHERE p.id = $1::uuid LIMIT 1`;

function requireId(id: string | undefined) {
	if (!id || !UUID_RE.test(id)) throw err('invalid_id', 'IDの形式が不正です。', 400);
	return id;
}

export const GET: RequestHandler = async ({ params, cookies, request }) => {
	try {
		const sql = await requireDb();
		const id = requireId(params.id);
		const rows = (await sql.query(DETAIL_SELECT, [id])) as PresetPostRow[];
		if (!rows.length) {
			// 238.A/239.A/560.A: 編集で消えた元のURLは最新の編集後投稿へ飛ばす。
			const redirects = (await sql.query(
				`SELECT r.new_id FROM preset_edit_redirects r
				 JOIN preset_posts p ON p.id = r.new_id
				 WHERE r.old_id = $1::uuid LIMIT 1`,
				[id]
			)) as Array<{ new_id: string }>;
			if (redirects.length) return json({ redirectTo: redirects[0].new_id });
			// 558.A/559.A: 存在しない・削除済みの詳細は404。
			throw err('not_found', 'プリセットが見つかりません。', 404);
		}
		// 74.A: 取得時の遅延移行。移行に失敗したら隔離し、通常の投稿としては返さない。
		const migrated = await ensureMigratedPost(sql, rows[0]);
		if (!migrated) throw err('quarantined', 'この投稿は旧形式から移行できなかったため隔離されています。', 404);
		const row = { ...rows[0], ...migrated };
		const session = getSession(cookies);
		const isOwn = Boolean(session && row.author_type === 'openrouter' && row.author_hash === hashUserId(session.userId));
		const actor = resolveActor(cookies, request);
		let liked = false;
		if (actor) {
			const likeRows = (await sql.query(
				'SELECT 1 AS ok FROM likes WHERE actor_type = $1 AND actor_hash = $2 AND fingerprint = $3 LIMIT 1',
				[actor.type, actor.hash, row.fingerprint]
			)) as Array<unknown>;
			liked = likeRows.length > 0;
		}
		// 171.A/173.A/388.A/723.A: 実測値は詳細だけに、グループ全投稿分を新しい投稿順で出す。
		// 777.A: 実測値の投稿者も出す。724.A: 無い場合は空（画面では何も出さない）。
		const measuredRows = (await sql.query(
			`SELECT mv.size_bytes, mv.position, p.id AS post_id, p.author_type, p.author_name, p.created_at
			 FROM preset_measured_values mv
			 JOIN preset_posts p ON p.id = mv.post_id
			 WHERE p.fingerprint = $1
			 ORDER BY p.created_at DESC, mv.position ASC`,
			[row.fingerprint]
		)) as Array<{ size_bytes: string | number; post_id: string; author_type: string; author_name: string | null; created_at: string }>;
		const measured = measuredRows.map((m) => ({
			sizeBytes: Number(m.size_bytes),
			postId: m.post_id,
			authorType: m.author_type,
			authorName: authorDisplayName(m.author_type, m.author_name),
			createdAt: m.created_at
		}));
		return json({
			post: {
				...publicPreset(row),
				measured,
				// 722.B: 合計と平均も出す。
				measuredSummary: summarizeMeasured(measured),
				isOwn,
				editable: isOwn && isWithinEditDeleteDeadline(row.created_at),
				liked
			}
		});
	} catch (e) {
		return errorResponse(e, 'プリセットを取得できませんでした。');
	}
};

/** 本人確認と期限確認を毎回サーバー側で行う（#6）。ゲスト・他人・期限切れは拒否する。 */
async function requireOwnEditablePost(sql: Awaited<ReturnType<typeof requireDb>>, cookies: Parameters<typeof requireSession>[0], id: string) {
	const { hash } = requireSession(cookies);
	const rows = (await sql.query('SELECT * FROM preset_posts WHERE id = $1::uuid LIMIT 1', [id])) as PresetPostRow[];
	if (!rows.length) throw err('not_found', 'プリセットが見つかりません。', 404);
	const row = rows[0];
	if (row.author_type !== 'openrouter' || row.author_hash !== hash) {
		throw err('forbidden', '自分の投稿だけ編集・削除できます。', 403);
	}
	if (!isWithinEditDeleteDeadline(row.created_at)) {
		throw err('edit_deadline_expired', '編集・削除できる期間（投稿日から30日後の日の終わりまで）を過ぎています。', 403);
	}
	return { row, hash };
}

/**
 * 編集: 236.B 元の投稿は消えて編集後だけ残る。65.B 編集派生は人気順カウントに含めず、
 * 派生元IDを記録する。238.A/239.A 元のURLは最新の編集後へ飛ばす。
 */
export const PUT: RequestHandler = async ({ params, cookies, request }) => {
	try {
		const sql = await requireDb();
		const id = requireId(params.id);
		const { row, hash } = await requireOwnEditablePost(sql, cookies, id);
		const body = await readJsonBody(request);
		const settings = normalizeSettings(body.settings ?? body);
		const { title, description } = normalizeTitleDescription(body, settings);
		const fingerprint = presetFingerprint(settings);

		// 419.A: 何も変えずに編集したら、変更がないと知らせて止める。
		// 890.B: タイトル・説明だけの変更は許可しない。設定変更時のみ編集できる。
		if (fingerprint === row.fingerprint) {
			if (title === row.title && (description ?? null) === (row.description ?? null)) {
				throw err('no_changes', '変更がありません。設定を変更してください。', 400);
			}
			throw err('settings_change_required', 'タイトル・説明だけの変更は保存できません。エンコード設定を変更したときだけ編集できます。', 400);
		}

		// 891.A: 編集は投稿と同じレート制限をかける（検証を通った編集だけ回数を消費する）
		await consumePostQuota(sql, `auth:${hash}`, 'openrouter');
		const newId = randomUUID();
		// 挿入・旧投稿削除・転送先更新を1文で行い、途中状態を残さない。
		const rows = (await sql.query(
			`WITH ins AS (
				INSERT INTO preset_posts (
					id, title, description, version, video_codec, audio_codec, container, bitrate_mode,
					quantizer, bitrate_kbps, audio_bitrate_kbps, width, height, framerate, settings_json,
					fingerprint, author_type, author_hash, author_name, is_edit_derived, edited_from_id, created_at
				) SELECT
					$1::uuid, $2, $3, $4::int, $5, $6, $7, $8, $9::int, $10::int, $11::int, $12::int, $13::int, $14::double precision, $15::jsonb,
					$16, 'openrouter', $17, $19, TRUE, $18::uuid, p.created_at
				FROM preset_posts p
				WHERE p.id = $18::uuid AND p.author_hash = $17
				RETURNING *
			),
			del AS (
				DELETE FROM preset_posts WHERE id = $18::uuid AND EXISTS (SELECT 1 FROM ins) RETURNING id
			),
			upd AS (
				UPDATE preset_edit_redirects SET new_id = $1::uuid, updated_at = NOW()
				WHERE new_id = $18::uuid AND EXISTS (SELECT 1 FROM ins) RETURNING old_id
			),
			redir AS (
				INSERT INTO preset_edit_redirects (old_id, new_id)
				SELECT $18::uuid, $1::uuid WHERE EXISTS (SELECT 1 FROM ins)
				ON CONFLICT (old_id) DO UPDATE SET new_id = EXCLUDED.new_id, updated_at = NOW()
				RETURNING old_id
			)
			SELECT * FROM ins`,
			[
				newId,
				title,
				description,
				settings.version,
				settings.videoCodec,
				settings.audioCodec,
				settings.container,
				settings.bitrateMode,
				settings.bitrateMode === 'quantizer' ? settings.quantizer : null,
				settings.bitrateMode === 'quantizer' ? null : settings.bitrateKbps,
				settings.audioBitrateKbps,
				settings.width,
				settings.height,
				settings.framerate,
				JSON.stringify(settings),
				fingerprint,
				hash,
				id,
				null // 906.B: 表示名は引き継がない
			]
		)) as PresetPostRow[];
		if (!rows.length) throw err('not_found', 'プリセットが見つかりません。', 404);
		// 903.A: 実測値は編集後の投稿へ引き継ぐ。
		await sql.query('UPDATE preset_measured_values SET post_id = $1::uuid WHERE post_id = $2::uuid', [newId, id]);
		await cleanupOrphanGroupData(sql);
		return json({ post: publicPreset(rows[0]), previousId: id });
	} catch (e) {
		return errorResponse(e, '編集を保存できませんでした。');
	}
};

/** 自分の投稿の削除: 85.A 物理削除、420.A 取り消せない、421.A ログは残さない。 */
export const DELETE: RequestHandler = async ({ params, cookies }) => {
	try {
		const sql = await requireDb();
		const id = requireId(params.id);
		await requireOwnEditablePost(sql, cookies, id);
		const rows = (await sql.query('DELETE FROM preset_posts WHERE id = $1::uuid RETURNING id', [id])) as Array<{ id: string }>;
		if (!rows.length) throw err('not_found', 'プリセットが見つかりません。', 404);
		// 編集転送先が消えた場合は転送も消し、元のURLは404にする（559.A）。
		await sql.query('DELETE FROM preset_edit_redirects WHERE new_id = $1::uuid OR old_id = $1::uuid', [id]);
		await cleanupOrphanGroupData(sql);
		return json({ ok: true });
	} catch (e) {
		return errorResponse(e, '削除できませんでした。');
	}
};
