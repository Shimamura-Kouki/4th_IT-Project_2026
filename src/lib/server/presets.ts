import { createHash, randomBytes } from 'node:crypto';
import { CODECS, SETTINGS_VERSION, type BitrateMode, type ContainerId, type EncodeSettings, type VideoCodecId } from '$lib/settings';

export interface PresetPostRow {
	id: string;
	title: string;
	description: string | null;
	version: number;
	video_codec: string;
	audio_codec: string;
	container: string;
	bitrate_mode: string;
	quantizer: number | null;
	bitrate_kbps: number | null;
	audio_bitrate_kbps: number;
	width: number | null;
	height: number | null;
	framerate: number | null;
	settings_json: EncodeSettings;
	fingerprint: string;
	author_type: 'guest' | 'openrouter';
	author_hash: string | null;
	/** 567.A: 投稿者表示名（OpenRouter表示名）。ゲスト・旧投稿はnull。 */
	author_name?: string | null;
	created_at: string;
	updated_at: string | null;
	group_first_at?: string;
	group_latest_at?: string;
	group_post_count?: number;
	group_has_verified?: boolean;
	group_representative_id?: string;
	like_count?: number;
	is_edit_derived?: boolean;
	edited_from_id?: string | null;
}

export const POST_TITLE_MAX = 100;
export const POST_DESCRIPTION_MAX = 200;
export const POST_JSON_MAX_BYTES = 64 * 1024;
/** 184.B: お気に入りは100件まで（ブラウザ分・サーバー分それぞれ）。 */
export const FAVORITES_LIMIT = 100;
/** 233.A/261.B: 自分の投稿の編集・削除は投稿日から30日後の日の終わり（日本時間）まで。 */
export const EDIT_DELETE_DAYS = 30;
/** 98.A: 管理者削除ログは90日で消す。 */
export const DELETION_LOG_RETENTION_DAYS = 90;

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 261.B: 投稿日（日本時間）から30日後の日の終わり（日本時間23:59:59.999）をUTC時刻で返す。 */
export function editDeleteDeadline(createdAt: string | Date): Date {
	const created = createdAt instanceof Date ? createdAt : new Date(createdAt);
	// 日本時間での投稿日を求め、その30日後の終わりを期限にする。
	const jst = new Date(created.getTime() + JST_OFFSET_MS);
	const deadlineJstAsUtc = Date.UTC(
		jst.getUTCFullYear(),
		jst.getUTCMonth(),
		jst.getUTCDate() + EDIT_DELETE_DAYS,
		23, 59, 59, 999
	);
	return new Date(deadlineJstAsUtc - JST_OFFSET_MS);
}

export function isWithinEditDeleteDeadline(createdAt: string | Date, now: Date = new Date()): boolean {
	const created = createdAt instanceof Date ? createdAt : new Date(createdAt);
	if (Number.isNaN(created.getTime())) return false;
	return now.getTime() <= editDeleteDeadline(created).getTime();
}

/** グループ識別子（設定フィンガープリント）はSHA-256の16進64文字。 */
export const isFingerprint = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

/** 62.B+65.B+578.A: 人気順スコア = 編集由来を除く投稿回数 + いいね数。 */
export const popularScore = (nonEditPostCount: number, likeCount: number) =>
	Math.max(0, Number(nonEditPostCount) || 0) + Math.max(0, Number(likeCount) || 0);

const nowIso = () => new Date().toISOString();
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v);

