import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { formatBytes } from './format';
import { isLargerThanSource, parseMeasuredInput, summarizeMeasuredClient } from './measured';
import { evaluateCapacity } from './server/capacity';
import { authorDisplayName, normalizeMeasured, schemaSql, summarizeMeasured } from './server/presets';

describe('段階4: 実測値（170.B/248.B/251.A/716.A/722.B）', () => {
	it('normalizeMeasured は出力容量のバイト数だけ受け付け、0以下・非整数を拒否する', () => {
		expect(normalizeMeasured(undefined)).toEqual([]);
		expect(normalizeMeasured([{ sizeBytes: 123 }, { sizeBytes: 456 }])).toEqual([
			{ sizeBytes: 123 },
			{ sizeBytes: 456 }
		]);
		expect(() => normalizeMeasured([{ sizeBytes: 0 }])).toThrow();
		expect(() => normalizeMeasured([{ sizeBytes: -1 }])).toThrow();
		expect(() => normalizeMeasured([{ sizeBytes: 1.5 }])).toThrow();
		expect(() => normalizeMeasured('x')).toThrow();
	});

	it('合計と平均を出す（722.B）', () => {
		expect(summarizeMeasured([{ sizeBytes: 100 }, { sizeBytes: 300 }])).toEqual({
			count: 2,
			totalBytes: 400,
			averageBytes: 200
		});
		expect(summarizeMeasuredClient([])).toEqual({ count: 0, totalBytes: 0, averageBytes: 0 });
	});

	it('手入力は単位を選んで小数入力でき、バイトへ変える（355.A/357.A/510.A/715.A/716.A）', () => {
		expect(parseMeasuredInput('1.5', 'MiB')).toBe(Math.round(1.5 * 1024 ** 2));
		expect(parseMeasuredInput(2, 'GiB')).toBe(2 * 1024 ** 3);
		expect(parseMeasuredInput('512', 'KiB')).toBe(512 * 1024);
		expect(parseMeasuredInput('0', 'MiB')).toBeNull();
		expect(parseMeasuredInput('', 'MiB')).toBeNull();
		expect(parseMeasuredInput('-3', 'MiB')).toBeNull();
	});

	it('元より大きい実測値を判定する（717.B）', () => {
		expect(isLargerThanSource(200, 100)).toBe(true);
		expect(isLargerThanSource(100, 100)).toBe(false);
		expect(isLargerThanSource(200, undefined)).toBe(false);
	});

	it('容量表示は1024換算・小数1桁・小さい容量はKiB/B（252.B/253.A/254.A/255.A）', () => {
		expect(formatBytes(512)).toBe('512 B');
		expect(formatBytes(1536)).toBe('1.5 KiB');
		expect(formatBytes(12.34 * 1024 ** 2)).toBe('12.3 MiB');
		expect(formatBytes(1.25 * 1024 ** 3)).toBe('1.3 GiB');
		expect(formatBytes(null)).toBe('');
	});

	it('スキーマに実測値テーブル・投稿者表示名・容量状態がある', () => {
		expect(schemaSql).toContain('CREATE TABLE IF NOT EXISTS preset_measured_values');
		expect(schemaSql).toContain('author_name');
		expect(schemaSql).toContain('CREATE TABLE IF NOT EXISTS capacity_state');
	});
});

describe('投稿者表示（906.B）', () => {
	it('ゲストは「ゲスト」、認証済みは名前を出さず「OpenRouter認証済み」', () => {
		expect(authorDisplayName('guest', null)).toBe('ゲスト');
		expect(authorDisplayName('openrouter', '  島  ')).toBe('OpenRouter認証済み');
		expect(authorDisplayName('openrouter', null)).toBe('OpenRouter認証済み');
	});
});

describe('段階4: 容量閾値（71.A/282.B/283.B）', () => {
	const limit = 1000;
	it('残量20%未満でゲスト停止、30%まで回復で再開（ヒステリシス）', () => {
		// 残量25%: 停止していなければ通常、停止中なら停止継続
		expect(evaluateCapacity(750, limit, false).guestStopped).toBe(false);
		expect(evaluateCapacity(750, limit, true).guestStopped).toBe(true);
		// 残量19%: 停止
		expect(evaluateCapacity(810, limit, false).guestStopped).toBe(true);
		// 残量30%: 再開
		expect(evaluateCapacity(700, limit, true).guestStopped).toBe(false);
		expect(evaluateCapacity(700, limit, true).remainingRatio).toBeCloseTo(0.3);
	});

	it('上限未設定・使用量不明は確認不能（全員停止側）', () => {
		expect(evaluateCapacity(100, null, false).known).toBe(false);
		expect(evaluateCapacity(null, limit, false).known).toBe(false);
		expect(evaluateCapacity(100, 0, false).known).toBe(false);
		expect(evaluateCapacity(100, null, false).guestStopped).toBe(true);
	});
});

describe('段階4: PWA（208.A/864〜866.A/874.B/875.A）', () => {
	it('manifestに全サイズとmaskableがあり、アイコンPNGが実在する', () => {
		const manifest = JSON.parse(readFileSync('static/manifest.webmanifest', 'utf8'));
		const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
		for (const s of ['72x72', '96x96', '128x128', '144x144', '152x152', '192x192', '384x384', '512x512']) {
			expect(sizes).toContain(s);
		}
		expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
		for (const icon of manifest.icons as Array<{ src: string }>) {
			expect(readFileSync(`static${icon.src}`).length).toBeGreaterThan(0);
		}
		// PNGシグネチャ確認
		const png = readFileSync('static/icons/icon-512.png');
		expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
		expect(readFileSync('static/icons/apple-touch-icon.png').length).toBeGreaterThan(0);
	});

	it('service workerはAPIをキャッシュせず、オフライン用にアプリ本体を保存する（209.B/210.A）', () => {
		const sw = readFileSync('src/service-worker.ts', 'utf8');
		expect(sw).toContain("url.pathname.startsWith('/api/')");
		expect(sw).toContain('PRECACHE');
		// ffmpeg.wasm本体は初期保存に含めない
		expect(sw).toContain("!path.endsWith('.wasm')");
	});
});
