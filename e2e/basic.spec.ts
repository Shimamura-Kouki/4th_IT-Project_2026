import { expect, test } from '@playwright/test';

test('トップページが表示され主要導線がある', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: '動画をエンコードする' })).toBeVisible();
	const presetsLink = page.getByRole('link', { name: 'プリセット一覧' }).first();
	if (!(await presetsLink.isVisible())) {
		await page.getByRole('button', { name: 'メニューを開閉' }).click();
	}
	await expect(presetsLink).toBeVisible();
	await expect(page.getByRole('button', { name: 'エンコードを開始する' })).toBeDisabled();
});

test('プリセット一覧ページが表示される', async ({ page }) => {
	await page.goto('/presets');
	await expect(page.getByRole('heading', { name: '公開プリセット' })).toBeVisible();
	await expect(page.getByRole('button', { name: '検索する' })).toBeVisible();
});

test('未設定時 /api/presets は 503 と error 形式を返す', async ({ request }) => {
	const res = await request.get('/api/presets');
	expect(res.status()).toBe(503);
	const body = await res.json();
	expect(body.error?.code).toBe('database_not_configured');
	expect(typeof body.error?.message).toBe('string');
});

test('未設定時 投稿・詳細API も 503 と error 形式を返す', async ({ request }) => {
	const post = await request.post('/api/presets', { data: { settings: {} } });
	expect(post.status()).toBe(503);
	const postBody = await post.json();
	expect(postBody.error?.code).toBe('database_not_configured');
	const detail = await request.get('/api/presets/00000000-0000-4000-8000-000000000001');
	expect(detail.status()).toBe(503);
	const detailBody = await detail.json();
	expect(detailBody.error?.code).toBe('database_not_configured');
});

test('未設定時の認証・Bot対策・管理者削除は安全に無効化される', async ({ request }) => {
	const featuresRes = await request.get('/api/features');
	expect(featuresRes.status()).toBe(200);
	const features = await featuresRes.json();
	expect(features.database).toBe(false);
	expect(features.oauth).toBe(false);
	expect(features.turnstile).toBe(false);
	expect(features.admin).toBe(false);
	expect(features.limits).toEqual({ guest: 10, authenticated: 30 });
	expect(features.turnstileSiteKey).toBeNull();
	expect(JSON.stringify(features)).not.toMatch(/secret|password|api[_-]?key/i);

	const login = await request.get('/api/auth/openrouter/login');
	expect(login.status()).toBe(503);
	expect((await login.json()).error?.code).toBe('oauth_not_configured');
	const callback = await request.get('/api/auth/openrouter/callback?code=fake&state=fake');
	expect(callback.status()).toBe(503);
	expect((await callback.json()).error?.code).toBe('oauth_not_configured');

	const session = await request.get('/api/auth/openrouter/session');
	expect(session.status()).toBe(200);
	const sessionBody = await session.json();
	expect(sessionBody.authenticated).toBe(false);
	expect(sessionBody.user).toBeNull();
	expect(sessionBody.admin).toBe(false);

	const logout = await request.post('/api/auth/openrouter/logout');
	expect(logout.status()).toBe(200);
	expect((await logout.json()).ok).toBe(true);

	const del = await request.delete('/api/admin/presets/00000000-0000-4000-8000-000000000001');
	expect(del.status()).toBe(403);
	expect((await del.json()).error?.code).toBe('admin_disabled');
});

test('未設定時は共通メニューにゲスト投稿と表示され、落ちない', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('button', { name: 'メニューを開閉' }).click();
	await expect(page.getByText('ゲスト投稿（OpenRouter認証は未設定）')).toBeVisible();
	await expect(page.getByRole('heading', { name: '動画をエンコードする' })).toBeVisible();
});