export function normalizeSettings(input: unknown): EncodeSettings {
	if (!input || typeof input !== 'object' || Array.isArray(input)) throw err('invalid_settings', 'settingsはオブジェクトである必要があります。');
	const o = input as Record<string, unknown>;
	const version = o.version === undefined ? 1 : o.version;
	if (version !== SETTINGS_VERSION) throw err('unknown_version', `未知の設定バージョン(${String(version)})です。`);

	const videoCodec = typeof o.videoCodec === 'string' && o.videoCodec in CODECS ? (o.videoCodec as VideoCodecId) : null;
	if (!videoCodec) throw err('invalid_settings', 'videoCodec が不正です。');
	const info = CODECS[videoCodec];

	const container = typeof o.container === 'string' && (info.containers as readonly string[]).includes(o.container) ? (o.container as ContainerId) : info.defaultContainer;
	const audioCodec = o.audioCodec === 'aac' || o.audioCodec === 'opus' ? o.audioCodec : (container === 'mp4' ? 'aac' : 'opus');
	const bitrateMode: BitrateMode = o.bitrateMode === 'quantizer' || o.bitrateMode === 'variable' || o.bitrateMode === 'constant' ? o.bitrateMode : 'quantizer';
	const quantizer = isInt(o.quantizer) ? Math.min(info.qpMax, Math.max(info.qpMin, Math.round(o.quantizer / info.qpStep) * info.qpStep)) : info.qpDefault;
	const bitrateKbps = isInt(o.bitrateKbps) && o.bitrateKbps > 0 ? Math.max(10, Math.round(o.bitrateKbps)) : 5000;
	const audioBitrateKbps = isInt(o.audioBitrateKbps) && o.audioBitrateKbps > 0 ? Math.max(10, Math.round(o.audioBitrateKbps)) : 128;
	const width = o.width == null ? null : isInt(o.width) && o.width > 1 ? Math.round(o.width / 2) * 2 : null;
	const height = o.height == null ? null : isInt(o.height) && o.height > 1 ? Math.round(o.height / 2) * 2 : null;
	const framerate = o.framerate == null ? null : typeof o.framerate === 'number' && Number.isFinite(o.framerate) && o.framerate > 0 ? o.framerate : null;
	const audioChannels = isInt(o.audioChannels) && o.audioChannels >= 1 ? Math.min(8, o.audioChannels) : null;
	const name = typeof o.name === 'string' ? o.name.replace(/\s+/g, ' ').trim().slice(0, 50) : '';

	return {
		version: SETTINGS_VERSION,
		name,
		videoCodec,
		container,
		audioCodec,
		bitrateMode,
		quantizer,
		bitrateKbps,
		audioBitrateKbps,
		audioChannels,
		width,
		height,
		framerate
	};
}

export function presetFingerprint(settings: EncodeSettings): string {
	// 72.A: キー並べ替え・既定値と同じ値は除去・タイトル/説明/環境情報は対象外。ここでは共有設定のみ対象。
	const o: Record<string, unknown> = {};
	const put = (k: string, v: unknown) => {
		if (v === null || v === undefined || v === '') return;
		o[k] = v;
	};
	put('version', settings.version);
	put('videoCodec', settings.videoCodec);
	put('container', settings.container);
	put('audioCodec', settings.audioCodec);
	put('bitrateMode', settings.bitrateMode);
	if (settings.bitrateMode === 'quantizer') put('quantizer', settings.quantizer);
	if (settings.bitrateMode !== 'quantizer') put('bitrateKbps', settings.bitrateKbps);
	put('audioBitrateKbps', settings.audioBitrateKbps);
	if (settings.audioChannels) put('audioChannels', settings.audioChannels);
	if (settings.width) put('width', settings.width);
	if (settings.height) put('height', settings.height);
	if (settings.framerate) put('framerate', settings.framerate);
	const sorted = Object.keys(o).sort().reduce<Record<string, unknown>>((acc, k) => { acc[k] = o[k]; return acc; }, {});
	return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}

export function autoTitle(s: EncodeSettings): string {
	const info = CODECS[s.videoCodec];
	const res = s.width && s.height ? `${s.width}×${s.height}` : '元の解像度';
	const q = s.bitrateMode === 'quantizer' ? `QP${s.quantizer}` : `${(s.bitrateKbps / 1000).toFixed(1)}Mbps`;
	const fps = s.framerate ? `${s.framerate}fps` : '元のfps';
	return `${info.label} ${res} ${q} ${fps}`;
}

export function normalizeTitleDescription(input: unknown, settings: EncodeSettings) {
	if (!input || typeof input !== 'object' || Array.isArray(input)) throw err('invalid_body', 'JSONボディが必要です。');
	const o = input as Record<string, unknown>;
	const rawTitle = typeof o.title === 'string' ? o.title.replace(/\s+/g, ' ').trim() : '';
	const title = (rawTitle || autoTitle(settings)).slice(0, POST_TITLE_MAX);
	const rawDesc = typeof o.description === 'string' ? o.description.replace(/\s+/g, ' ').trim() : '';
	const description = rawDesc ? rawDesc.slice(0, POST_DESCRIPTION_MAX) : null;
	return { title, description };
}

export function err(code: string, message: string, status = 400) {
	return Object.assign(new Error(message), { code, status });
}

