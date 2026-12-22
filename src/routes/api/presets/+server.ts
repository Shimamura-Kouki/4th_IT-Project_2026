import { json, type RequestHandler } from '@sveltejs/kit';
import { dbUnavailable, getSql, hasDatabase } from '$lib/server/db';
import {
	POST_JSON_MAX_BYTES,
	err,
	normalizeMeasured,
	normalizeSettings,
	normalizeTitleDescription,
	parsePositiveInt,
	presetFingerprint,
	publicPreset,
	applyPresetSchema,
	type PresetPostRow
} from '$lib/server/presets';
import { randomUUID } from 'node:crypto';
import { getSession, verifyKey } from '$lib/server/auth';
import { verifyTurnstile } from '$lib/server/turnstile';
import { consumePostQuota, hashGuestToken, hashUserId } from '$lib/server/rateLimit';
import { ensureMigratedPostById } from '$lib/server/migration';
import { assertCapacityForPost } from '$lib/server/capacity';
import { authorDisplayName } from '$lib/server/presets';

let schemaReady: Promise<void> | null = null;
async function ensureSchema(sql: NonNullable<ReturnType<typeof getSql>>) {
	if (!schemaReady) schemaReady = applyPresetSchema(sql);
	return schemaReady;
}

function encodeCursor(row: { sortValue: string | number; created_at: string; id: string }) {
	return Buffer.from(JSON.stringify(row)).toString('base64url');
}
function decodeCursor(v: string | null) {
	if (!v) return null;
	try {
		const o = JSON.parse(Buffer.from(v, 'base64url').toString('utf8'));
		if (!o || typeof o !== 'object') return null;
		return o as { sortValue: string | number; created_at: string; id: string };
	} catch {
		return null;
	}
}

