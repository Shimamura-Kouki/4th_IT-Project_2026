// 投稿下書き（設問285〜300・360〜374）。
// - localStorageに複数保存、上限なし・期限なし（290.B/291.A/287.A/299.B）
// - 自動保存はしない。ボタンを押したときだけ残す（366.B）。ただしDB障害時は下書きとして残す（285.B）
// - ゲストも残せる（292.A）。入口は投稿画面のみ（369.B）
// - 保存に失敗したら知らせ、古い下書きは消さない（300.A）
// - 壊れた下書きはエラーを出して残す。自動で消さない（373.A）
import { parseSettingsJson, type EncodeSettings } from './settings';

export const DRAFTS_STORAGE_KEY = 'bvth-post-drafts';

/** 実測値（370.A: 下書きには実測値も含める）。容量はバイト数で持つ（251.A）。 */
export interface MeasuredValue {
	/** 出力ファイル容量（バイト） */
	sizeBytes: number;
	/** 元ファイル容量（バイト）。717.Bの警告用で、このブラウザ内だけに持ち投稿には含めない（248.B）。 */
	sourceSizeBytes?: number;
}

export interface PostDraft {
	id: string;
	/** 371.A: 下書きのタイトルは投稿タイトルをそのまま使う */
	title: string;
	description: string;
	settings: EncodeSettings;
	measured: MeasuredValue[];
	savedAt: number;
}

/** 一覧表示用。壊れた下書きも消さずに残し、エラーとして見せる（373.A）。 */
export interface DraftListItem {
	id: string;
	title: string;
	savedAt: number;
	draft: PostDraft | null;
	error?: string;
}

export interface DraftStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

function defaultStorage(): DraftStorage {
	return localStorage;
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function parseDraft(raw: unknown): PostDraft {
	if (!isRecord(raw)) throw new Error('下書きの形式が不正です');
	if (typeof raw.id !== 'string' || !raw.id) throw new Error('下書きのIDがありません');
	if (typeof raw.title !== 'string') throw new Error('下書きのタイトルがありません');
	if (!isRecord(raw.settings)) throw new Error('下書きの設定がありません');
	// 設定は通常の読み込みと同じ検証を通す（未知項目は無視 375.A、将来versionはエラー 154.A）。
	const { settings } = parseSettingsJson(JSON.stringify(raw.settings));
	const measured: MeasuredValue[] = Array.isArray(raw.measured)
		? raw.measured
				.filter(isRecord)
				.map((m) => ({
					sizeBytes: typeof m.sizeBytes === 'number' && m.sizeBytes >= 0 ? Math.round(m.sizeBytes) : 0,
					...(typeof m.sourceSizeBytes === 'number' && m.sourceSizeBytes > 0
						? { sourceSizeBytes: Math.round(m.sourceSizeBytes) }
						: {})
				}))
				.filter((m) => m.sizeBytes > 0)
		: [];
	return {
		id: raw.id,
		title: raw.title,
		description: typeof raw.description === 'string' ? raw.description : '',
		settings,
		measured,
		savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : 0
	};
}

function readRawList(storage: DraftStorage): unknown[] {
	const text = storage.getItem(DRAFTS_STORAGE_KEY);
	if (!text) return [];
	try {
		const parsed = JSON.parse(text);
		return Array.isArray(parsed) ? parsed : [parsed];
	} catch {
		// 全体が壊れている場合も消さない。1件の壊れた下書きとして見せる。
		return [{ id: 'broken-drafts', title: '（壊れた下書き）', savedAt: 0, __brokenRaw: text }];
	}
}

function writeRawList(storage: DraftStorage, list: unknown[]): void {
	// 300.A: 書き込みに失敗したら例外を投げ、古い下書き（既存の保存値）はそのまま残す。
	// setItemは失敗時に既存値を書き換えないため、ここで握りつぶさないことが要点。
	storage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(list));
}

/** 297.A: 新しい順。298.A: タイトルと保存日時を出す。 */
export function listDrafts(storage: DraftStorage = defaultStorage()): DraftListItem[] {
	const items = readRawList(storage).map((raw): DraftListItem => {
		try {
			const draft = parseDraft(raw);
			return { id: draft.id, title: draft.title, savedAt: draft.savedAt, draft };
		} catch (e) {
			const r = isRecord(raw) ? raw : {};
			return {
				id: typeof r.id === 'string' && r.id ? r.id : 'broken-draft',
				title: typeof r.title === 'string' && r.title ? r.title : '（壊れた下書き）',
				savedAt: typeof r.savedAt === 'number' ? r.savedAt : 0,
				draft: null,
				error: `この下書きは壊れているため開けません: ${(e as Error).message}。自動では消しません。`
			};
		}
	});
	return items.sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * 下書きを保存する。idが既存と一致すれば同じ下書きへ上書きする（368.A）。
 * 保存できなかった場合は例外を投げる（300.A: 呼び出し側で知らせる）。
 */
export function saveDraft(
	input: { id?: string; title: string; description: string; settings: EncodeSettings; measured: MeasuredValue[] },
	storage: DraftStorage = defaultStorage(),
	now: number = Date.now()
): PostDraft {
	const draft: PostDraft = {
		id: input.id || crypto.randomUUID(),
		title: input.title,
		description: input.description,
		settings: input.settings,
		measured: input.measured,
		savedAt: now
	};
	const list = readRawList(storage);
	const idx = list.findIndex((r) => isRecord(r) && r.id === draft.id);
	if (idx >= 0) list[idx] = draft;
	else list.unshift(draft);
	writeRawList(storage, list);
	return draft;
}

/** 296.B: 下書きの削除は確認なしで消す（確認はUI側でも出さない）。 */
export function deleteDraft(id: string, storage: DraftStorage = defaultStorage()): void {
	const list = readRawList(storage).filter((r) => !(isRecord(r) && r.id === id));
	writeRawList(storage, list);
}

/** 374.B: 下書きはまとめて全部消せる。 */
export function deleteAllDrafts(storage: DraftStorage = defaultStorage()): void {
	storage.removeItem(DRAFTS_STORAGE_KEY);
}
