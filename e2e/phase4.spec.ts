import { expect, test } from '@playwright/test';

test('PWA manifestとアイコン全サイズが配信される', async ({ request }) => {
	const res = await request.get('/manifest.webmanifest');
	expect(res.status()).toBe(200);
	const manifest = await res.json();
	expect(manifest.name).toBe('Browser Video Transcoding Hub');
	expect(manifest.display).toBe('standalone');
	const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
	for (const s of ['72x72', '96x96', '128x128', '144x144', '152x152', '192x192', '384x384', '512x512']) {
		expect(sizes).toContain(s);
	}
	expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
	for (const icon of manifest.icons as Array<{ src: string; type: string }>) {
		const r = await request.get(icon.src);
		expect(r.status(), icon.src).toBe(200);
	}
	const apple = await request.get('/icons/apple-touch-icon.png');
	expect(apple.status()).toBe(200);
});

test('トップページにファビコン（ホーム画面アイコンと共通）とmanifestが入る', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
	await expect(page.locator('link[rel="icon"][href$="/icons/icon-192.png"]')).toHaveCount(1);
	await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
});

test('未ログインではアカウント削除できず、設定ページでゲスト対象外と出る', async ({ page, request }) => {
	const res = await request.post('/api/auth/openrouter/delete-account', { data: { confirm: true } });
	expect(res.status()).toBe(401);
	expect((await res.json()).error?.code).toBe('auth_required');

	await page.goto('/settings');
	await expect(page.getByRole('heading', { name: /アカウント/ })).toBeVisible();
	await expect(page.getByText('ゲストはアカウント削除の対象外です')).toBeVisible();
});

test('管理者でないと容量APIは404（存在を明かさない）', async ({ request }) => {
	const res = await request.get('/api/admin/capacity');
	expect(res.status()).toBe(404);
});

test('プリセット一覧に実測値の絞り込みがある', async ({ page }) => {
	await page.goto('/presets');
	await expect(page.getByLabel(/実測値/)).toBeVisible();
});

test('オフラインでもエンコード画面が開く（service worker）', async ({ page, context }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: '動画をエンコードする' })).toBeVisible();
	// service workerが有効化されるまで待つ
	await page.evaluate(async () => {
		const reg = await navigator.serviceWorker.ready;
		if (!reg.active) {
			await new Promise<void>((resolve) => {
				const sw = reg.installing ?? reg.waiting;
				if (!sw) return resolve();
				sw.addEventListener('statechange', () => {
					if (sw.state === 'activated') resolve();
				});
			});
		}
	});
	await context.setOffline(true);
	try {
		await page.reload();
		await expect(page.getByRole('heading', { name: '動画をエンコードする' })).toBeVisible();
		await expect(page.getByText(/オフラインです/)).toBeVisible();
	} finally {
		await context.setOffline(false);
	}
});

test('896/898/901: 設定ページにAV1扱いがあり、下書き入口は再読み込み後も使え、ライセンス全文へリンクする', async ({ page }) => {
	await page.goto('/settings');
	await expect(page.getByText('ffmpeg経路でAV1が出力できないとき')).toBeVisible();
	await expect(page.getByLabel(/自動で切り替える/)).toBeChecked();
	await page.getByLabel(/エラーで知らせる/).check();
	await page.reload();
	await expect(page.getByLabel(/エラーで知らせる/)).toBeChecked();

	await page.goto('/');
	await page.reload();
	await page.getByRole('button', { name: /投稿画面・下書き一覧/ }).click();
	await expect(page.getByRole('heading', { name: /投稿画面/ })).toBeVisible();
	await expect(page.getByText('下書きはありません。')).toBeVisible();

	await page.goto('/help');
	await expect(page.getByRole('link', { name: /ライセンス全文/ })).toBeVisible();
});
