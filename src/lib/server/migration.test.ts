import { describe, expect, it } from 'vitest';
import { makeDefaultSettings } from '$lib/settings';
import { ensureMigratedPost, isCurrentSettings, migrateSettingsJson, restoreQuarantinedPost } from './migration';
import type { PresetPostRow } from './presets';

function row(settingsJson: unknown): PresetPostRow {
	return {
		id: '00000000-0000-4000-8000-000000000001',
		title: '旧投稿',
		description: null,
		version: 1,
		video_codec: 'avc',
		audio_codec: 'aac',
		container: 'mp4',
		bitrate_mode: 'quantizer',
		quantizer: 28,
		bitrate_kbps: null,
		audio_bitrate_kbps: 128,
		width: null,
		height: null,
		framerate: null,
		settings_json: settingsJson as PresetPostRow['settings_json'],
		fingerprint: 'a'.repeat(64),
		author_type: 'guest',
		author_hash: null,
		created_at: '2026-01-01T00:00:00.000Z',
		updated_at: null
	};
}

describe('migrateSettingsJson（74.A/153.A/154.A）', () => {
	it('現在形式は移行なしでそのまま返す', () => {
		const s = makeDefaultSettings();
		expect(isCurrentSettings(s)).toBe(true);
		const r = migrateSettingsJson(s);
		expect(r.migrated).toBe(false);
		expect(r.settings).toEqual(s);
	});
	it('versionなし・旧項目名を現在形式へ移行する', () => {
		const r = migrateSettingsJson({
			codec: 'h264',
			format: 'mp4',
			audio: 'aac',
			mode: 'qp',
			qp: 30,
			bitrate: 5_000_000,
			audioBitrate: 128_000,
			resolution: '1280x720',
			fps: 30
		});
		expect(r.migrated).toBe(true);
		expect(r.settings.videoCodec).toBe('avc');
		expect(r.settings.quantizer).toBe(30);
		expect(r.settings.bitrateKbps).toBe(5000);
		expect(r.settings.audioBitrateKbps).toBe(128);
		expect(r.settings.width).toBe(1280);
		expect(r.settings.height).toBe(720);
		expect(r.settings.framerate).toBe(30);
	});
	it('未知コーデック・将来versionは移行失敗になる', () => {
		expect(() => migrateSettingsJson({ codec: 'unknown-codec' })).toThrowError(/移行できない/);
		expect(() => migrateSettingsJson({ version: 99, videoCodec: 'avc' })).toThrowError(/将来バージョン/);
		expect(() => migrateSettingsJson('文字列')).toThrowError(/オブジェクト/);
	});
});

describe('ensureMigratedPost / restoreQuarantinedPost（561.A/830.A/831.A）', () => {
	it('移行に失敗したら隔離へ移してnullを返す', async () => {
		const queries: string[] = [];
		const sql = {
			query: async (q: string) => {
				queries.push(q);
				return [];
			}
		};
		const result = await ensureMigratedPost(sql, row({ codec: 'unknown-codec' }));
		expect(result).toBeNull();
		expect(queries[0]).toContain('INSERT INTO preset_quarantine');
		expect(queries[1]).toContain('DELETE FROM preset_posts');
	});
	it('旧形式は移行して保存し直す', async () => {
		const queries: string[] = [];
		const migratedRow = row(makeDefaultSettings());
		const sql = {
			query: async (q: string) => {
				queries.push(q);
				return [migratedRow];
			}
		};
		const result = await ensureMigratedPost(sql, row({ codec: 'h265', qp: 32 }));
		expect(result).not.toBeNull();
		expect(queries[0]).toContain('UPDATE preset_posts');
	});
	it('隔離から戻すときは移行して通常投稿へ入れ、隔離を消す', async () => {
		const queries: string[] = [];
		const original = row({ codec: 'h264', qp: 28 });
		const sql = {
			query: async (q: string) => {
				queries.push(q);
				if (q.includes('FROM preset_quarantine')) {
					return [{ id: '00000000-0000-4000-8000-000000000002', original_id: original.id, title: original.title, reason: 'x', row_json: original, original_created_at: original.created_at, quarantined_at: original.created_at }];
				}
				if (q.includes('INSERT INTO preset_posts')) return [row(makeDefaultSettings())];
				return [];
			}
		};
		const restored = await restoreQuarantinedPost(sql, '00000000-0000-4000-8000-000000000002');
		expect(restored.settings_json.videoCodec).toBe('avc');
		expect(queries.some((q) => q.includes('DELETE FROM preset_quarantine'))).toBe(true);
	});
	it('移行できない隔離投稿は戻せず理由を返す', async () => {
		const original = row({ codec: 'unknown-codec' });
		const sql = {
			query: async (q: string) => {
				if (q.includes('FROM preset_quarantine')) {
					return [{ id: '00000000-0000-4000-8000-000000000002', original_id: original.id, title: original.title, reason: 'x', row_json: original, original_created_at: null, quarantined_at: original.created_at }];
				}
				return [];
			}
		};
		await expect(restoreQuarantinedPost(sql, '00000000-0000-4000-8000-000000000002')).rejects.toThrowError(/移行できない/);
	});
});
