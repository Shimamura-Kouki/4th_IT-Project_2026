// 896/905.B/908.A: ffmpeg経路でAV1出力がエラーになるときの扱い。
// 設定ページで変えられ、既定値は自動で切り替える。保存先はこのブラウザ（localStorage）。
import type { EncodeSettings } from './settings';

export type Av1FfmpegErrorHandling = 'auto' | 'manual';
export const AV1_FFMPEG_ERROR_KEY = 'bvth-av1-ffmpeg-error';
export const DEFAULT_AV1_FFMPEG_ERROR: Av1FfmpegErrorHandling = 'auto'; // 905.B

export function parseAv1FfmpegErrorHandling(raw: string | null | undefined): Av1FfmpegErrorHandling {
	return raw === 'manual' ? 'manual' : 'auto';
}

export function loadAv1FfmpegErrorHandling(
	storage: { getItem(key: string): string | null } | null = typeof localStorage !== 'undefined' ? localStorage : null
): Av1FfmpegErrorHandling {
	try {
		return parseAv1FfmpegErrorHandling(storage?.getItem(AV1_FFMPEG_ERROR_KEY));
	} catch {
		return DEFAULT_AV1_FFMPEG_ERROR;
	}
}

export function saveAv1FfmpegErrorHandling(
	value: Av1FfmpegErrorHandling,
	storage: { setItem(key: string, value: string): void } | null = typeof localStorage !== 'undefined' ? localStorage : null
): void {
	try {
		storage?.setItem(AV1_FFMPEG_ERROR_KEY, value);
	} catch {
		/* 保存できなくても既定値で動作する */
	}
}

/**
 * 自動切替先の設定。@ffmpeg/coreにAV1エンコーダーが無いため、
 * 同じ0〜255尺度のquantizerを持つVP9へ切り替える（容器はそのまま使える範囲で維持）。
 * 手動（manual）またはAV1以外では null。
 */
export function av1FallbackSettings(
	settings: EncodeSettings,
	handling: Av1FfmpegErrorHandling
): EncodeSettings | null {
	if (settings.videoCodec !== 'av1' || handling !== 'auto') return null;
	return { ...settings, videoCodec: 'vp9' };
}
