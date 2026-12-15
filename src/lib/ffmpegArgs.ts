// ffmpeg.wasm経路（144.B/145.B）のコマンド引数生成。
// 実行本体は ffmpegEncode.ts（動的読み込み）。ここは純粋関数だけを置き、単体テストする。
import { clampQuantizer, type EncodeSettings } from './settings';

/** @ffmpeg/core（単一スレッド版）に含まれる映像エンコーダー。AV1エンコーダーは含まれていない。 */
export const FFMPEG_VIDEO_ENCODERS: Record<string, string | null> = {
	avc: 'libx264',
	hevc: 'libx265',
	vp9: 'libvpx-vp9',
	vp8: 'libvpx',
	av1: null
};

export const FFMPEG_AUDIO_ENCODERS: Record<string, string> = {
	aac: 'aac',
	opus: 'libopus'
};

/**
 * QP（quantizer）をffmpegのCRFへ写す。
 * H.264/H.265は0〜51尺度がそのままCRF尺度と一致する。
 * VP9/VP8はWebCodecs側が0〜255尺度、libvpxのCRFは0〜63のため比例で写す。
 */
export function qpToCrf(codec: string, quantizer: number): number {
	const qp = clampQuantizer(codec, quantizer);
	if (codec === 'vp9' || codec === 'vp8' || codec === 'av1') {
		return Math.round((qp / 255) * 63);
	}
	return qp;
}

/** 字幕コーデックは容器に合わせる（163.A/490.A: 全字幕トラックを引き継ぐ）。 */
export function subtitleCodecForContainer(container: string): string {
	return container === 'mp4' ? 'mov_text' : 'webvtt';
}

export interface FfmpegPlan {
	args: string[];
	notices: string[];
	/** エンコーダーが無く実行できない場合は理由（argsは空） */
	unsupportedReason?: string;
}

/**
 * 入力1ファイル分のffmpeg引数を作る。
 * - 映像は先頭トラック、全音声トラック（164.A）、全字幕トラック（490.A）を引き継ぐ
 * - メタデータは引き継ぐ（162）。回転はffmpegの自動回転で映像に反映され、回転メタデータは残らない
 * - 音声は常に再エンコード（136.B）、48kHz統一（160.B）、チャンネルは元のまま（161.A）。
 *   ダウンミックス指定（813）がある場合だけ -ac で減らす（増やす方向はしない）
 */
export function buildFfmpegArgs(
	settings: EncodeSettings,
	inputName: string,
	outputName: string,
	options: { includeSubtitles?: boolean; srcWidth?: number; srcHeight?: number; srcAudioChannels?: number } = {}
): FfmpegPlan {
	const notices: string[] = [];
	const encoder = FFMPEG_VIDEO_ENCODERS[settings.videoCodec];
	if (!encoder) {
		return {
			args: [],
			notices,
			unsupportedReason:
				'ffmpeg.wasm（@ffmpeg/core）にはAV1エンコーダーが含まれていないため、この経路ではAV1で出力できません。映像コーデックを変えるか、WebCodecs対応ブラウザでお試しください。'
		};
	}
	const includeSubtitles = options.includeSubtitles ?? true;
	const args: string[] = ['-hide_banner', '-nostdin', '-i', inputName, '-map', '0:v:0', '-map', '0:a?', ...(includeSubtitles ? ['-map', '0:s?'] : [])];

	// 映像
	args.push('-c:v', encoder);
	if (settings.bitrateMode === 'quantizer') {
		const crf = qpToCrf(settings.videoCodec, settings.quantizer);
		args.push('-crf', String(crf));
		if (settings.videoCodec === 'vp9' || settings.videoCodec === 'vp8') {
			args.push('-b:v', '0'); // libvpxでCRF（品質固定）を使うための指定
			notices.push(`QP${settings.quantizer}（0〜255尺度）をffmpegのCRF${crf}（0〜63尺度）に換算しました。`);
		}
	} else {
		args.push('-b:v', `${settings.bitrateKbps}k`);
		if (settings.bitrateMode === 'constant') {
			args.push('-minrate', `${settings.bitrateKbps}k`, '-maxrate', `${settings.bitrateKbps}k`, '-bufsize', `${settings.bitrateKbps * 2}k`);
		}
	}
	// 141.B: キーフレームはエンコーダー任せ（定期挿入しない）ため -g は付けない。
	const filters: string[] = [];
	if (settings.width && settings.height) filters.push(`scale=${settings.width}:${settings.height}`);
	if (settings.framerate) filters.push(`fps=${settings.framerate}`);
	if (filters.length) args.push('-vf', filters.join(','));
	args.push('-pix_fmt', 'yuv420p');

	// 音声（全トラック共通設定）
	const audioEncoder = FFMPEG_AUDIO_ENCODERS[settings.audioCodec] ?? 'aac';
	args.push('-c:a', audioEncoder, '-b:a', `${settings.audioBitrateKbps}k`, '-ar', '48000');
	if (settings.audioChannels && settings.audioChannels > 0) {
		// 813/487.A: ダウンミックス方向のみ。元のチャンネル数が分かり、指定より多い場合だけ減らす。
		// 分からない場合に -ac を付けるとモノラルがステレオ化されてしまうため付けない。
		if (options.srcAudioChannels && options.srcAudioChannels > settings.audioChannels) {
			args.push('-ac', String(settings.audioChannels));
		} else if (!options.srcAudioChannels) {
			notices.push('元の音声チャンネル数を確認できないため、ダウンミックスは行わず元のままにしました。');
		}
	}

	// 字幕
	if (includeSubtitles) args.push('-c:s', subtitleCodecForContainer(settings.container));

	// メタデータ引き継ぎ（162）。タイトル・作成日時等も含む（491.A/492.A）。
	args.push('-map_metadata', '0');
	if (settings.container === 'mp4') args.push('-movflags', '+faststart');
	args.push('-y', outputName);
	return { args, notices };
}
