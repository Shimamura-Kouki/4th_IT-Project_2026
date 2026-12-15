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
	created_at: string;
	updated_at: string | null;
	group_first_at?: string;
	group_latest_at?: string;
	group_post_count?: number;
	group_has_verified?: boolean;
	group_representative_id?: string;
}

export const POST_TITLE_MAX = 100;
export const POST_DESCRIPTION_MAX = 200;
export const POST_JSON_MAX_BYTES = 64 * 1024;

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
	// DB未設定/簡易段階用。認証済み投稿は次段階でサーバー検証済みIDのハッシュに置き換える。
	return createHash('sha256').update(randomBytes(16)).digest('hex');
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
		fingerprint: row.fingerprint,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		group: row.group_post_count != null ? {
			postCount: Number(row.group_post_count),
			firstAt: row.group_first_at ?? row.created_at,
			latestAt: row.group_latest_at ?? row.created_at,
			hasVerified: Boolean(row.group_has_verified),
			representativeId: row.group_representative_id ?? row.id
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS preset_posts_fingerprint_created_idx ON preset_posts (fingerprint, created_at DESC);
CREATE INDEX IF NOT EXISTS preset_posts_created_idx ON preset_posts (created_at DESC);
CREATE INDEX IF NOT EXISTS preset_posts_codec_idx ON preset_posts (video_codec);
CREATE TABLE IF NOT EXISTS post_rate_limits (
  id BIGSERIAL PRIMARY KEY,
  key_hash TEXT NOT NULL,
  author_type TEXT NOT NULL CHECK (author_type IN ('guest', 'openrouter')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS post_rate_limits_key_created_idx ON post_rate_limits (key_hash, created_at DESC);
`;

/** Neon HTTP は1リクエスト1文のため、マイグレーション文を分割して順番に実行する。 */
export async function applyPresetSchema(sql: { query: (q: string) => Promise<unknown> }) {
	for (const statement of schemaSql.split(';').map((s) => s.trim()).filter(Boolean)) {
		await sql.query(statement);
	}
}
