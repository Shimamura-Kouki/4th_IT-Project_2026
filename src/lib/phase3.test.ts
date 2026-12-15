import { describe, expect, it } from 'vitest';
import { buildFfmpegArgs, qpToCrf, subtitleCodecForContainer } from './ffmpegArgs';
import { frameQueueLimit, maxQueueItems, exceedsFfmpegLimit, isResultExpired, RESULT_EXPIRY_MS } from './queueLimits';
import { detectSubtitleMarkers } from './subtitleDetect';
import { deleteAllDrafts, deleteDraft, listDrafts, saveDraft, type DraftStorage } from './drafts';
import { makeDefaultSettings } from './settings';

describe('queueLimits（147.A/148.A/157.A/827.B）', () => {
	it('キューの上限は4K・モバイルで少なく、1080p・PCで多い', () => {
		const pc = { deviceMemoryGb: 16, mobile: false };
		expect(maxQueueItems(pc, 3840, 2160)).toBeLessThan(maxQueueItems(pc, 1920, 1080));
		expect(maxQueueItems({ mobile: true }, 1920, 1080)).toBeLessThan(maxQueueItems(pc, 1920, 1080));
		expect(maxQueueItems({}, 0, 0)).toBeGreaterThan(0);
	});
	it('フレームキュー制限は高解像度ほど少ない', () => {
		expect(frameQueueLimit(3840, 2160)).toBeLessThan(frameQueueLimit(1920, 1080));
		expect(frameQueueLimit(640, 360)).toBeGreaterThan(frameQueueLimit(1920, 1080));
	});
	it('ffmpeg.wasm経路は2GBまで、完了ファイルは30分で失効', () => {
		expect(exceedsFfmpegLimit(2 * 1024 * 1024 * 1024)).toBe(false);
		expect(exceedsFfmpegLimit(2 * 1024 * 1024 * 1024 + 1)).toBe(true);
		expect(isResultExpired(0, RESULT_EXPIRY_MS - 1)).toBe(false);
		expect(isResultExpired(0, RESULT_EXPIRY_MS)).toBe(true);
	});
});

describe('ffmpegArgs（144.B/145.B/163.A/164.A/813）', () => {
	it('全音声・全字幕トラックとメタデータを引き継ぐ引数を作る', () => {
		const plan = buildFfmpegArgs(makeDefaultSettings(), 'input.avi', 'output.mp4');
		expect(plan.unsupportedReason).toBeUndefined();
		expect(plan.args).toContain('0:a?');
		expect(plan.args).toContain('0:s?');
		expect(plan.args.join(' ')).toContain('-map_metadata 0');
		expect(plan.args.join(' ')).toContain('-c:v libx264');
		expect(plan.args.join(' ')).toContain('-crf 28');
		expect(plan.args.join(' ')).toContain('-c:s mov_text');
		expect(plan.args.join(' ')).toContain('-ar 48000');
	});
	it('VP9のQPは0〜255尺度からCRF 0〜63へ換算する', () => {
		expect(qpToCrf('vp9', 128)).toBe(32);
		expect(qpToCrf('avc', 28)).toBe(28);
		const s = { ...makeDefaultSettings(), videoCodec: 'vp9' as const, container: 'webm' as const, audioCodec: 'opus' as const, quantizer: 128 };
		const plan = buildFfmpegArgs(s, 'input.mkv', 'output.webm');
		expect(plan.args.join(' ')).toContain('-c:v libvpx-vp9');
		expect(plan.args.join(' ')).toContain('-crf 32');
		expect(plan.args.join(' ')).toContain('-c:s webvtt');
	});
	it('AV1はffmpeg.wasmにエンコーダーが無く理由を返す', () => {
		const s = { ...makeDefaultSettings(), videoCodec: 'av1' as const, container: 'webm' as const };
		const plan = buildFfmpegArgs(s, 'input.mp4', 'output.webm');
		expect(plan.unsupportedReason).toContain('AV1');
		expect(plan.args).toEqual([]);
	});
	it('ダウンミックスは元より少ない場合だけ付ける（813）', () => {
		const s = { ...makeDefaultSettings(), audioChannels: 2 };
		expect(buildFfmpegArgs(s, 'i.mp4', 'o.mp4', { srcAudioChannels: 6 }).args.join(' ')).toContain('-ac 2');
		expect(buildFfmpegArgs(s, 'i.mp4', 'o.mp4', { srcAudioChannels: 1 }).args.join(' ')).not.toContain('-ac');
		expect(buildFfmpegArgs(s, 'i.mp4', 'o.mp4').args.join(' ')).not.toContain('-ac');
	});
	it('字幕コーデックは容器に合わせる', () => {
		expect(subtitleCodecForContainer('mp4')).toBe('mov_text');
		expect(subtitleCodecForContainer('mkv')).toBe('webvtt');
	});
});

