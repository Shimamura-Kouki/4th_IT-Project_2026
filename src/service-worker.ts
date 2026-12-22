// PWA（208.A/209.B/210.A）。
// - エンコードまでオフラインで動くよう、アプリ本体（JS/CSS/ワーカー/アイコン）を事前に保存する（209.B）。
// - ffmpeg.wasm本体（約31MB）とサンプル動画は初期保存に含めず、使ったときに保存する
//   （動的読み込みの仕様を守るため）。一度使えばオフラインでも使える。
// - サーバー機能（/api/）は保存せず、オフラインでは失敗させる。溜めて送信はしない（210.A）。
//   オフラインであることは画面側（+layout）で表示する。
import { build, files, version } from '$service-worker';

const CACHE = `bvth-cache-${version}`;
const RUNTIME_CACHE = `bvth-runtime-${version}`;

// 事前保存対象: ビルド成果物（ffmpeg.wasm本体を除く）と静的ファイル（サンプル動画を除く）。
const PRECACHE = [
	...build.filter((path) => !path.endsWith('.wasm')),
	...files.filter((path) => !path.startsWith('/samples/'))
];

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE);
			await cache.addAll(PRECACHE);
			// オフライン起動用にトップページ（エンコード画面）も保存する。
			try {
				const res = await fetch('/');
				if (res.ok) await cache.put('/', res.clone());
			} catch {
				// 取得できなくてもアプリ本体の保存は続ける。
			}
			await sw.skipWaiting();
		})()
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			// 古い版のキャッシュは消す。
			for (const key of await caches.keys()) {
				if (key !== CACHE && key !== RUNTIME_CACHE) await caches.delete(key);
			}
			await sw.clients.claim();
		})()
	);
});

sw.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	if (url.origin !== sw.location.origin) return;
	// 210.A: サーバー機能はキャッシュしない。オフラインではそのまま失敗し、画面で知らせる。
	if (url.pathname.startsWith('/api/')) return;

	// ページ遷移: オンラインでは最新を取り、オフラインでは保存済みページ／トップを出す（209.B）。
	if (request.mode === 'navigate') {
		event.respondWith(
			(async () => {
				try {
					const res = await fetch(request);
					const cache = await caches.open(CACHE);
					if (res.ok) await cache.put(request, res.clone());
					return res;
				} catch {
					const cache = await caches.open(CACHE);
					return (await cache.match(request)) ?? (await cache.match('/')) ?? Response.error();
				}
			})()
		);
		return;
	}

	// 静的アセット（immutableなビルド成果物・アイコン・サンプル・ffmpeg.wasm）:
	// 保存済みがあればそれを使い、無ければ取得して保存する。
	event.respondWith(
		(async () => {
			const cached = await caches.match(request);
			if (cached) return cached;
			const res = await fetch(request);
			if (res.ok) {
				const cache = await caches.open(RUNTIME_CACHE);
				await cache.put(request, res.clone());
			}
			return res;
		})()
	);
});
