// ffmpeg.wasmフォールバック経路（144.B: Mediabunny対応外の入力、145.B: WebCodecs非対応ブラウザ）。
// このモジュールは動的importでのみ読み込むこと。初期バンドルにffmpeg.wasm（約32MB）を含めないため、
// トップページからは import() 経由でのみ参照する。
//
// ライセンス: @ffmpeg/ffmpeg と @ffmpeg/util は MIT、@ffmpeg/core（FFmpeg本体）は GPL-2.0-or-later。
// 配布時はGPLの条件に従い、ソース入手先等をREADMEのライセンス節に明記する。
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
// Viteの ?url アセット読み込み。動的import時のみ取得される。
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';
import { buildFfmpegArgs } from './ffmpegArgs';
import { exceedsFfmpegLimit } from './queueLimits';
import type { EncodeSettings } from './settings';

export interface FfmpegEncodeResult {
	blob: Blob;
	mime: string;
	notices: string[];
	effective: { bitrateMode: string; quantizer?: number; bitrateKbps: number; audioCodec: string };
}

let ffmpeg: FFmpeg | null = null;
let loading: Promise<FFmpeg> | null = null;
let cancelRequested = false;

async function loadFfmpeg(onNotice?: (message: string) => void): Promise<FFmpeg> {
	if (ffmpeg?.loaded) return ffmpeg;
	if (!loading) {
		loading = (async () => {
			onNotice?.('ffmpeg.wasmを読み込んでいます（約32MB、初回のみ時間がかかります）。');
			const instance = new FFmpeg();
			await instance.load({
				coreURL: await toBlobURL(coreURL as string, 'text/javascript'),
				wasmURL: await toBlobURL(wasmURL as string, 'application/wasm')
			});
			ffmpeg = instance;
			return instance;
		})().catch((e) => {
			loading = null;
			throw e;
		});
	}
	return loading;
}

/** 処理中のffmpeg.wasmを止める（スキップ・全キャンセル用）。次回は読み込み直す。 */
export function terminateFfmpeg(): void {
	cancelRequested = true;
	try {
		ffmpeg?.terminate();
	} catch {
		/* 既に止まっていれば無視 */
	}
	ffmpeg = null;
	loading = null;
}

const MIME: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska' };

export async function encodeWithFfmpeg(
	file: File,
	settings: EncodeSettings,
	options: {
		srcAudioChannels?: number;
		onProgress?: (progress: number) => void;
		onNotice?: (message: string) => void;
	} = {}
): Promise<FfmpegEncodeResult> {
	// 157.A: ffmpeg.wasm経路の入力は2GBまで。通常経路は制限しない（155修正）。
	if (exceedsFfmpegLimit(file.size)) {
		throw Object.assign(
			new Error('ffmpeg.wasm経路では入力ファイルは2GBまでです。このファイルは上限を超えています。'),
			{ code: 'ffmpeg_input_too_large' }
		);
	}
	cancelRequested = false;
	const instance = await loadFfmpeg(options.onNotice);
	const ext = (file.name.match(/\.([A-Za-z0-9]+)$/)?.[1] ?? 'bin').toLowerCase();
	const inputName = `input.${ext}`;
	const outputName = `output.${settings.container}`;
	const logs: string[] = [];
	const onLog = ({ message }: { message: string }) => {
		logs.push(message);
		if (logs.length > 80) logs.shift();
	};
	const onProgress = ({ progress }: { progress: number }) => {
		if (Number.isFinite(progress)) options.onProgress?.(Math.min(1, Math.max(0, progress)));
	};
	instance.on('log', onLog);
	instance.on('progress', onProgress);
	try {
		await instance.writeFile(inputName, await fetchFile(file));
		const run = async (includeSubtitles: boolean) => {
			const plan = buildFfmpegArgs(settings, inputName, outputName, {
				includeSubtitles,
				srcAudioChannels: options.srcAudioChannels
			});
			if (plan.unsupportedReason) {
				throw Object.assign(new Error(plan.unsupportedReason), { code: 'ffmpeg_codec_unsupported' });
			}
			const code = await instance.exec(plan.args);
			return { code, notices: plan.notices };
		};
		let { code, notices } = await run(true);
		if (cancelRequested) throw Object.assign(new Error('キャンセルされました'), { code: 'cancelled' });
		if (code !== 0) {
			// 489.A: 引き継げない形式の字幕が原因の可能性があるため、字幕なしで1回だけ再試行し、知らせる。
			options.onNotice?.('字幕の引き継ぎに失敗した可能性があるため、字幕なしで再試行します。');
			const retry = await run(false);
			if (retry.code === 0) {
				code = 0;
				notices = [...retry.notices, '字幕を引き継げなかったため、字幕なしで出力しました（489.A）。'];
			}
		}
		if (cancelRequested) throw Object.assign(new Error('キャンセルされました'), { code: 'cancelled' });
		if (code !== 0) {
			const tail = logs.slice(-6).join(' / ');
			throw Object.assign(new Error(`ffmpeg.wasmでのエンコードに失敗しました。${tail}`), { code: 'ffmpeg_failed' });
		}
		const data = await instance.readFile(outputName);
		const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
		const blob = new Blob([bytes as BlobPart], { type: MIME[settings.container] ?? 'application/octet-stream' });
		return {
			blob,
			mime: blob.type,
			notices: ['ffmpeg.wasmで処理しました（通常経路より遅く、メモリを多く使います）。', ...notices],
			effective: {
				bitrateMode: settings.bitrateMode,
				quantizer: settings.bitrateMode === 'quantizer' ? settings.quantizer : undefined,
				bitrateKbps: settings.bitrateKbps,
				audioCodec: settings.audioCodec
			}
		};
	} finally {
		instance.off('log', onLog);
		instance.off('progress', onProgress);
		for (const name of [inputName, outputName]) {
			try {
				await instance.deleteFile(name);
			} catch {
				/* 掃除失敗は無視 */
			}
		}
	}
}