export function parsePositiveInt(v: string | null, def: number, min: number, max: number) {
	const n = v ? Number(v) : def;
	if (!Number.isFinite(n) || !Number.isInteger(n)) return def;
	return Math.min(max, Math.max(min, n));
}

export function makeGuestHash() {
	// ランダムなゲスト識別子用（通常のゲスト投稿はブラウザIDのハッシュを使う）。
	return createHash('sha256').update(randomBytes(16)).digest('hex');
}


/** 567.A: 投稿者の表示名。ゲストは「ゲスト」、認証済みで名前が無い旧投稿は「認証済みユーザー」。 */
export function authorDisplayName(authorType: string, authorName?: string | null): string {
	if (authorType !== 'openrouter') return 'ゲスト';
	const name = typeof authorName === 'string' ? authorName.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
	return name || '認証済みユーザー';
}

/** 実測値1件（248.B: 出力容量のみ。249.B: 所要時間は入れない）。バイト数で保存する（251.A）。 */
export interface MeasuredInput { sizeBytes: number }

/**
 * 投稿リクエストの実測値を検証する。件数上限なし（358.A）・大きさ上限なし（718.A）だが、
 * 0以下・非整数は受け付けない（716.A）。未指定は空。
 */
export function normalizeMeasured(input: unknown): MeasuredInput[] {
	if (input === undefined || input === null) return [];
	if (!Array.isArray(input)) throw err('invalid_measured', '実測値の形式が不正です。');
	return input.map((m) => {
		const v = m && typeof m === 'object' ? (m as Record<string, unknown>).sizeBytes : m;
		if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) {
			throw err('invalid_measured', '実測値は0より大きいバイト数で指定してください。');
		}
		return { sizeBytes: v };
	});
}

/** 722.B: 実測値の合計と平均。 */
export function summarizeMeasured(values: Array<{ sizeBytes: number }>) {
	const count = values.length;
	const totalBytes = values.reduce((a, v) => a + v.sizeBytes, 0);
	return { count, totalBytes, averageBytes: count ? Math.round(totalBytes / count) : 0 };
}

export function publicPreset(row: PresetPostRow) {
	return {
		id: row.id,
		title: row.title,
		description: row.description,
		version: row.version,
		settings: row.settings_json,
		videoCodec: row.video_codec,
		audioCodec: row.audio_codec,
		container: row.container,
		authorType: row.author_type,
		// 567.A: 表示名のみ公開し、内部識別子（author_hash）は公開しない（44.A）。
		authorName: authorDisplayName(row.author_type, row.author_name),
		fingerprint: row.fingerprint,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		// 577.A: いいね数は一覧と詳細に出す。
		likeCount: Number(row.like_count ?? 0),
		isEditDerived: Boolean(row.is_edit_derived),
		editedFromId: row.edited_from_id ?? null,
		group: row.group_post_count != null ? {
			postCount: Number(row.group_post_count),
			firstAt: row.group_first_at ?? row.created_at,
			latestAt: row.group_latest_at ?? row.created_at,
			hasVerified: Boolean(row.group_has_verified),
			representativeId: row.group_representative_id ?? row.id,
			likeCount: Number(row.like_count ?? 0)
		} : undefined
	};
}

