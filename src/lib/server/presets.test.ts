import { describe, expect, it } from 'vitest';
import { makeDefaultSettings } from '$lib/settings';
import {
	editDeleteDeadline,
	isFingerprint,
	isWithinEditDeleteDeadline,
	normalizeSettings,
	popularScore,
	presetFingerprint,
	publicPreset,
	schemaSql,
	type PresetPostRow
} from './presets';

describe('preset helpers', () => {
	it('normalizeSettings は未知値を安全な既定値に丸める', () => {
		const s = normalizeSettings({
			version: 1,
			name: '  テスト  ',
			videoCodec: 'vp9',
			container: 'mp4',
			audioCodec: 'aac',
			bitrateMode: 'quantizer',
			quantizer: 999,
			width: 100,
			height: 101,
			framerate: 30
		});
		expect(s.videoCodec).toBe('vp9');
		expect(s.quantizer).toBe(255);
		expect(s.width).toBe(100);
		expect(s.height).toBe(102);
		expect(s.name).toBe('テスト');
	});

	it('fingerprint はキー順とタイトル/説明の違いを無視する', () => {
		const base = makeDefaultSettings();
		const a = presetFingerprint(base);
		const b = presetFingerprint({ ...base, name: '別名', title: '別タイトル' } as unknown as typeof base);
		const reordered = presetFingerprint({
			framerate: null, height: null, width: null, audioBitrateKbps: 128, audioChannels: null,
			bitrateKbps: 5000, quantizer: 28, bitrateMode: 'quantizer',
			audioCodec: 'aac', container: 'mp4', videoCodec: 'avc', name: '', version: 1
		});
		expect(b).toBe(a);
		expect(reordered).toBe(a);
		expect(presetFingerprint({ ...base, quantizer: 30 })).not.toBe(a);
	});

	it('publicPreset はグループ集計を公開形に変換する', () => {
		const row = {
			id: '00000000-0000-4000-8000-000000000001',
			title: 'Preset', description: null, version: 1,
			video_codec: 'avc', audio_codec: 'aac', container: 'mp4',
			bitrate_mode: 'quantizer', quantizer: 28, bitrate_kbps: null,
			audio_bitrate_kbps: 128, width: null, height: null, framerate: null,
			settings_json: makeDefaultSettings(), fingerprint: 'fp',
			author_type: 'guest', author_hash: null,
			created_at: '2026-01-01T00:00:00Z', updated_at: null,
			group_post_count: 3,
			group_first_at: '2026-01-01T00:00:00Z',
			group_latest_at: '2026-01-03T00:00:00Z',
			group_has_verified: true,
			group_representative_id: '00000000-0000-4000-8000-000000000009'
		} as PresetPostRow;
		const out = publicPreset(row);
		expect(out.group?.postCount).toBe(3);
		expect(out.group?.latestAt).toBe('2026-01-03T00:00:00Z');
		expect(out.group?.hasVerified).toBe(true);
	});
});

describe('段階1: お気に入り・いいね・編集削除期限・管理者削除', () => {
	it('編集・削除期限は投稿日から30日後の日の終わり（日本時間）', () => {
		// 2026-12-01 14:15 JST = 2026-12-01T05:15:00Z。期限は2026-12-31 23:59:59.999 JST。
		const created = '2026-12-01T05:15:00.000Z';
		expect(editDeleteDeadline(created).toISOString()).toBe('2026-12-31T14:59:59.999Z');
		expect(isWithinEditDeleteDeadline(created, new Date('2026-12-31T14:59:59.999Z'))).toBe(true);
		expect(isWithinEditDeleteDeadline(created, new Date('2026-12-31T15:00:00.000Z'))).toBe(false);
		// 日本時間で日付が変わる境界: 2026-12-01 00:30 JST の投稿は期限が1日早い。
		expect(editDeleteDeadline('2026-11-30T15:30:00.000Z').toISOString()).toBe('2026-12-31T14:59:59.999Z');
		expect(editDeleteDeadline('2026-11-30T14:30:00.000Z').toISOString()).toBe('2026-12-30T14:59:59.999Z');
		expect(isWithinEditDeleteDeadline('not-a-date')).toBe(false);
	});

	it('人気順スコアは編集由来を除く投稿回数＋いいね数（62.B/65.B/578.A）', () => {
		expect(popularScore(3, 2)).toBe(5);
		expect(popularScore(0, 0)).toBe(0);
	});

	it('フィンガープリント形式を検証する', () => {
		expect(isFingerprint('a'.repeat(64))).toBe(true);
		expect(isFingerprint('A'.repeat(64))).toBe(false);
		expect(isFingerprint('abc')).toBe(false);
		expect(isFingerprint(null)).toBe(false);
	});

	it('スキーマに favorites / likes / 転送 / 削除ログと編集派生カラムがある', () => {
		expect(schemaSql).toContain('CREATE TABLE IF NOT EXISTS favorites');
		expect(schemaSql).toContain('CREATE TABLE IF NOT EXISTS likes');
		expect(schemaSql).toContain('CREATE TABLE IF NOT EXISTS preset_edit_redirects');
		expect(schemaSql).toContain('CREATE TABLE IF NOT EXISTS admin_deletion_logs');
		expect(schemaSql).toContain('is_edit_derived');
		expect(schemaSql).toContain('edited_from_id');
		expect(schemaSql).toContain('UNIQUE (user_hash, fingerprint)');
		expect(schemaSql).toContain('UNIQUE (actor_type, actor_hash, fingerprint)');
	});

	it('publicPreset はいいね数と編集派生情報を出す', () => {
		const row = {
			id: '00000000-0000-4000-8000-000000000001',
			title: 'Preset', description: null, version: 1,
			video_codec: 'avc', audio_codec: 'aac', container: 'mp4',
			bitrate_mode: 'quantizer', quantizer: 28, bitrate_kbps: null,
			audio_bitrate_kbps: 128, width: null, height: null, framerate: null,
			settings_json: makeDefaultSettings(), fingerprint: 'fp',
			author_type: 'openrouter', author_hash: 'hash',
			created_at: '2026-01-01T00:00:00Z', updated_at: null,
			like_count: 7, is_edit_derived: true,
			edited_from_id: '00000000-0000-4000-8000-000000000002'
		} as PresetPostRow;
		const out = publicPreset(row);
		expect(out.likeCount).toBe(7);
		expect(out.isEditDerived).toBe(true);
		expect(out.editedFromId).toBe('00000000-0000-4000-8000-000000000002');
	});
});