describe('subtitleDetect（489.A）', () => {
	it('Matroska/MP4の字幕識別子を検出する', () => {
		const enc = new TextEncoder();
		expect(detectSubtitleMarkers(enc.encode('....S_TEXT/UTF8....'))).toHaveLength(1);
		expect(detectSubtitleMarkers(enc.encode('....tx3g....wvtt....'))).toHaveLength(2);
		expect(detectSubtitleMarkers(enc.encode('plain video data'))).toEqual([]);
	});
});

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
	const map = new Map<string, string>();
	return {
		map,
		getItem: (k) => map.get(k) ?? null,
		setItem: (k, v) => void map.set(k, v),
		removeItem: (k) => void map.delete(k)
	};
}

describe('drafts（285〜300・360〜374）', () => {
	it('複数保存でき、新しい順にタイトルと保存日時を返す', () => {
		const storage = memoryStorage();
		saveDraft({ title: '古い', description: '', settings: makeDefaultSettings(), measured: [] }, storage, 1000);
		saveDraft({ title: '新しい', description: '説明', settings: makeDefaultSettings(), measured: [{ sizeBytes: 123 }] }, storage, 2000);
		const items = listDrafts(storage);
		expect(items.map((i) => i.title)).toEqual(['新しい', '古い']);
		expect(items[0].draft?.measured).toEqual([{ sizeBytes: 123 }]);
	});
	it('同じIDは上書きし、削除・全削除できる', () => {
		const storage = memoryStorage();
		const d = saveDraft({ title: 'a', description: '', settings: makeDefaultSettings(), measured: [] }, storage, 1000);
		saveDraft({ id: d.id, title: 'b', description: '', settings: makeDefaultSettings(), measured: [] }, storage, 2000);
		expect(listDrafts(storage)).toHaveLength(1);
		expect(listDrafts(storage)[0].title).toBe('b');
		deleteDraft(d.id, storage);
		expect(listDrafts(storage)).toEqual([]);
		saveDraft({ title: 'c', description: '', settings: makeDefaultSettings(), measured: [] }, storage, 3000);
		deleteAllDrafts(storage);
		expect(listDrafts(storage)).toEqual([]);
	});
	it('保存に失敗したら例外を投げ、古い下書きは消えない（300.A）', () => {
		const storage = memoryStorage();
		saveDraft({ title: '既存', description: '', settings: makeDefaultSettings(), measured: [] }, storage, 1000);
		const failing: DraftStorage = {
			getItem: storage.getItem,
			setItem: () => {
				throw new Error('QuotaExceededError');
			},
			removeItem: storage.removeItem
		};
		expect(() => saveDraft({ title: '新規', description: '', settings: makeDefaultSettings(), measured: [] }, failing, 2000)).toThrow();
		expect(listDrafts(storage).map((i) => i.title)).toEqual(['既存']);
	});
	it('壊れた下書きはエラーとして残し、自動で消さない（373.A）', () => {
		const storage = memoryStorage();
		storage.setItem('bvth-post-drafts', JSON.stringify([{ id: 'x', title: '壊れた', savedAt: 1, settings: { version: 99 } }]));
		const items = listDrafts(storage);
		expect(items).toHaveLength(1);
		expect(items[0].draft).toBeNull();
		expect(items[0].error).toContain('壊れている');
		expect(storage.getItem('bvth-post-drafts')).not.toBeNull();
	});
});
