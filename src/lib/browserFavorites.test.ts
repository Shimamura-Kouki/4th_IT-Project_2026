import { describe, expect, it } from 'vitest';
import { makeDefaultSettings } from './settings';
import {
	FAVORITES_LIMIT,
	addBrowserFavorite,
	parseBrowserFavorites,
	removeBrowserFavorite,
	type BrowserFavorite
} from './browserFavorites';

const item = (n: number): BrowserFavorite => ({
	fingerprint: String(n).padStart(64, '0'),
	representativeId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
	title: `Preset ${n}`,
	videoCodec: 'avc',
	audioCodec: 'aac',
	container: 'mp4',
	settings: makeDefaultSettings(),
	addedAt: `2026-12-${String((n % 28) + 1).padStart(2, '0')}T00:00:00.000Z`
});

describe('ブラウザ分お気に入り', () => {
	it('新しい順に並べ、壊れたデータは broken として残す（411.A）', () => {
		const raw = JSON.stringify([item(1), item(2)]);
		const parsed = parseBrowserFavorites(raw);
		expect(parsed.broken).toBe(false);
		expect(parsed.items[0].addedAt >= parsed.items[1].addedAt).toBe(true);
		expect(parseBrowserFavorites('{broken')).toEqual({ items: [], broken: true });
		expect(parseBrowserFavorites('[{"x":1}]')).toEqual({ items: [], broken: true });
		expect(parseBrowserFavorites(null)).toEqual({ items: [], broken: false });
	});

	it('100件を超えると追加できない（184.B/185.A）', () => {
		let items: BrowserFavorite[] = [];
		for (let i = 0; i < FAVORITES_LIMIT; i++) items = addBrowserFavorite(items, item(i)).items;
		expect(items).toHaveLength(FAVORITES_LIMIT);
		const over = addBrowserFavorite(items, item(999));
		expect(over.added).toBe(false);
		expect(over.limitReached).toBe(true);
		expect(over.items).toHaveLength(FAVORITES_LIMIT);
		// 既にあるものは重複追加しない。
		expect(addBrowserFavorite(items, item(0)).added).toBe(false);
	});

	it('取り消しは対象だけを外す', () => {
		const items = [item(1), item(2)];
		expect(removeBrowserFavorite(items, item(1).fingerprint)).toEqual([item(2)]);
	});
});
