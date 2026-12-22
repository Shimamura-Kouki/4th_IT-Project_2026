// 旧形式移行・隔離（#14、74.A）。
// - 取得時の遅延移行: 旧形式の投稿を取得したときにその投稿だけ移行する。バッチ一括移行はしない。
// - 移行に失敗すれば隔離する（561.A: 専用の置き場 preset_quarantine に分ける）。
// - 隔離した投稿は管理者ページで見られ（562.A）、管理者が消せる（830.A）。復旧は移行成功時のみで、手動復旧はない（902.A）。
import { CODECS, SETTINGS_VERSION, type EncodeSettings } from '$lib/settings';
import { err, normalizeSettings, presetFingerprint, type PresetPostRow } from './presets';

type Sql = { query: (q: string, params?: unknown[]) => Promise<unknown> };

const LEGACY_CODECS: Record<string, string> = {
	h264: 'avc',
	avc: 'avc',
	'h.264': 'avc',
	h265: 'hevc',
	hevc: 'hevc',
	'h.265': 'hevc',
	vp8: 'vp8',
	vp9: 'vp9',
	av1: 'av1'
};

const LEGACY_MODES: Record<string, string> = {
	qp: 'quantizer',
	quantizer: 'quantizer',
	crf: 'quantizer',
	vbr: 'variable',
	variable: 'variable',
	cbr: 'constant',
	constant: 'constant'
};

