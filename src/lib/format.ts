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
