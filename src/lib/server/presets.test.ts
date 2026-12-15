import { describe, expect, it } from 'vitest';
import { makeDefaultSettings } from '$lib/settings';
import { normalizeSettings, presetFingerprint, publicPreset, type PresetPostRow } from './presets';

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
			framerate: null, height: null, width: null, audioBitrateKbps: 128,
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