export const GET: RequestHandler = async ({ url }) => {
	if (!hasDatabase()) return json(dbUnavailable().body, { status: dbUnavailable().status });
	const sql = getSql();
	if (!sql) return json(dbUnavailable().body, { status: dbUnavailable().status });
	await ensureSchema(sql);

	const sort = url.searchParams.get('sort') === 'new' ? 'new' : 'popular'; // 87.A 既定は人気順
	const limit = parsePositiveInt(url.searchParams.get('limit'), 20, 1, 100);
	const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
	const codecs = (url.searchParams.get('codec') ?? '')
		.split(',')
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);
	const cursor = decodeCursor(url.searchParams.get('cursor'));
	// 709.A: 実測値の有無で絞り込める。
	const measuredFilter = url.searchParams.get('measured');

	const where: string[] = [];
	const params: unknown[] = [];
	const p = (v: unknown) => {
		params.push(v);
		return `$${params.length}`;
	};
	if (q) {
		// 711.A: 検索はグループ単位。グループ内のいずれかの投稿が当たればグループを出す。
		const qp = p(`%${q}%`);
		where.push(`EXISTS (SELECT 1 FROM preset_posts s WHERE s.fingerprint = rows.fingerprint
			AND (s.title ILIKE ${qp} OR COALESCE(s.description,'') ILIKE ${qp} OR s.video_codec ILIKE ${qp}))`);
	}
	if (measuredFilter === 'with' || measuredFilter === 'without') {
		const exists = `EXISTS (SELECT 1 FROM preset_posts mp JOIN preset_measured_values mv ON mv.post_id = mp.id WHERE mp.fingerprint = rows.fingerprint)`;
		where.push(measuredFilter === 'with' ? exists : `NOT ${exists}`);
	}
	if (codecs.length) {
		where.push(`rows.video_codec = ANY(${p(codecs)}::text[])`);
	}
	const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

	// 63.A: 一覧は同一設定グループ単位。64.A: 代表はグループ内最新投稿。
	// 62.B+65.B+578.A: 人気順スコア = 編集由来を除く生の投稿回数 + いいね数。投稿件数は編集由来も数える。
	// 87.A/88.A: 既定は人気順、同数は最新投稿が新しい順。176.A: 新着順はグループの最新投稿が新しい順。
	const grouped = `
		WITH like_counts AS (
			SELECT fingerprint, COUNT(*)::int AS like_count FROM likes GROUP BY fingerprint
		), grouped AS (
			SELECT
				p.fingerprint,
				COUNT(*)::int AS post_count,
				SUM(CASE WHEN p.is_edit_derived THEN 0 ELSE 1 END)::int AS popular_post_count,
				COALESCE(MAX(lc.like_count), 0)::int AS like_count,
				MIN(p.created_at) AS first_at,
				MAX(p.created_at) AS latest_at,
				BOOL_OR(p.author_type = 'openrouter') AS has_verified,
				(ARRAY_AGG(p.id ORDER BY p.created_at DESC))[1] AS representative_id
			FROM preset_posts p
			LEFT JOIN like_counts lc ON lc.fingerprint = p.fingerprint
			GROUP BY p.fingerprint
		), rows AS (
			SELECT
				g.fingerprint,
				g.post_count,
				g.popular_post_count,
				g.like_count,
				(g.popular_post_count + g.like_count) AS popular_score,
				g.first_at,
				g.latest_at,
				g.has_verified,
				g.representative_id,
				rep.title,
				rep.description,
				rep.video_codec,
				rep.audio_codec,
				rep.container,
				rep.bitrate_mode,
				rep.quantizer,
				rep.bitrate_kbps,
				rep.audio_bitrate_kbps,
				rep.width,
				rep.height,
				rep.framerate,
				rep.settings_json,
				rep.version,
				rep.author_type,
				rep.author_name,
				rep.created_at,
				rep.updated_at
			FROM grouped g
			JOIN preset_posts rep ON rep.id = g.representative_id
		)
		SELECT * FROM rows
	`;

	let cursorSql = '';
	if (cursor && typeof cursor.created_at === 'string' && typeof cursor.id === 'string') {
		if (sort === 'popular' && typeof cursor.sortValue === 'number') {
			const cCount = p(cursor.sortValue);
			const cAt = p(cursor.created_at);
			const cId = p(cursor.id);
			cursorSql = `(popular_score < ${cCount} OR (popular_score = ${cCount} AND (latest_at < ${cAt}::timestamptz OR (latest_at = ${cAt}::timestamptz AND representative_id < ${cId}::uuid))))`;
		} else {
			const cAt = p(cursor.created_at);
			const cId = p(cursor.id);
			cursorSql = `(latest_at < ${cAt}::timestamptz OR (latest_at = ${cAt}::timestamptz AND representative_id < ${cId}::uuid))`;
		}
	}
	const filterSql = [whereSql.replace(/^WHERE /, ''), cursorSql].filter(Boolean).join(' AND ');
	const finalWhereSql = filterSql ? `WHERE ${filterSql}` : '';

	const orderSql = sort === 'popular' ? 'ORDER BY popular_score DESC, latest_at DESC, representative_id DESC' : 'ORDER BY latest_at DESC, representative_id DESC';
	const limitP = p(limit + 1);
	const rows = (await sql.query(`${grouped} ${finalWhereSql} ${orderSql} LIMIT ${limitP}`, params)) as Array<any>;

	// 74.A: 取得時の遅延移行。代表投稿が旧形式なら移行し、失敗したら隔離して一覧から外す。
	const migratedRows: Array<any> = [];
	for (const r of rows.slice(0, limit)) {
		const migrated = await ensureMigratedPostById(sql, String(r.representative_id));
		if (!migrated) continue;
		migratedRows.push({
			...r,
			title: migrated.title,
			description: migrated.description,
			video_codec: migrated.video_codec,
			audio_codec: migrated.audio_codec,
			container: migrated.container,
			settings_json: migrated.settings_json,
			fingerprint: migrated.fingerprint,
			version: migrated.version,
			author_type: migrated.author_type
		});
	}
	const items = migratedRows.map((r) => ({
		id: r.representative_id,
		title: r.title,
		fingerprint: r.fingerprint,
		postCount: Number(r.post_count),
		likeCount: Number(r.like_count),
		popularScore: Number(r.popular_score),
		firstAt: r.first_at,
		latestAt: r.latest_at,
		hasVerified: Boolean(r.has_verified),
		representativeId: r.representative_id,
		videoCodec: r.video_codec,
		audioCodec: r.audio_codec,
		container: r.container,
		settings: r.settings_json,
		authorType: r.author_type,
		// 567.A: 投稿者表示名（ゲストは「ゲスト」）。
		authorName: authorDisplayName(r.author_type, r.author_name)
	}));

	const last = rows.length > limit ? rows[limit - 1] : null;
	const nextCursor = last
		? encodeCursor({ sortValue: sort === 'popular' ? Number(last.popular_score) : String(last.latest_at), created_at: String(last.latest_at), id: String(last.representative_id) })
		: null;

	return json({ items, nextCursor, sort, limit });
};

