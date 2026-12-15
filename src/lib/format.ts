/** 258.A/259.A: 日時はUTCで保存し、表示は日本時間で 2026/12/01 14:15 の形（257.A 分まで）。 */
export function formatJst(iso: string | null | undefined): string {
	if (!iso) return '';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '';
	const parts = new Intl.DateTimeFormat('ja-JP', {
		timeZone: 'Asia/Tokyo',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		hour12: false
	}).formatToParts(d);
	const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
	return `${get('year')}/${get('month')}/${get('day')} ${get('hour')}:${get('minute')}`;
}

/**
 * 容量表示（250.A/252.B/253.A/254.A/255.A）:
 * 1024ごと換算でMiB・GiB、小さい容量はKiB・B。小数1桁まで四捨五入。
 */
export function formatBytes(bytes: number | null | undefined): string {
	if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	const units = ['KiB', 'MiB', 'GiB', 'TiB'] as const;
	let value = bytes / 1024;
	let unit: (typeof units)[number] = 'KiB';
	for (let i = 1; i < units.length && value >= 1024; i++) {
		value /= 1024;
		unit = units[i];
	}
	return `${(Math.round(value * 10) / 10).toFixed(1)} ${unit}`;
}