function isRecord(v: unknown): v is Record<string, unknown> {
	return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function num(v: unknown): number | undefined {
	return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** 現在形式（version 1・必須項目が揃っている）かどうか。 */
export function isCurrentSettings(raw: unknown): raw is EncodeSettings {
	if (!isRecord(raw)) return false;
	return (
		raw.version === SETTINGS_VERSION &&
		typeof raw.videoCodec === 'string' &&
		raw.videoCodec in CODECS &&
		typeof raw.container === 'string' &&
		typeof raw.audioCodec === 'string' &&
		typeof raw.bitrateMode === 'string' &&
		typeof raw.quantizer === 'number' &&
		typeof raw.bitrateKbps === 'number' &&
		typeof raw.audioBitrateKbps === 'number' &&
		(raw.width === null || typeof raw.width === 'number') &&
		(raw.height === null || typeof raw.height === 'number') &&
		(raw.framerate === null || typeof raw.framerate === 'number')
	);
}

/**
 * 旧形式の設定JSONを現在形式へ移行する。
 * - versionなしはversion 1として扱う（153.A）
 * - 未知の将来versionは移行できない（154.A）
 * - 旧項目名（codec/qp/bitrate/resolution等）は現在項目へ写す
 * 移行できない場合は code='migration_failed' の例外を投げる（呼び出し側で隔離する）。
 */
export function migrateSettingsJson(raw: unknown): { settings: EncodeSettings; migrated: boolean } {
	if (isCurrentSettings(raw)) {
		return { settings: normalizeSettings(raw), migrated: false };
	}
	if (!isRecord(raw)) {
		throw err('migration_failed', '設定JSONがオブジェクトではありません。', 422);
	}
	const version = raw.version === undefined ? 1 : Number(raw.version);
	if (!Number.isFinite(version) || version > SETTINGS_VERSION) {
		throw err('migration_failed', `未知の将来バージョン(${String(raw.version)})の設定は移行できません。`, 422);
	}
	const rawCodec = String(raw.videoCodec ?? raw.codec ?? raw.video_codec ?? '').toLowerCase();
	const videoCodec = LEGACY_CODECS[rawCodec];
	if (!videoCodec) {
		throw err('migration_failed', `移行できない映像コーデックです: ${rawCodec || '(なし)'}`, 422);
	}
	// 解像度は "1280x720" 形式の旧表記にも対応する
	let width = num(raw.width);
	let height = num(raw.height);
	if ((width === undefined || height === undefined) && typeof raw.resolution === 'string') {
		const m = raw.resolution.match(/^(\d+)\s*[x×]\s*(\d+)$/i);
		if (m) {
			width = Number(m[1]);
			height = Number(m[2]);
		}
	}
	const rawMode = String(raw.bitrateMode ?? raw.mode ?? raw.rateControl ?? '').toLowerCase();
	// 旧ビットレートは bps 表記（100000超）の場合があるため kbps へ直す
	let bitrateKbps = num(raw.bitrateKbps);
	if (bitrateKbps === undefined) {
		const legacy = num(raw.bitrate) ?? num(raw.videoBitrate);
		if (legacy !== undefined) bitrateKbps = legacy > 100_000 ? Math.round(legacy / 1000) : legacy;
	}
	let audioBitrateKbps = num(raw.audioBitrateKbps);
	if (audioBitrateKbps === undefined) {
		const legacy = num(raw.audioBitrate);
		if (legacy !== undefined) audioBitrateKbps = legacy > 10_000 ? Math.round(legacy / 1000) : legacy;
	}
	const candidate = {
		version: SETTINGS_VERSION,
		name: typeof raw.name === 'string' ? raw.name : typeof raw.title === 'string' ? raw.title : '',
		videoCodec,
		container: typeof raw.container === 'string' ? raw.container : typeof raw.format === 'string' ? raw.format : undefined,
		audioCodec: typeof raw.audioCodec === 'string' ? raw.audioCodec : typeof raw.audio === 'string' ? raw.audio : undefined,
		bitrateMode: LEGACY_MODES[rawMode] ?? (rawMode || undefined),
		quantizer: num(raw.quantizer) ?? num(raw.qp) ?? num(raw.crf),
		bitrateKbps,
		audioBitrateKbps,
		audioChannels: num(raw.audioChannels) ?? num(raw.channels) ?? null,
		width: width ?? null,
		height: height ?? null,
		framerate: num(raw.framerate) ?? num(raw.fps) ?? null
	};
	try {
		return { settings: normalizeSettings(candidate), migrated: true };
	} catch (e) {
		throw err('migration_failed', `旧形式の設定を移行できませんでした: ${(e as Error).message}`, 422);
	}
}

export interface QuarantineRow {
	id: string;
	original_id: string;
	title: string;
	reason: string;
	row_json: PresetPostRow;
	original_created_at: string | null;
	quarantined_at: string;
}

/** 移行に失敗した投稿を隔離の置き場へ移す（561.A）。元の投稿は一覧・詳細から消える。 */
export async function quarantinePost(sql: Sql, row: PresetPostRow, reason: string): Promise<void> {
	await sql.query(
		`INSERT INTO preset_quarantine (id, original_id, title, reason, row_json, original_created_at)
		 VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4::jsonb, $5::timestamptz)
		 ON CONFLICT (original_id) DO UPDATE SET reason = EXCLUDED.reason, row_json = EXCLUDED.row_json, quarantined_at = NOW()`,
		[row.id, row.title, reason, JSON.stringify(row), row.created_at ?? null]
	);
	await sql.query('DELETE FROM preset_posts WHERE id = $1::uuid', [row.id]);
	await sql.query('DELETE FROM preset_edit_redirects WHERE new_id = $1::uuid', [row.id]);
}

/**
 * 74.A: 取得時にその投稿だけ遅延移行する。
 * 現在形式ならそのまま、旧形式なら移行して保存し直し、失敗したら隔離して null を返す。
 */
export async function ensureMigratedPost(sql: Sql, row: PresetPostRow): Promise<PresetPostRow | null> {
	let result: { settings: EncodeSettings; migrated: boolean };
	try {
		result = migrateSettingsJson(row.settings_json);
	} catch (e) {
		await quarantinePost(sql, row, (e as Error).message);
		return null;
	}
	if (!result.migrated) return row;
	const s = result.settings;
	const fingerprint = presetFingerprint(s);
	const rows = (await sql.query(
		`UPDATE preset_posts SET
			version = $2, video_codec = $3, audio_codec = $4, container = $5, bitrate_mode = $6,
			quantizer = $7, bitrate_kbps = $8, audio_bitrate_kbps = $9, width = $10, height = $11,
			framerate = $12, settings_json = $13::jsonb, fingerprint = $14, updated_at = NOW()
		 WHERE id = $1::uuid RETURNING *`,
		[
			row.id,
			s.version,
			s.videoCodec,
			s.audioCodec,
			s.container,
			s.bitrateMode,
			s.bitrateMode === 'quantizer' ? s.quantizer : null,
			s.bitrateMode === 'quantizer' ? null : s.bitrateKbps,
			s.audioBitrateKbps,
			s.width,
			s.height,
			s.framerate,
			JSON.stringify(s),
			fingerprint
		]
	)) as PresetPostRow[];
	return rows[0] ?? { ...row, settings_json: s, fingerprint, version: s.version, video_codec: s.videoCodec, audio_codec: s.audioCodec, container: s.container };
}

/** 一覧の代表投稿など、idだけ分かっている場合の遅延移行。隔離されたら null。 */
export async function ensureMigratedPostById(sql: Sql, id: string): Promise<PresetPostRow | null> {
	const rows = (await sql.query('SELECT * FROM preset_posts WHERE id = $1::uuid LIMIT 1', [id])) as PresetPostRow[];
	if (!rows.length) return null;
	return ensureMigratedPost(sql, rows[0]);
}

/**
 * 902.A: 隔離した投稿の復旧は移行が成功した場合のみ（手動復旧の入口は付けない）。
 * 移行を試み、できなければ隔離のままにして理由を返す。
 */
export async function restoreQuarantinedPost(sql: Sql, quarantineId: string): Promise<PresetPostRow> {
	const rows = (await sql.query('SELECT * FROM preset_quarantine WHERE id = $1::uuid LIMIT 1', [quarantineId])) as QuarantineRow[];
	if (!rows.length) throw err('not_found', '隔離した投稿が見つかりません。', 404);
	const q = rows[0];
	const original = q.row_json;
	const { settings } = migrateSettingsJson(original.settings_json);
	const fingerprint = presetFingerprint(settings);
	const inserted = (await sql.query(
		`INSERT INTO preset_posts (
			id, title, description, version, video_codec, audio_codec, container, bitrate_mode,
			quantizer, bitrate_kbps, audio_bitrate_kbps, width, height, framerate, settings_json,
			fingerprint, author_type, author_hash, is_edit_derived, edited_from_id, created_at
		) VALUES (
			$1::uuid,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20::uuid,$21::timestamptz
		)
		ON CONFLICT (id) DO NOTHING
		RETURNING *`,
		[
			original.id,
			original.title,
			original.description ?? null,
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
			original.author_type === 'openrouter' ? 'openrouter' : 'guest',
			original.author_hash ?? null,
			Boolean(original.is_edit_derived),
			original.edited_from_id ?? null,
			original.created_at ?? new Date().toISOString()
		]
	)) as PresetPostRow[];
	if (!inserted.length) throw err('already_exists', '同じIDの投稿が既にあります。', 409);
	await sql.query('DELETE FROM preset_quarantine WHERE id = $1::uuid', [quarantineId]);
	return inserted[0];
}
