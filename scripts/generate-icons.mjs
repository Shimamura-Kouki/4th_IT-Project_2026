// PWAアイコンPNG生成（864〜866.A/874.B/875.A）。
// 素材はGoogle Icons（Material Symbols "movie" 塗りつぶし）のSVGパスだけを使う。
// 生成AI素材は使わない。単色背景（#111827）+ 白のMaterial Symbol。
// 実行: node scripts/generate-icons.mjs （devDependencyのPlaywright Chromiumでラスタライズ）
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

// Material Symbols Rounded "movie" (FILL 1) のパス。座標系は x:80..880, y:-800..-160。
const PATH =
	'M160-160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800h640q33 0 56.5 23.5T880-720v480q0 33-23.5 56.5T800-160H160zm0-80h640v-480H160v480zm320-120 200-160-200-160v320z';
const BG = '#111827';
const FG = '#ffffff';

/** 512キャンバスでシンボル幅 widthPx になる変換。 */
function transform(widthPx) {
	const scale = widthPx / 800;
	const x = (512 - widthPx) / 2 - 80 * scale;
	const y = (512 - 640 * scale) / 2 + 800 * scale;
	return `translate(${x} ${y}) scale(${scale})`;
}

function svg({ rounded, symbolWidth }) {
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512"${rounded ? ' rx="96"' : ''} fill="${BG}"/><path fill="${FG}" transform="${transform(symbolWidth)}" d="${PATH}"/></svg>`;
}

// any: 角丸背景。maskable: 全面背景+セーフゾーン内にシンボル。apple: 全面背景（iOSが角丸化）。
const VARIANTS = {
	any: svg({ rounded: true, symbolWidth: 360 }),
	maskable: svg({ rounded: false, symbolWidth: 288 }),
	apple: svg({ rounded: false, symbolWidth: 340 })
};
const JOBS = [
	...[72, 96, 128, 144, 152, 192, 384, 512].map((s) => ({ variant: 'any', size: s, file: `icon-${s}.png` })),
	...[192, 512].map((s) => ({ variant: 'maskable', size: s, file: `icon-maskable-${s}.png` })),
	{ variant: 'apple', size: 180, file: 'apple-touch-icon.png' }
];

await mkdir('static/icons', { recursive: true });
await writeFile('static/icon.svg', VARIANTS.any);
const browser = await chromium.launch();
try {
	for (const job of JOBS) {
		const page = await browser.newPage({ viewport: { width: job.size, height: job.size } });
		await page.setContent(
			`<style>html,body{margin:0;padding:0}svg{display:block;width:${job.size}px;height:${job.size}px}</style>${VARIANTS[job.variant]}`
		);
		await page.screenshot({ path: `static/icons/${job.file}`, omitBackground: job.variant === 'any' });
		await page.close();
		console.log(job.file);
	}
} finally {
	await browser.close();
}
