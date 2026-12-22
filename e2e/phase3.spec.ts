import { expect, test } from '@playwright/test';
import path from 'node:path';

test('隔離APIは非管理者に404を返す', async ({ request }) => {
	const list = await request.get('/api/admin/quarantine');
	expect(list.status()).toBe(404);
	const restore = await request.post('/api/admin/quarantine/00000000-0000-4000-8000-000000000001');
	expect(restore.status()).toBe(404);
	const del = await request.delete('/api/admin/quarantine/00000000-0000-4000-8000-000000000001');
	expect(del.status()).toBe(404);
});

test('試用サンプル動画をキューに入れられ、投稿不可と表示される', async ({ page }) => {
	await page.goto('/');
	const input = page.locator('label:has-text("ファイルを選ぶ") input[type="file"]');
	await input.setInputFiles(path.join(process.cwd(), 'e2e/fixtures/long.webm'));
	await expect(page.getByText('long.webm').first()).toBeVisible({ timeout: 30_000 });
	await expect(page.getByText(/CC0の自然映像/).first()).toBeVisible();
});

test('対応確認テストはボタンで実行され、対応可否と理由を出す', async ({ page }) => {
	test.setTimeout(180_000);
	page.on('dialog', (dialog) => void dialog.accept());
	await page.goto('/');
	await page.getByRole('button', { name: '対応確認テストを実行する' }).click();
	await expect(page.getByText(/対応確認テスト結果: 対応(しています|していません)/)).toBeVisible({ timeout: 150_000 });
});

test('Mediabunny対応外の入力は警告・承諾のうえffmpeg.wasmで処理される', async ({ page }) => {
	test.setTimeout(240_000);
	let dialogMessage = '';
	page.on('dialog', (dialog) => {
		dialogMessage = dialog.message();
		void dialog.accept();
	});
	await page.goto('/');
	const input = page.locator('label:has-text("ファイルを選ぶ") input[type="file"]');
	await input.setInputFiles(path.join(process.cwd(), 'e2e/fixtures/sample.avi'));
	await expect(page.getByText('ffmpeg.wasm経路').first()).toBeVisible({ timeout: 30_000 });
	await page.getByRole('button', { name: 'エンコードを開始する' }).click();
	await expect(page.getByRole('heading', { name: 'エンコード結果' })).toBeVisible({ timeout: 180_000 });
	expect(dialogMessage).toContain('ffmpeg.wasm');
	expect(dialogMessage).toContain('遅く');
	await expect(page.getByText(/ffmpeg\.wasmで処理しました/).first()).toBeVisible();
});

test('投稿画面で下書きを保存・開く・削除でき、確認画面を挟む', async ({ page }) => {
	test.setTimeout(180_000);
	await page.goto('/');
	// ブラウザ内で小さなテスト動画を生成（MediaRecorder -> webm）
	const payload = await page.evaluate(async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 160;
		canvas.height = 120;
		const ctx = canvas.getContext('2d')!;
		const stream = canvas.captureStream(15);
		const chunks: BlobPart[] = [];
		const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : 'video/webm';
		const rec = new MediaRecorder(stream, { mimeType: mime });
		rec.ondataavailable = (e) => {
			if (e.data.size) chunks.push(e.data);
		};
		rec.start(100);
		let frame = 0;
		const draw = () => {
			ctx.fillStyle = `rgb(${(frame * 10) % 255}, 80, 120)`;
			ctx.fillRect(0, 0, 160, 120);
			frame++;
			if (frame < 30) requestAnimationFrame(draw);
		};
		draw();
		await new Promise((r) => setTimeout(r, 1000));
		await new Promise<void>((r) => {
			rec.onstop = () => r();
			rec.stop();
		});
		const blob = new Blob(chunks, { type: 'video/webm' });
		return { bytes: Array.from(new Uint8Array(await blob.arrayBuffer())), name: 'draft-test.webm', type: 'video/webm' };
	});
	const input = page.locator('label:has-text("ファイルを選ぶ") input[type="file"]');
	await input.setInputFiles({ name: payload.name, mimeType: payload.type, buffer: Buffer.from(payload.bytes) });
	await expect(page.getByText('draft-test.webm')).toBeVisible({ timeout: 15_000 });
	await page.getByLabel('映像コーデック').selectOption('vp8');
	await page.getByLabel('音声コーデック').selectOption('opus');
	await page.getByLabel('出力容器（コーデックから自動で決まります。変更できます）').selectOption('webm');
	await page.getByRole('button', { name: 'エンコードを開始する' }).click();
	await expect(page.getByRole('heading', { name: 'エンコード結果' })).toBeVisible({ timeout: 90_000 });
	await expect(page.getByText(/30分で消えます/).first()).toBeVisible();

	// 投稿画面を開いて下書き保存
	await page.getByRole('button', { name: 'この設定で投稿する' }).click();
	await expect(page.getByRole('heading', { name: '投稿画面' })).toBeVisible();
	await page.getByLabel(/投稿タイトル/).fill('E2E下書きタイトル');
	await page.getByRole('button', { name: '下書きに保存する' }).click();
	await expect(page.getByText('下書きに保存しました。')).toBeVisible();
	await expect(page.getByText('E2E下書きタイトル').first()).toBeVisible();

	// 確認画面を挟む（293.A/240.A）
	await page.getByRole('button', { name: '確認画面へ進む' }).click();
	await expect(page.getByRole('heading', { name: '投稿前の確認' })).toBeVisible();
	await page.getByRole('button', { name: '戻って直す' }).click();

	// 下書きを開き直して削除する
	await page.getByLabel(/投稿タイトル/).fill('書き換え');
	await page.getByRole('button', { name: '開く' }).first().click();
	await expect(page.getByLabel(/投稿タイトル/)).toHaveValue('E2E下書きタイトル');
	await page.getByRole('button', { name: '削除', exact: true }).first().click();
	await expect(page.getByText('下書きを削除しました。')).toBeVisible();
});

test('一時停止・再開・手動スキップができる', async ({ page }) => {
	test.setTimeout(180_000);
	await page.goto('/');
	const input = page.locator('label:has-text("ファイルを選ぶ") input[type="file"]');
	await input.setInputFiles(path.join(process.cwd(), 'e2e/fixtures/long.webm'));
	await expect(page.getByText('long.webm').first()).toBeVisible({ timeout: 30_000 });
	// ソフトウェアVP9は時間がかかるため、処理中の操作を確認できる
	await page.getByLabel('映像コーデック').selectOption('vp9');
	// 出力を大きくして処理時間を確保し、処理中の操作を確実に確認できるようにする
	await page.getByLabel('元のまま').uncheck();
	await page.getByLabel(/幅/).fill('2560');
	await page.getByLabel(/幅/).dispatchEvent('change');
	await page.getByRole('button', { name: 'エンコードを開始する' }).click();
	const pauseButton = page.getByRole('button', { name: '一時停止する' });
	await expect(pauseButton).toBeVisible({ timeout: 30_000 });
	await pauseButton.click();
	await expect(page.getByRole('button', { name: '再開する' })).toBeVisible();
	await expect(page.getByText(/一時停止中/)).toBeVisible();
	await page.getByRole('button', { name: '再開する' }).click();
	await expect(page.getByRole('button', { name: '一時停止する' })).toBeVisible();
	await page.getByRole('button', { name: 'このファイルをスキップする' }).click();
	await expect(page.getByText(/手動でスキップしました/).first()).toBeVisible({ timeout: 30_000 });
});
