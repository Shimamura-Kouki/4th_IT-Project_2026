import { expect, test, type Page } from '@playwright/test';

const proposalJson = JSON.stringify({
  proposals: [26, 28, 32].map((qp, i) => ({
    settings: {
      version: 1, name: '', videoCodec: 'avc', container: 'mp4', audioCodec: 'aac',
      bitrateMode: 'quantizer', quantizer: qp, bitrateKbps: 5000, audioBitrateKbps: 128,
      width: null, height: null, framerate: null
    },
    reason: `提案理由${i + 1}です。`
  }))
});

async function mockOpenRouter(page: Page) {
  await page.route('https://openrouter.ai/api/v1/models', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ data: [{ id: 'qwen/qwen3-32b', name: 'Qwen3 32B' }, { id: 'meta-llama/llama-3.1-8b-instruct', name: 'Llama 3.1 8B' }] })
    });
  });
  await page.route('https://openrouter.ai/api/v1/chat/completions', async (route) => {
    const body = route.request().postDataJSON() as { messages: { role: string; content: string }[] };
    const text = body.messages.map((m) => m.content).join('\n');
    const content = text.includes('ヘルプAI')
      ? 'エンコードはトップページから行えます [#encode]。'
      : text.includes('エラー解説') || text.includes('種別:')
        ? '原因はコーデック非対応の可能性が高いです。H.264へ変更してください。'
        : proposalJson;
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ choices: [{ message: { content } }] })
    });
  });
}

async function setApiKey(page: Page) {
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: /クラウドAI接続/ })).toBeVisible();
  await page.getByLabel('OpenRouter APIキー').fill('sk-or-e2e-test-9876');
  await page.getByRole('button', { name: 'APIキーを設定する' }).click();
  await expect(page.getByText(/接続中: APIキー ••••9876/)).toBeVisible();
}

test('APIキー未入力時はクラウドAI不可を明示し、ヘルプにAI欄を出さない', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByText(/APIキーが未入力のため、クラウドAIは使えません/)).toBeVisible();
  await expect(page.getByText(/軽量: Qwen3-1.7B/)).toBeVisible();
  await expect(page.getByText(/標準: Qwen3-4B/)).toBeVisible();
  await page.goto('/help');
  await expect(page.getByRole('heading', { name: /ヘルプ$/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /ヘルプAIに質問する/ })).toHaveCount(0);
  await expect(page.getByText(/問い合わせ先は公開の場です/).first()).toBeVisible();
  const contact = page.getByRole('link', { name: '問い合わせ（GitHub Issue）' }).first();
  await expect(contact).toHaveAttribute('href', /issues\/new\?title=/);
});

test('モデル一覧の検索・選択と翻訳推奨の上書きができる', async ({ page }) => {
  await mockOpenRouter(page);
  await setApiKey(page);
  await page.getByRole('button', { name: 'モデル一覧を取得する' }).click();
  await expect(page.getByText(/モデル一覧を2件取得しました/)).toBeVisible();
  await page.getByLabel('モデルを検索').fill('llama');
  await page.getByLabel('モデルを選ぶ').selectOption('meta-llama/llama-3.1-8b-instruct');
  await expect(page.getByText(/使用中モデル:/).first()).toContainText('meta-llama/llama-3.1-8b-instruct');
  // 日本語が下手なモデルは翻訳が推奨され、利用者が変更できる（662）
  const toggle = page.getByLabel(/双方向翻訳を噛ませる/);
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
});

test('暗号化保存はパスフレーズで復号でき、間違えるとエラーになる', async ({ page }) => {
  await page.goto('/settings');
  await page.getByLabel('OpenRouter APIキー').fill('sk-or-e2e-secret-4321');
  await page.getByLabel(/暗号化して保存する/).check();
  await page.getByLabel('パスフレーズ', { exact: true }).fill('e2e-passphrase');
  await page.getByRole('button', { name: 'APIキーを設定する' }).click();
  await expect(page.getByText(/暗号化してこのブラウザに保存しました/)).toBeVisible();
  const stored = await page.evaluate(() => localStorage.getItem('bvth-encrypted-credentials') ?? '');
  expect(stored).not.toContain('sk-or-e2e-secret-4321');
  // 接続解除後は復号が必要。違うパスフレーズはエラー（673.A）。
  await page.getByRole('button', { name: '接続を解除する' }).click();
  await expect(page.getByText(/暗号化保存された接続情報があります/)).toBeVisible();
  await page.getByLabel('パスフレーズ', { exact: true }).fill('wrong-passphrase');
  await page.getByRole('button', { name: 'パスフレーズで復号する' }).click();
  await expect(page.getByText(/復号に失敗しました/)).toBeVisible();
  await page.getByLabel('パスフレーズ', { exact: true }).fill('e2e-passphrase');
  await page.getByRole('button', { name: 'パスフレーズで復号する' }).click();
  await expect(page.getByText(/接続中: APIキー ••••4321/)).toBeVisible();
});

test('AI提案は送信確認後に3件出て、確認して反映・元に戻せる', async ({ page }) => {
  await mockOpenRouter(page);
  await setApiKey(page);
  await page.getByRole('button', { name: 'メニューを開閉' }).click();
  await page.getByRole('link', { name: 'エンコード', exact: true }).click();
  await expect(page.getByRole('heading', { name: /AI設定提案・診断/ })).toBeVisible();
  await page.getByRole('button', { name: /AIに設定を提案してもらう/ }).click();
  // 17.B: クラウドAIは送信のたびに内容を確認する
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('ファイル名・ローカルパス・APIキーは送りません');
  await page.getByRole('button', { name: 'この内容で送信する' }).click();
  await expect(page.getByText('提案理由1です。')).toBeVisible();
  await expect(page.getByText('提案理由3です。')).toBeVisible();
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'この提案を確認して反映する' }).first().click();
  await expect(page.getByText(/AI提案を設定に反映しました/)).toBeVisible();
  await page.getByRole('button', { name: '提案適用前の設定に戻す' }).click();
  await expect(page.getByText(/適用する前の設定に戻しました/)).toBeVisible();
});

test('ヘルプAIはキー入力後に使え、本文リンク付きで答える', async ({ page }) => {
  await mockOpenRouter(page);
  await setApiKey(page);
  await page.getByRole('button', { name: 'メニューを開閉' }).click();
  await page.getByRole('link', { name: /ヘルプ/ }).first().click();
  await expect(page.getByRole('heading', { name: /ヘルプAIに質問する/ })).toBeVisible();
  await page.getByLabel('質問', { exact: true }).fill('エンコードはどうやりますか？');
  await page.getByRole('button', { name: /質問する/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'この内容で送信する' }).click();
  await expect(page.getByText(/エンコードはトップページから行えます/)).toBeVisible();
  await expect(page.getByRole('link', { name: '「エンコードのしかた」' })).toBeVisible();
});
