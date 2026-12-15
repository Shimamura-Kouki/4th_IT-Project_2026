// 字幕トラックの有無の簡易検出。
// Mediabunnyは字幕トラックの読み取りに対応していないため、通常経路（Mediabunny+WebCodecs）では
// 字幕を引き継げない（163.Aに対する不足）。引き継げない場合は知らせて字幕なしで進む（489.A）ため、
// 容器内の字幕コーデック識別子をバイト列から探して「ある可能性」を知らせる。
// ffmpeg.wasm経路では全字幕トラックを引き継ぐ（490.A）ので、この検出は通常経路の通知専用。

const MARKERS: Array<{ bytes: string; label: string }> = [
	// Matroska/WebM の字幕CodecID
	{ bytes: 'S_TEXT/UTF8', label: 'Matroska字幕（S_TEXT/UTF8）' },
	{ bytes: 'S_TEXT/ASS', label: 'Matroska字幕（S_TEXT/ASS）' },
	{ bytes: 'S_TEXT/SSA', label: 'Matroska字幕（S_TEXT/SSA）' },
	{ bytes: 'S_TEXT/WEBVTT', label: 'Matroska字幕（S_TEXT/WEBVTT）' },
	{ bytes: 'S_VOBSUB', label: 'Matroska字幕（S_VOBSUB）' },
	{ bytes: 'S_HDMV/PGS', label: 'Matroska字幕（S_HDMV/PGS）' },
	// MP4/MOV の字幕サンプルエントリ
	{ bytes: 'tx3g', label: 'MP4字幕（tx3g）' },
	{ bytes: 'wvtt', label: 'MP4字幕（wvtt）' },
	{ bytes: 'stpp', label: 'MP4字幕（stpp）' },
	{ bytes: 'sbtl', label: 'MP4字幕（sbtl）' }
];

function containsAscii(haystack: Uint8Array, needle: string): boolean {
	const n = needle.length;
	if (haystack.length < n) return false;
	const first = needle.charCodeAt(0);
	outer: for (let i = 0; i <= haystack.length - n; i++) {
		if (haystack[i] !== first) continue;
		for (let j = 1; j < n; j++) {
			if (haystack[i + j] !== needle.charCodeAt(j)) continue outer;
		}
		return true;
	}
	return false;
}

/** 見つかった字幕識別子のラベル一覧（重複なし）。空なら「検出されなかった」。 */
export function detectSubtitleMarkers(data: Uint8Array): string[] {
	const found: string[] = [];
	for (const m of MARKERS) {
		if (containsAscii(data, m.bytes)) found.push(m.label);
	}
	return found;
}

/**
 * ファイルの先頭と末尾だけを読んで字幕の有無を調べる（大きなファイルでも全体は読まない）。
 * MP4のmoovが末尾にある場合にも備えて両端を見る。
 */
export async function detectSubtitlesInFile(file: Blob, windowBytes = 8 * 1024 * 1024): Promise<string[]> {
	const head = new Uint8Array(await file.slice(0, Math.min(file.size, windowBytes)).arrayBuffer());
	const found = new Set(detectSubtitleMarkers(head));
	if (file.size > windowBytes) {
		const tail = new Uint8Array(await file.slice(file.size - windowBytes).arrayBuffer());
		for (const label of detectSubtitleMarkers(tail)) found.add(label);
	}
	return [...found];
}
