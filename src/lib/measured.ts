// 実測値の入力・表示（355.A/357.A/510.A/715.A/716.A/717.B/722.B）。
// 入力はMiBなどの表示単位で小数も可（357.A/510.A/715.A）、保存時にバイト数へ変える（251.A）。
// 0の入力はできない（716.A）。元より大きい実測値は警告する（717.B、禁止はしない）。

export const MEASURED_UNITS = [
	{ id: 'B', label: 'B', factor: 1 },
	{ id: 'KiB', label: 'KiB', factor: 1024 },
	{ id: 'MiB', label: 'MiB', factor: 1024 ** 2 },
	{ id: 'GiB', label: 'GiB', factor: 1024 ** 3 }
] as const;

export type MeasuredUnitId = (typeof MEASURED_UNITS)[number]['id'];

/** 表示単位の入力（小数可）をバイト数へ。0以下・不正はnull（716.A）。 */
export function parseMeasuredInput(value: string | number, unit: MeasuredUnitId): number | null {
	const n = typeof value === 'number' ? value : Number(String(value).trim());
	if (!Number.isFinite(n) || n <= 0) return null;
	const factor = MEASURED_UNITS.find((u) => u.id === unit)?.factor ?? 1;
	const bytes = Math.round(n * factor);
	return bytes > 0 ? bytes : null;
}

/** 717.B: 元ファイルより大きい実測値かどうか（警告表示用）。元が分からない場合は警告しない。 */
export function isLargerThanSource(sizeBytes: number, sourceSizeBytes?: number | null): boolean {
	return typeof sourceSizeBytes === 'number' && sourceSizeBytes > 0 && sizeBytes > sourceSizeBytes;
}

/** 722.B: 合計と平均（クライアント表示用）。 */
export function summarizeMeasuredClient(values: Array<{ sizeBytes: number }>) {
	const count = values.length;
	const totalBytes = values.reduce((a, v) => a + v.sizeBytes, 0);
	return { count, totalBytes, averageBytes: count ? Math.round(totalBytes / count) : 0 };
}