export const schemaSql = `
CREATE TABLE IF NOT EXISTS preset_posts (
  id UUID PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  video_codec TEXT NOT NULL,
  audio_codec TEXT NOT NULL,
  container TEXT NOT NULL,
  bitrate_mode TEXT NOT NULL,
  quantizer INTEGER,
  bitrate_kbps INTEGER,
  audio_bitrate_kbps INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  framerate DOUBLE PRECISION,
  settings_json JSONB NOT NULL,
  fingerprint TEXT NOT NULL,
  author_type TEXT NOT NULL CHECK (author_type IN ('guest', 'openrouter')),
  author_hash TEXT,
  is_edit_derived BOOLEAN NOT NULL DEFAULT FALSE,
  edited_from_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ
);
ALTER TABLE preset_posts ADD COLUMN IF NOT EXISTS is_edit_derived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE preset_posts ADD COLUMN IF NOT EXISTS edited_from_id UUID;
ALTER TABLE preset_posts ADD COLUMN IF NOT EXISTS author_name TEXT;
CREATE TABLE IF NOT EXISTS preset_measured_values (
  id UUID PRIMARY KEY,
  post_id UUID NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS preset_measured_values_post_idx ON preset_measured_values (post_id, position);
CREATE TABLE IF NOT EXISTS capacity_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  guest_stopped BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS preset_posts_fingerprint_created_idx ON preset_posts (fingerprint, created_at DESC);
CREATE INDEX IF NOT EXISTS preset_posts_created_idx ON preset_posts (created_at DESC);
CREATE INDEX IF NOT EXISTS preset_posts_codec_idx ON preset_posts (video_codec);
CREATE INDEX IF NOT EXISTS preset_posts_author_created_idx ON preset_posts (author_hash, created_at DESC);
CREATE TABLE IF NOT EXISTS favorites (
  id UUID PRIMARY KEY,
  user_hash TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_hash, fingerprint)
);
CREATE INDEX IF NOT EXISTS favorites_user_created_idx ON favorites (user_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS favorites_fingerprint_idx ON favorites (fingerprint);
CREATE TABLE IF NOT EXISTS likes (
  id UUID PRIMARY KEY,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('guest', 'openrouter')),
  actor_hash TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (actor_type, actor_hash, fingerprint)
);
CREATE INDEX IF NOT EXISTS likes_fingerprint_idx ON likes (fingerprint);
CREATE INDEX IF NOT EXISTS likes_actor_idx ON likes (actor_type, actor_hash);
CREATE TABLE IF NOT EXISTS preset_edit_redirects (
  old_id UUID PRIMARY KEY,
  new_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS preset_edit_redirects_new_idx ON preset_edit_redirects (new_id);
CREATE TABLE IF NOT EXISTS admin_deletion_logs (
  id UUID PRIMARY KEY,
  post_id UUID NOT NULL,
  post_title TEXT NOT NULL,
  admin_hash TEXT NOT NULL,
  admin_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS admin_deletion_logs_created_idx ON admin_deletion_logs (created_at DESC);
CREATE TABLE IF NOT EXISTS post_rate_limits (
  id BIGSERIAL PRIMARY KEY,
  key_hash TEXT NOT NULL,
  author_type TEXT NOT NULL CHECK (author_type IN ('guest', 'openrouter')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS post_rate_limits_key_created_idx ON post_rate_limits (key_hash, created_at DESC);
CREATE TABLE IF NOT EXISTS preset_quarantine (
  id UUID PRIMARY KEY,
  original_id UUID NOT NULL UNIQUE,
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  row_json JSONB NOT NULL,
  original_created_at TIMESTAMPTZ,
  quarantined_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS preset_quarantine_quarantined_idx ON preset_quarantine (quarantined_at DESC);
`;

/** Neon HTTP は1リクエスト1文のため、マイグレーション文を分割して順番に実行する。 */
export async function applyPresetSchema(sql: { query: (q: string) => Promise<unknown> }) {
	for (const statement of schemaSql.split(';').map((s) => s.trim()).filter(Boolean)) {
		await sql.query(statement);
	}
}

let schemaReady: Promise<void> | null = null;
/** プロセス内で一度だけマイグレーションを実行する（877.A〜886.A: テーブルはマイグレーションで自動作成）。 */
export function ensurePresetSchema(sql: { query: (q: string, params?: unknown[]) => Promise<unknown> }) {
	if (!schemaReady) {
		schemaReady = applyPresetSchema(sql).catch((e) => {
			schemaReady = null;
			throw e;
		});
	}
	return schemaReady;
}

type Sql = { query: (q: string, params?: unknown[]) => Promise<unknown> };

/**
 * 181.A/187.A: グループ（同一設定の投稿）が消えたらサーバー分のお気に入りは消える。
 * いいねも対象グループが無ければ残さない。ブラウザ分のお気に入りは対象外（残る）。
 */
export async function cleanupOrphanGroupData(sql: Sql) {
	await sql.query(
		`DELETE FROM favorites WHERE fingerprint NOT IN (SELECT fingerprint FROM preset_posts)`
	);
	await sql.query(
		`DELETE FROM likes WHERE fingerprint NOT IN (SELECT fingerprint FROM preset_posts)`
	);
	// 実測値も投稿が消えたら残さない（物理削除に追随）。
	await sql.query(
		`DELETE FROM preset_measured_values WHERE post_id NOT IN (SELECT id FROM preset_posts)`
	);
}

/** 98.A: 削除ログは90日で消す。 */
export async function cleanupOldDeletionLogs(sql: Sql) {
	await sql.query(
		`DELETE FROM admin_deletion_logs WHERE created_at < NOW() - INTERVAL '${DELETION_LOG_RETENTION_DAYS} days'`
	);
}
