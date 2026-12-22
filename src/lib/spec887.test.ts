import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { av1FallbackSettings, parseAv1FfmpegErrorHandling } from './av1Fallback';
import { FAVORITES_LIMIT as BROWSER_FAVORITES_LIMIT } from './browserFavorites';
import { frameQueueLimit, maxQueueItems } from './queueLimits';
import { makeDefaultSettings, parseSettingsJson } from './settings';
import { neonStorageLimitBytes } from './server/capacity';
import { FAVORITES_LIMIT as SERVER_FAVORITES_LIMIT, authorDisplayName, presetFingerprint } from './server/presets';

describe('887.B/912.A: Neonストレージ上限はNeon APIで自動取得', () => {
	afterEach(() => {
		delete process.env.NEON_API_KEY;
		delete process.env.NEON_PROJECT_ID;
		vi.restoreAllMocks();
	});

	it('未設定ならnull（確認不能として全員停止側）で、NEON_STORAGE_LIMIT_BYTESには依存しない', async () => {
		process.env.NEON_STORAGE_LIMIT_BYTES = '12345';
		const fetchFn = vi.fn();
		await expect(neonStorageLimitBytes(fetchFn as unknown as typeof fetch)).resolves.toBeNull();
		expect(fetchFn).not.toHaveBeenCalled();
		delete process.env.NEON_STORAGE_LIMIT_BYTES;
	});

	it('NEON_API_KEYとNEON_PROJECT_IDで上限を取得する', async () => {
		process.env.NEON_API_KEY = 'test-key';
		process.env.NEON_PROJECT_ID = 'proj-1';
		const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
			expect(url).toContain('/projects/proj-1');
			expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer test-key');
			return new Response(JSON.stringify({ project: { branch_logical_size_limit_bytes: 1073741824 } }), { status: 200 });
		});
		await expect(neonStorageLimitBytes(fetchFn as unknown as typeof fetch)).resolves.toBe(1073741824);
	});

	it('取得失敗ならnull', async () => {
		process.env.NEON_API_KEY = 'test-key';
		process.env.NEON_PROJECT_ID = 'proj-1';
		const fetchFn = vi.fn(async () => new Response('no', { status: 500 }));
		await expect(neonStorageLimitBytes(fetchFn as unknown as typeof fetch)).resolves.toBeNull();
	});
});

describe('888.A: お気に入り上限はブラウザ分・サーバー分それぞれ100件', () => {
	it('両方とも100', () => {
		expect(BROWSER_FAVORITES_LIMIT).toBe(100);
		expect(SERVER_FAVORITES_LIMIT).toBe(100);
	});
});

describe('896/905.B: AV1エラー時の扱い（既定は自動切替）', () => {
	it('未保存・不正値は自動、manualだけ手動', () => {
		expect(parseAv1FfmpegErrorHandling(null)).toBe('auto');
		expect(parseAv1FfmpegErrorHandling('x')).toBe('auto');
		expect(parseAv1FfmpegErrorHandling('manual')).toBe('manual');
	});
	it('自動ならVP9へ切り替え、手動やAV1以外では切り替えない', () => {
		const av1 = { ...makeDefaultSettings(), videoCodec: 'av1' as const, container: 'webm' as const };
		expect(av1FallbackSettings(av1, 'auto')?.videoCodec).toBe('vp9');
		expect(av1FallbackSettings(av1, 'manual')).toBeNull();
		expect(av1FallbackSettings(makeDefaultSettings(), 'auto')).toBeNull();
	});
});

describe('899.A: ダウンミックス設定を設定JSONとフィンガープリントに含める', () => {
	it('audioChannelsがJSON往復とフィンガープリントに効く', () => {
		const base = makeDefaultSettings();
		const downmix = { ...base, audioChannels: 2 };
		expect(parseSettingsJson(JSON.stringify(downmix)).settings.audioChannels).toBe(2);
		expect(presetFingerprint(downmix)).not.toBe(presetFingerprint(base));
		expect(presetFingerprint({ ...base, audioChannels: 1 })).not.toBe(presetFingerprint(downmix));
	});
});

describe('900.A/911.B: キュー上限', () => {
	it('ファイル数はPC 3・5・10・20、モバイルは半分の切り捨て1・2・5・10', () => {
		expect(maxQueueItems({}, 3840, 2160)).toBe(3);
		expect(maxQueueItems({}, 2560, 1440)).toBe(5);
		expect(maxQueueItems({}, 1920, 1080)).toBe(10);
		expect(maxQueueItems({}, 1280, 720)).toBe(20);
		expect(maxQueueItems({ mobile: true }, 3840, 2160)).toBe(1);
		expect(maxQueueItems({ mobile: true }, 2560, 1440)).toBe(2);
		expect(maxQueueItems({ mobile: true }, 1920, 1080)).toBe(5);
		expect(maxQueueItems({ mobile: true }, 1280, 720)).toBe(10);
	});
	it('フレームキューは2・3・4・6・8', () => {
		expect(frameQueueLimit(3840, 2160)).toBe(2);
		expect(frameQueueLimit(2560, 1440)).toBe(3);
		expect(frameQueueLimit(1920, 1080)).toBe(4);
		expect(frameQueueLimit(1280, 720)).toBe(6);
		expect(frameQueueLimit(640, 360)).toBe(8);
	});
});

describe('901.A: @ffmpeg/coreライセンス全文を同梱', () => {
	it('GPL全文ファイルが実在する', () => {
		const text = readFileSync('static/licenses/ffmpeg-core-GPL-2.0.txt', 'utf8');
		expect(text).toContain('@ffmpeg/core');
		expect(text).toContain('GNU GENERAL PUBLIC LICENSE');
		expect(text.length).toBeGreaterThan(10000);
	});
});

describe('906.B: 投稿者表示は「OpenRouter認証済み」のみ', () => {
	it('名前が保存されていても表示しない', () => {
		expect(authorDisplayName('openrouter', '島')).toBe('OpenRouter認証済み');
		expect(authorDisplayName('openrouter', null)).toBe('OpenRouter認証済み');
		expect(authorDisplayName('guest', null)).toBe('ゲスト');
	});
});
