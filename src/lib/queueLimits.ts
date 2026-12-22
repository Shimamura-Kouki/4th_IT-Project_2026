// キューの上限（148.A: デバイス・解像度で変える）とフレームキュー制限（147.A）。
// 900.A: 現行値を採用（ファイル数 PC 3・5・10・20／モバイル半分切り捨て、フレーム 2・3・4・6・8）。

export interface DeviceHints {
	/** navigator.deviceMemory（GiB、取得できない環境では undefined） */
	deviceMemoryGb?: number;
	/** navigator.hardwareConcurrency */
	hardwareConcurrency?: number;
	/** モバイル端末らしいかどうか */
	mobile?: boolean;
}

/** 解像度の画素数。0以下は1080p相当として扱う。 */
export function pixelCount(width: number, height: number): number {
	return width > 0 && height > 0 ? width * height : 1920 * 1080;
}

/**
 * 148.A: キューに入れられるファイル数の上限。
 * 4Kやモバイル・低メモリでは少なく、1080pやPCでは多くする。
 */
export function maxQueueItems(device: DeviceHints, width: number, height: number): number {
	const px = pixelCount(width, height);
	// 解像度による基礎値: 4K級=3、1440p級=5、1080p級=10、それ以下=20
	let base = px >= 3840 * 2160 * 0.75 ? 3 : px >= 2560 * 1440 * 0.75 ? 5 : px >= 1920 * 1080 * 0.75 ? 10 : 20;
	if (device.mobile) base = Math.max(1, Math.floor(base / 2)); // 911.B: 半分の切り捨て（1・2・5・10）
	const mem = device.deviceMemoryGb;
	if (typeof mem === 'number' && mem > 0) {
		if (mem <= 2) base = Math.max(2, Math.floor(base / 2));
		else if (mem >= 8 && !device.mobile) base = Math.floor(base * 1.5);
	}
	return Math.max(1, base);
}

/**
 * 147.A: エンコーダーへ同時に渡しておくフレーム数の上限。
 * 1フレームのメモリは画素数に比例するため、高解像度ほど少なくする。
 */
export function frameQueueLimit(width: number, height: number): number {
	const px = pixelCount(width, height);
	if (px >= 3840 * 2160 * 0.75) return 2;
	if (px >= 2560 * 1440 * 0.75) return 3;
	if (px >= 1920 * 1080 * 0.75) return 4;
	if (px >= 1280 * 720 * 0.75) return 6;
	return 8;
}

/** 157.A: ffmpeg.wasm経路の入力上限は2GB。通常経路（155修正）は制限しない。 */
export const FFMPEG_MAX_INPUT_BYTES = 2 * 1024 * 1024 * 1024;

export function exceedsFfmpegLimit(sizeBytes: number): boolean {
	return sizeBytes > FFMPEG_MAX_INPUT_BYTES;
}

/** 827.B: 完了ファイルは30分で失効する。 */
export const RESULT_EXPIRY_MS = 30 * 60 * 1000;

export function resultExpiresAt(completedAtMs: number): number {
	return completedAtMs + RESULT_EXPIRY_MS;
}

export function isResultExpired(completedAtMs: number, nowMs: number): boolean {
	return nowMs >= resultExpiresAt(completedAtMs);
}

/** ブラウザからデバイスの目安を取得する（取得できない項目は undefined）。 */
export function currentDeviceHints(): DeviceHints {
	if (typeof navigator === 'undefined') return {};
	const nav = navigator as Navigator & { deviceMemory?: number; userAgentData?: { mobile?: boolean } };
	return {
		deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined,
		hardwareConcurrency: nav.hardwareConcurrency,
		mobile: nav.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/i.test(nav.userAgent ?? '')
	};
}