test('通しエンコード: 動画を選んでエンコードし結果が出る', async ({ page }) => {
	test.setTimeout(120_000);
	await page.goto('/');
	// ブラウザ内で小さなテスト動画を生成（MediaRecorder -> webm）
	const payload = await page.evaluate(async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 160;
		canvas.height = 120;
		const ctx = canvas.getContext('2d')!;
		const stream = canvas.captureStream(15);
		const audioCtx = new AudioContext();
		const osc = audioCtx.createOscillator();
		const dst = audioCtx.createMediaStreamDestination();
		osc.connect(dst);
		osc.start();
		stream.addTrack(dst.stream.getAudioTracks()[0]);
		const chunks: BlobPart[] = [];
		const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus') ? 'video/webm;codecs=vp8,opus' : 'video/webm';
		const rec = new MediaRecorder(stream, { mimeType: mime });
		rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
		rec.start(100);
		let frame = 0;
		const draw = () => {
			ctx.fillStyle = `rgb(${(frame * 10) % 255}, 80, 120)`;
			ctx.fillRect(0, 0, 160, 120);
			ctx.fillStyle = 'white';
			ctx.fillRect((frame * 3) % 140, 20, 20, 20);
			frame++;
			if (frame < 30) requestAnimationFrame(draw);
		};
		draw();
		await new Promise((r) => setTimeout(r, 1200));
		await new Promise<void>((r) => { rec.onstop = () => r(); rec.stop(); });
		osc.stop();
		await audioCtx.close();
		const blob = new Blob(chunks, { type: 'video/webm' });
		const buf = await blob.arrayBuffer();
		return { bytes: Array.from(new Uint8Array(buf)), name: 'sample.webm', type: 'video/webm' };
	});

	const input = page.locator('label:has-text("ファイルを選ぶ") input[type="file"]');
	await input.setInputFiles({ name: payload.name, mimeType: payload.type, buffer: Buffer.from(payload.bytes) });
	await expect(page.getByText('sample.webm')).toBeVisible({ timeout: 15_000 });

	// ヘッドレス環境で通りやすい構成を選ぶ（既定H.264が使えない環境でもVP8+WebMなら通ることが多い）
	await page.getByLabel('映像コーデック').selectOption('vp8');
	await page.getByLabel('音声コーデック').selectOption('opus');
	await page.getByLabel('出力容器（コーデックから自動で決まります。変更できます）').selectOption('webm');

	await page.getByRole('button', { name: 'エンコードを開始する' }).click();
	// 結果が出るまで待つ（ソフトウェアフォールバック含めて時間がかかる場合がある）
	await expect(page.getByRole('heading', { name: 'エンコード結果' })).toBeVisible({ timeout: 90_000 });
	await expect(page.getByRole('link', { name: 'ダウンロードする' }).first()).toBeVisible();
});

test('未設定時 お気に入り・いいね・自分の投稿APIは503、管理者APIは404/403で安全に無効化される', async ({ request }) => {
	const fav = await request.get('/api/presets/favorites');
	expect(fav.status()).toBe(503);
	expect((await fav.json()).error?.code).toBe('database_not_configured');
	const favPost = await request.post('/api/presets/favorites', { data: { fingerprint: 'a'.repeat(64) } });
	expect(favPost.status()).toBe(503);

	const likes = await request.get('/api/presets/likes');
	expect(likes.status()).toBe(503);
	expect((await likes.json()).error?.code).toBe('database_not_configured');
	const likePost = await request.post('/api/presets/likes', {
		headers: { 'x-guest-id': 'e2e-guest-id-12345678' },
		data: { fingerprint: 'a'.repeat(64) }
	});
	expect(likePost.status()).toBe(503);

	const mine = await request.get('/api/presets/mine');
	expect(mine.status()).toBe(503);
	expect((await mine.json()).error?.code).toBe('database_not_configured');

	const edit = await request.put('/api/presets/00000000-0000-4000-8000-000000000001', { data: { settings: {} } });
	expect(edit.status()).toBe(503);
	const delOwn = await request.delete('/api/presets/00000000-0000-4000-8000-000000000001');
	expect(delOwn.status()).toBe(503);

	// 431.A: 非管理者の /admin は404。管理者APIも存在を明かさない。
	const adminPage = await request.get('/admin');
	expect(adminPage.status()).toBe(404);
	const adminList = await request.get('/api/admin/presets');
	expect(adminList.status()).toBe(404);
	const logs = await request.get('/api/admin/deletion-logs');
	expect(logs.status()).toBe(404);
});

test('お気に入りページはゲストでもブラウザ分を表示・取り消しできる', async ({ page }) => {
	await page.addInitScript(() => {
		localStorage.setItem('bvth-favorites', JSON.stringify([{
			fingerprint: 'a'.repeat(64),
			representativeId: '00000000-0000-4000-8000-000000000001',
			title: 'E2Eお気に入り',
			videoCodec: 'avc',
			audioCodec: 'aac',
			container: 'mp4',
			settings: { version: 1, name: '', videoCodec: 'avc', container: 'mp4', audioCodec: 'aac', bitrateMode: 'quantizer', quantizer: 28, bitrateKbps: 5000, audioBitrateKbps: 128, width: null, height: null, framerate: null },
			addedAt: '2026-12-15T00:00:00.000Z'
		}]));
	});
	await page.goto('/presets/favorites');
	await expect(page.getByRole('heading', { name: 'お気に入り', exact: true })).toBeVisible();
	await expect(page.getByText('E2Eお気に入り')).toBeVisible();
	await expect(page.getByText('ブラウザ分（1件）')).toBeVisible();
	// ゲストにサーバー分・ログイン案内は出さない（180/409.B）。
	await expect(page.getByRole('heading', { name: /サーバー分/ })).toHaveCount(0);
	await page.getByRole('button', { name: 'お気に入りから外す' }).click();
	await expect(page.getByText('ブラウザ分のお気に入りから外しました。')).toBeVisible();
	await expect(page.getByText('E2Eお気に入り')).toHaveCount(0);
});

test('自分の投稿ページはゲストにログインが必要と案内する', async ({ page }) => {
	await page.goto('/presets/mine');
	await expect(page.getByRole('heading', { name: '自分の投稿' })).toBeVisible();
	await expect(page.getByText('自分の投稿の確認には OpenRouter でのログインが必要です。ゲストは自分の投稿を編集・削除できません。')).toBeVisible();
});
