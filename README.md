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

### AIの使い方

- クラウドAI: 設定画面（`/settings`）で利用者自身のOpenRouter APIキーを入力します。
  モデルは自由に検索・選択でき、選ばなくても既定モデル（`openrouter/auto`）で使えます。
  APIキーが未入力のときはクラウドAIは使えないと表示し、自動では切り替えません。
  キーは初期状態ではメモリのみ保持し、希望した場合だけパスフレーズで暗号化してブラウザに保存できます
  （PBKDF2 + AES-GCM。サーバー・DB・ログには保存しません）。
- ローカルAI: WebGPU上のWebLLM（版は固定、手動更新）で動きます。PCのメモリとGPUの有無で
  軽量（Qwen3-1.7B）／標準（Qwen3-4B）を使い分けます。いずれもApache-2.0で日本語に対応します。
  初回ダウンロード時に容量を表示して許可後に取得し、ブラウザに保存して再利用します。
  ダウンロードはキャンセルでき、再試行は続きから再開します。
- AI設定提案はボタンで理由付き3件を出し、確認してから反映します（元の設定に戻せます）。
  エンコード失敗時は「AIに尋ねますか」と確認し、診断ボタンでも尋ねられます。
  非対応プリセットの互換変換候補はAIで生成し、確認後のみ適用します。
  クラウドAIへは送信のたびに、ローカルAIは初回のみ、送信内容を表示して確認します。
  動画本体・ファイル名・ローカルパス・APIキーは送りません。
- 日本語が下手なモデルには双方向翻訳を噛ませます。判定は推奨のみで、モデルごとに変更できます。
- ヘルプ（`/help`）は静的ヘルプ＋AIチャットです。APIキー未入力時（ローカルモデルも未保存時）は
  静的ヘルプだけを出し、AI欄は出しません。問い合わせは公開のGitHub Issueで、
  画面・ブラウザ情報を自動で付けます。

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

| 変数 | 用途 | 未設定時の挙動 |
| --- | --- | --- |
| `DATABASE_URL` | Neon PostgreSQL（プリセット投稿・一覧・詳細、レート制限記録） | 共有APIは 503 `database_not_configured`。ブラウザ内エンコードは利用可 |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile（ゲスト投稿のみ検証） | ゲスト投稿を 503 `turnstile_unavailable` で一時停止（無条件に無効化しない）。認証済み投稿は対象外 |
| `OPENROUTER_CLIENT_ID` / `OPENROUTER_CLIENT_SECRET` | OpenRouter OAuth 2.0 + PKCE（`/api/auth/openrouter/callback`、HttpOnly Cookie セッション） | ログイン開始/コールバックは 503 `oauth_not_configured`。ゲスト投稿の導線は維持 |
| `ADMIN_OPENROUTER_USER_ID` | 単一管理者の OpenRouter ユーザーIDとのサーバー照合 | 管理者削除を 403 `admin_disabled` で無効化 |

`/api/features` は上記の設定フラグと公開サイトキー・制限値だけを返します（シークレットは返しません）。
ゲスト投稿のレート制限は 1時間10件、認証済みは 1時間30件で、`post_rate_limits` にハッシュ化した識別子と共に記録します。
投稿JSONは64KBが上限です。OAuthで得たAPIキーはDBに保存せず、暗号化したHttpOnly Cookieにだけ保持します。

環境変数の実値は Vercel 側で管理します（881.A）。コードやログに秘密情報を書かないでください。

## 現在の段階（段階2: AI全般まで）

- SvelteKit 化（旧 Express + EJS は削除・移行済み。79.A）
- 画面の骨格: `/`（エンコード）、`/presets`、`/presets/[id]`、`/presets/favorites`、`/presets/mine`、`/settings`、`/help`、`/admin`
- エンコード画面の基本動作: Mediabunny で demux/mux し、DedicatedWorker 内で WebCodecs エンコード
- 共有プリセット: Neon 接続時の投稿・一覧（人気順/新着順・検索・コーデック絞り込み・ページング）・詳細を実装済み。
- OpenRouter OAuth 2.0 + PKCE（コールバック `/api/auth/openrouter/callback`、HttpOnly Cookie セッション）、
  Cloudflare Turnstile（ゲスト投稿のみ）、DB記録のレート制限（ゲスト10件/時・認証済み30件/時、識別子はハッシュ化）、
  単一管理者ID照合を実装済み。いずれも未設定時は安全に無効化/一時停止します。
- お気に入り（グループ単位・100件まで・`/api/presets/favorites`。ログイン時はブラウザ+サーバー双方、
  ゲストはブラウザのみで、両者は合わせません）、いいね（グループ単位・取消可・ゲスト可・自分の投稿には不可・
  サーバーのみ保存・`/api/presets/likes`、人気順は編集由来を除く投稿回数+いいね数）、
  自分の投稿一覧（`/presets/mine`）と編集・削除（投稿日から30日後の日の終わり（日本時間）まで。
  編集すると元の投稿は消えて編集後だけ残り、元のURLは最新の編集後へ飛びます。削除は物理削除）、
  管理者ページ（`/admin`、非管理者は404。個別投稿のみ、確認2回+タイトル入力、削除ログは90日保持）を実装済み。
- AI全般（段階2）: クラウドAI（OpenRouter、利用者自身のAPIキー、モデル検索・選択、既定モデル）、
  AI設定提案（ボタンで3件＋理由、確認後適用、元に戻せる、不正JSONの修正依頼）、
  エンコード失敗・投稿エラーのAI診断／解説、互換変換候補生成（AI必須・確認後適用）、
  認証情報の暗号化保存（#12、オプトイン、パスフレーズ復号はブラウザ再オープン時のみ）、
  ローカルAI（WebLLM、軽量Qwen3-1.7B／標準Qwen3-4B、自動判定、ダウンロードのキャンセル・再開・削除、
  エンコード開始時のアンロード）、ヘルプAIチャット、日本語が下手なモデルへの双方向翻訳を実装済み。
- アカウント削除などは次段階以降です。
- PWA の最小構成（manifest / service worker / Material Symbols アイコン）を含みます。アイコンは Google Icons（Material Symbols）のみを使います。

## ライセンス

MIT License（`LICENSE` を参照）