export const POST: RequestHandler = async ({ request, cookies }) => {
	if (!hasDatabase()) return json(dbUnavailable().body, { status: dbUnavailable().status });
	const sql = getSql();
	if (!sql) return json(dbUnavailable().body, { status: dbUnavailable().status });
	await ensureSchema(sql);

	const text = await request.text();
	if (new TextEncoder().encode(text).length > POST_JSON_MAX_BYTES) {
		return json({ error: { code: 'payload_too_large', message: '投稿JSONは64KBまでです。' } }, { status: 413 });
	}
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return json({ error: { code: 'invalid_json', message: 'JSONの形式が不正です。' } }, { status: 400 });
	}
	try {
		if (!body || typeof body !== 'object' || Array.isArray(body)) throw err('invalid_body', 'JSONボディが必要です。');
		const o = body as Record<string, unknown>;
		const settings = normalizeSettings(o.settings ?? o);
		const { title, description } = normalizeTitleDescription(o, settings);
		const fingerprint = presetFingerprint(settings);
		// 170.B/248.B/251.A: 実測値は出力容量のみをバイト数で受け取る。
		const measured = normalizeMeasured(o.measured);
		const id = randomUUID();

		// 13.A: クライアント申告の author_type / provider_user_id は無視し、サーバー側でだけ区分を決める。
		const wantsOpenRouter = o.intent === 'openrouter';
		const session = getSession(cookies);
		let authorType: 'guest' | 'openrouter' = 'guest';
		let authorHash: string;
		let authorName: string | null = null;
		let quota;
		if (wantsOpenRouter) {
			// 53.A: 失効時はゲストへ自動降格せず、再認証を要求する。
			if (!session) throw err('reauth_required', 'OpenRouter認証を確認できません。再認証してください。ゲスト投稿へ自動切替はしません。', 401);
			const verified = await verifyKey(session.key);
			if (!verified || verified.userId !== session.userId) {
				throw err('reauth_required', 'OpenRouter接続が失効しました。再認証してください。', 401);
			}
			authorType = 'openrouter';
			authorHash = hashUserId(session.userId);
			authorName = null; // 906.B: 表示名は保存・表示しない
			// 281.A: 容量は投稿のたびに確認する（確認不能時は全員停止 283.B）。
			await assertCapacityForPost(sql, 'openrouter');
			quota = await consumePostQuota(sql, `auth:${authorHash}`, 'openrouter');
		} else {
			// 32.A/101.B/102.A: ブラウザIDはハッシュ化してDBに置き、IPは使わない。
			const guestToken = request.headers.get('x-guest-id') ?? '';
			if (!/^[A-Za-z0-9_-]{8,128}$/.test(guestToken)) {
				throw err('invalid_guest_id', 'ゲスト識別子を確認できません。ページを再読み込みしてください。', 400);
			}
			// 69.A: Turnstile はゲスト投稿時のみ。未設定/障害時は投稿を一時停止する。
			await verifyTurnstile(o.turnstileToken);
			authorHash = hashGuestToken(guestToken);
			// 71.A/279.A/280.A: 残量不足でゲスト停止中なら止めてログインを案内する。
			await assertCapacityForPost(sql, 'guest');
			quota = await consumePostQuota(sql, `guest:${authorHash}`, 'guest');
		}

		const rows = (await sql.query(
			`INSERT INTO preset_posts (
				id, title, description, version, video_codec, audio_codec, container, bitrate_mode,
				quantizer, bitrate_kbps, audio_bitrate_kbps, width, height, framerate, settings_json, fingerprint, author_type, author_hash, author_name
			) VALUES (
				$1::uuid,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19
			) RETURNING *`,
			[
				id,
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
				authorType,
				authorHash,
				authorName
			]
		)) as PresetPostRow[];
		// 実測値を投稿に紐付けて保存する（173.A: 詳細で全投稿分を出す）。
		for (const [i, m] of measured.entries()) {
			await sql.query(
				'INSERT INTO preset_measured_values (id, post_id, size_bytes, position) VALUES ($1::uuid, $2::uuid, $3::bigint, $4::int)',
				[randomUUID(), id, m.sizeBytes, i]
			);
		}
		return json(
			{ post: { ...publicPreset(rows[0]), measured }, authorType, limit: quota.limit, remaining: quota.remaining },
			{ status: 201 }
		);
	} catch (e) {
		const code = (e as { code?: string }).code ?? 'invalid_request';
		const status = (e as { status?: number }).status ?? 400;
		const message = e instanceof Error ? e.message : '投稿を受け付けられませんでした。';
		const details = (e as { details?: unknown }).details;
		return json({ error: { code, message, ...(details ? { details } : {}) } }, { status });
	}
};
