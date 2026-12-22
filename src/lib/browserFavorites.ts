import type { EncodeSettings } from './settings';

/**
 * ブラウザ分お気に入り: 180 ゲストはブラウザのみ、ログイン時はブラウザ+サーバー双方。
 * 191.B 両者は合わせない。192.A ログアウトしてもブラウザ分は残る。
 * 181.A グループが消えてもブラウザ分は残る（設定自体を保持する）。
 */
export const BROWSER_FAVORITES_KEY = 'bvth-favorites';
export const FAVORITES_LIMIT = 100;

export interface BrowserFavorite {
	fingerprint: string;
	representativeId: string;
	title: string;
	videoCodec: string;
	audioCodec: string;
	container: string;
	settings: EncodeSettings;
	addedAt: string;
}

const isFingerprint = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

function isBrowserFavorite(v: unknown): v is BrowserFavorite {
	if (!v || typeof v !== 'object') return false;
	const o = v as Record<string, unknown>;
	return (
		isFingerprint(o.fingerprint) &&
		typeof o.representativeId === 'string' &&
		typeof o.title === 'string' &&
		typeof o.videoCodec === 'string' &&
		typeof o.container === 'string' &&
		typeof o.addedAt === 'string' &&
		Boolean(o.settings) &&
		typeof o.settings === 'object'
	);
}

/** 411.A: 壊れたブラウザ分はエラーを出して残す（勝手に消さない）。 */
export function parseBrowserFavorites(raw: string | null): { items: BrowserFavorite[]; broken: boolean } {
	if (!raw) return { items: [], broken: false };
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed) || !parsed.every(isBrowserFavorite)) return { items: [], broken: true };
		// 188.A: 付けたのが新しい順。
		return { items: [...parsed].sort((a, b) => b.addedAt.localeCompare(a.addedAt)), broken: false };
	} catch {
		return { items: [], broken: true };
	}
}

export function loadBrowserFavorites(): { items: BrowserFavorite[]; broken: boolean } {
	try {
		return parseBrowserFavorites(localStorage.getItem(BROWSER_FAVORITES_KEY));
	} catch {
		return { items: [], broken: true };
	}
}

export function saveBrowserFavorites(items: BrowserFavorite[]): boolean {
	try {
		localStorage.setItem(BROWSER_FAVORITES_KEY, JSON.stringify(items));
		return true;
	} catch {
		return false;
	}
}

/** 184.B/185.A: 100件を超えるときは追加できない。戻り値で結果を知らせる。 */
export function addBrowserFavorite(
	items: BrowserFavorite[],
	item: BrowserFavorite
): { items: BrowserFavorite[]; added: boolean; limitReached: boolean } {
	if (items.some((f) => f.fingerprint === item.fingerprint)) return { items, added: false, limitReached: false };
	if (items.length >= FAVORITES_LIMIT) return { items, added: false, limitReached: true };
	return { items: [item, ...items], added: true, limitReached: false };
}

export function removeBrowserFavorite(items: BrowserFavorite[], fingerprint: string): BrowserFavorite[] {
	return items.filter((f) => f.fingerprint !== fingerprint);
}

/** ゲスト識別子（25.A/32.A）: localStorageに保持し、本人確認には使わない。 */
export function getGuestId(): string {
	try {
		let id = localStorage.getItem('bvth-guest-id');
		if (!id) {
			id = crypto.randomUUID();
			localStorage.setItem('bvth-guest-id', id);
		}
		return id;
	} catch {
		return 'unidentified';
	}
}
