# Browser Video Transcoding Hub

ブラウザ内で動画をエンコードするアプリです。動画ファイルはブラウザから送信されません。
仕様の正本は GitHub Issue #1（食い違う場合は #1 を優先）です。

## 使い方

1. トップページで動画ファイルを選ぶ（ドラッグ＆ドロップ／貼り付け／ボタン）。
2. コーデック・容器・QPやビットレート・解像度・フレームレート・音声ビットレートを選ぶ。
3. 「エンコードを開始する」を押す。完了すると自動でダウンロードが始まり、再生プレビューも出ます。

- 映像コーデック: H.264 / H.265 / VP8 / VP9 / AV1。容器はコーデックから自動で決まり、変更できます。
- 既定: H.264 + AAC の MP4、quantizer（QP）28。H.265 は QP32、VP9 / AV1 / VP8 は QP128（0〜255尺度）。
- quantizer が使えない環境では、同じコーデックの variable + ビットレートへ切り替えてお知らせします。
  ビットレート既定値は「画素数 × fps × コーデック係数」です（H.264=0.15、H.265=0.10、VP9=0.10、AV1=0.085、VP8=0.13、その他=0.15）。
- 音声は常に再エンコードし、48kHz に統一します。AAC が使えない環境では Opus に切り替えます。
- エンコードは DedicatedWorker で実行します。AIが未接続でも手動でエンコードできます。

## 開発手順

Node.js の版は `.nvmrc`（22）に固定しています。Vercel の Function runtime は `nodejs22.x` に揃えています。npm で統一します（524.A）。

```sh
npm ci        # 初回のみ（package-lock.json から復元）
npm run dev   # 開発サーバー
npm run build # ビルド確認
npm test      # 単体テスト（ビットレート式・QP既定値など）
npm run check # 型チェック
```

共有PCなどでは、グローバル設定を変更せず、このリポジトリの中だけで作業してください。
npm のキャッシュをリポジトリ内に置く例（PowerShell）:

```powershell
$env:npm_config_cache = "$PWD\.npm-cache"
npm ci
```

## 環境変数

すべて未設定でも起動します。未設定の間、共有プリセット等のサーバー機能は
`{ "error": { "code": "...", "message": "..." } }` 形式の 503 を返し、エンコード画面は使えます。

| 変数 | 用途 |
| --- | --- |
| `DATABASE_URL` | Neon PostgreSQL（次段階で使用） |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile（次段階） |
| `OPENROUTER_CLIENT_ID` / `OPENROUTER_CLIENT_SECRET` | OpenRouter OAuth（次段階） |
| `ADMIN_OPENROUTER_USER_ID` | 単一管理者の OpenRouter ユーザーID（未設定時は管理者機能を無効化） |

環境変数の実値は Vercel 側で管理します（881.A）。コードやログに秘密情報を書かないでください。

## 現在の段階（第一段階）

- SvelteKit 化（旧 Express + EJS は削除・移行済み。79.A）
- 画面の骨格: `/`（エンコード）、`/presets`、`/presets/[id]`、`/presets/favorites`、`/presets/mine`、`/settings`、`/help`、`/admin`
- エンコード画面の基本動作: Mediabunny で demux/mux し、DedicatedWorker 内で WebCodecs エンコード
- プリセット投稿・一覧・検索・お気に入り・いいね、OpenRouter OAuth、Turnstile、レート制限、管理者削除、AI提案は次段階以降です。
  第一段階では画面と型、環境変数未設定時のフォールバックのみ用意しています。
- PWA の最小構成（manifest / service worker / Material Symbols アイコン）を含みます。アイコンは Google Icons（Material Symbols）のみを使います。

## ライセンス

MIT License（`LICENSE` を参照）
