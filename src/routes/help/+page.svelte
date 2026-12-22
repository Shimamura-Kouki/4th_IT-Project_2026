<script lang="ts">
  import { onMount } from 'svelte';
  import { contactIssueUrl, type ChatMessage } from '$lib/ai';
  import { aiState, currentModelId, initAiState, runAi, translationEnabled } from '$lib/aiStore.svelte';
  import { detectDevice, refreshLocalCache } from '$lib/localAi';
  import AiStatus from '$lib/AiStatus.svelte';

  let q = $state('');
  // 885.A: ヘルプ静的文は実装時に書く。455.A: 静的ヘルプを先に出し、AIは後にする。
  const sections = [
    { id: 'encode', title: 'エンコードのしかた', link: '/', linkLabel: 'エンコード画面へ',
      body: 'トップページで動画ファイルを選ぶ（ドラッグ＆ドロップ／貼り付け／ボタン）と、解像度や長さが表示されます。コーデック・容器・QPやビットレート・解像度・フレームレート・音声ビットレートを選んで「エンコードを開始する」を押してください。完了すると自動でダウンロードが始まり、再生プレビューも出ます。複数ファイルは1件ずつ順番に処理します。動画本体はブラウザから送信されません。' },
    { id: 'codecs', title: 'コーデックと容器', link: '/', linkLabel: 'エンコード画面へ',
      body: '映像は H.264 / H.265 / VP8 / VP9 / AV1 に対応します。容器はコーデックから自動で決まり（H.264/H.265はMP4、VP8/VP9/AV1はWebMが既定）、使用できる容器へ変更できます。既定は H.264＋AAC のMP4で、再生互換が最も高い組み合わせです。AACがエンコードできない環境ではOpusに切り替えてお知らせします。音声は常に再エンコードし、48kHzに統一します。' },
    { id: 'qp', title: 'QPとビットレート', link: '/', linkLabel: 'エンコード画面へ',
      body: '既定のレート制御は quantizer（QP）で、品質を固定します。既定QPは H.264=28、H.265=32、VP9/AV1/VP8=128（0〜255尺度）です。quantizerが使えない環境では、同じコーデックの variable＋ビットレートへ切り替えてお知らせします。そのビットレート既定値は「画素数 × フレームレート × コーデック係数」で決まります。容量を小さくしたいときはQPを大きく、画質を上げたいときはQPを小さくしてください。' },
    { id: 'ai', title: 'AI提案・診断', link: '/settings', linkLabel: '設定画面へ',
      body: 'エンコード画面の「AIに設定を提案してもらう」ボタンで、理由付きの提案を3件出します。選んだ提案は確認してから設定に反映し、元の設定に戻すこともできます。エンコードに失敗したときは「AIに尋ねますか」と確認し、承諾した場合や診断ボタンを押した場合だけAIに尋ねます。クラウドAIへ送る前に、毎回送信内容を表示して確認します。動画本体・ファイル名・ローカルパス・APIキーは送りません。AIが使えなくても手動でエンコードできます。' },
    { id: 'cloud-ai', title: 'クラウドAI（OpenRouter）', link: '/settings', linkLabel: '設定画面へ',
      body: 'クラウドAIは利用者自身のOpenRouter APIキーと利用枠で使います。設定画面でAPIキーを入力し、モデルは自由に検索・選択できます（選ばなくても既定モデルで使えます）。APIキーが未入力のときはクラウドAIは使えないと表示し、自動では切り替えません。キーは初期状態ではメモリのみ保持し、希望した場合だけパスフレーズで暗号化してブラウザに保存できます。サーバーやデータベースには保存しません。' },
    { id: 'local-ai', title: 'ローカルAI', link: '/settings', linkLabel: '設定画面へ',
      body: 'ローカルAIはWebGPUを使ってブラウザ内で動きます。PCのメモリとGPUの有無で軽量／標準モデルを自動判定し、判定できないときは軽量側を使います。初回ダウンロード時にモデル名と容量を表示し、許可後にだけ取得します。ダウンロードはキャンセルでき、再試行は続きから再開します。モデルはブラウザに保存して再利用し、設定画面から削除できます。エンコード開始時はGPUメモリ解放のためアンロードします。' },
    { id: 'presets', title: '共有プリセット', link: '/presets', linkLabel: 'プリセット一覧へ',
      body: 'エンコード設定は共有プリセットとして投稿できます。ゲストでも投稿でき、認証済み投稿とは区別して表示します。一覧は人気順／新着順で、検索やコーデック絞り込みができます。詳細の「この設定でエンコード」で設定を読み込めます。このブラウザで使えない設定は、AIで互換変換候補を生成し、確認後に適用できます。お気に入りと、いいねも使えます。' },
    { id: 'privacy', title: 'プライバシー', link: '/settings', linkLabel: '設定画面へ',
      body: '動画ファイルの解析・エンコード・出力はブラウザ内で完結し、動画本体・ファイル名・ローカルパスをサーバーやAIへ送信しません。APIキーやトークンはログに出さず、データベースにも保存しません。問い合わせ先は公開の場なので、APIキーや個人情報は書かないでください。' },
    { id: 'offline', title: 'オフライン時', link: '/', linkLabel: 'エンコード画面へ',
      body: 'オフラインでもブラウザ内エンコードと、ダウンロード済みのローカルAIは使えます。共有プリセット等のサーバー機能とクラウドAIは使えないと表示されます。投稿を溜めて後から送ることはしません。' },
    { id: 'glossary', title: '用語集', link: '/help', linkLabel: 'ヘルプ先頭へ',
      body: 'QP（quantizer）: 品質を固定するレート制御。数値が大きいほど容量は小さく、画質は下がります。コーデック: 映像・音声の圧縮方式（H.264など）。容器: MP4やWebMなどの入れ物形式。プリセット: 保存・共有できるエンコード設定。WebGPU: ブラウザからGPUを使う仕組みで、ローカルAIに使います。WebCodecs: ブラウザの動画エンコード機能です。' },
    { id: 'faq', title: 'よくある質問', link: '/help', linkLabel: 'ヘルプ先頭へ',
      body: 'Q. エンコードが失敗します。A. 失敗の知らせにあるAI解説ボタンで原因と対処を確認できます。コーデックをH.264に変えると通る場合があります。Q. AI提案が出ません。A. 設定画面でAPIキーを入力するか、ローカルAIモデルをダウンロードしてください。Q. 容量が大きくなりました。A. QPを大きくするか、解像度を下げてください。' }
  ];
  const filtered = $derived(q.trim() ? sections.filter((s) => (s.title + s.body).toLowerCase().includes(q.trim().toLowerCase())) : sections);

  // 894.A/910.A: キー入力済み（OAuthキー含む）またはローカルモデル保存済みのときだけヘルプAIを出す。未入力時は静的ヘルプのみ（202.B）。
  // 201.C: ローカルAIモデルが保存済みの場合もAI欄を出す。
  const localReady = $derived(aiState.localCached.light || aiState.localCached.standard || Boolean(aiState.localLoadedModelId));
  const showAi = $derived(aiState.hasApiKey || localReady);

  interface Turn { role: 'user' | 'assistant'; text: string; original?: string; translated?: boolean }
  let turns = $state<Turn[]>([]); // 456.A: 会話は開いている間だけ残す
  let question = $state('');
  let chatError = $state('');
  let asking = $state(false);
  let contactUrl = $state('https://github.com/Shimamura-Kouki/4th_IT-Project_2026/issues');

  onMount(async () => {
    await initAiState();
    await detectDevice().catch(() => {});
    // 894.A: ローカルモデル保存済みでもヘルプAIを出すため、プロバイダによらずキャッシュを確認する。
    await refreshLocalCache().catch(() => {});
    // 538.B: 問い合わせ時は画面やブラウザの情報を自動で付ける。
    contactUrl = contactIssueUrl({
      page: location.href,
      userAgent: navigator.userAgent,
      screen: `${screen.width}×${screen.height}（表示領域 ${innerWidth}×${innerHeight}）`,
      language: navigator.language,
      version: '0.1.0'
    });
  });

  async function ask() {
    const text = question.trim();
    if (!text || asking) return;
    asking = true; chatError = '';
    const history: ChatMessage[] = turns.map((t) => ({ role: t.role, content: t.text }));
    try {
      const r = await runAi({
        title: 'ヘルプAIへの送信確認',
        messages: [
          {
            role: 'system',
            content: `あなたは「Browser Video Transcoding Hub」のヘルプAIです。使い方の質問に日本語で答えてください。分からないときは分からないと答えてください（460.A）。
答えには関係するヘルプ本文へのリンクを [#セクションID] の形で付けてください（461.A）。
ヘルプ本文:
${sections.map((s) => `[#${s.id}] ${s.title}: ${s.body}`).join('\n')}`
          },
          ...history,
          { role: 'user', content: text }
        ]
      });
      turns = [...turns, { role: 'user', text }, { role: 'assistant', text: r.text, original: r.originalText, translated: r.translated }];
      question = '';
    } catch (e) {
      chatError = `${(e as Error).message} [${(e as { code?: string }).code ?? 'ai_failed'}]`;
    } finally { asking = false; }
  }

  /** [#id] をヘルプ本文へのリンクに変える（461.A）。 */
  function answerParts(text: string): { text: string; href?: string }[] {
    const parts: { text: string; href?: string }[] = [];
    const re = /\[#([a-z-]+)\]/g;
    let last = 0; let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (m.index > last) parts.push({ text: text.slice(last, m.index) });
      const sec = sections.find((s) => s.id === m![1]);
      parts.push(sec ? { text: `「${sec.title}」`, href: `#${sec.id}` } : { text: m[0] });
      last = m.index + m[0].length;
    }
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts;
  }
</script>

<svelte:head><title>ヘルプ | Browser Video Transcoding Hub</title></svelte:head>
<h1><span class="material-symbols-rounded">help</span> ヘルプ</h1>
<nav aria-label="目次"><ul>{#each sections as s}<li><a href={`#${s.id}`}>{s.title}</a></li>{/each}</ul></nav>
<label>ヘルプ内を検索 <input bind:value={q} /></label>
{#each filtered as s}
  <section id={s.id} class="panel"><h2>{s.title}</h2><p>{s.body}</p><p><a href={s.link}>{s.linkLabel}</a></p></section>
{/each}
{#if filtered.length === 0}<p>該当するヘルプはありません。</p>{/if}

{#if showAi}
  <section class="panel" aria-labelledby="help-ai-h">
    <h2 id="help-ai-h"><span class="material-symbols-rounded">smart_toy</span> ヘルプAIに質問する</h2>
    <AiStatus compact />
    <p class="hint">使い方の質問に答えます。会話はこの画面を開いている間だけ残ります。質問回数に上限はありません。</p>
    {#each turns as t}
      <div class="panel" style="margin:.5rem 0">
        <p style="margin:.2rem 0"><strong>{t.role === 'user' ? 'あなた' : 'ヘルプAI'}:</strong></p>
        {#if t.translated}<p class="hint">翻訳して表示しています。</p>{/if}
        <p style="white-space:pre-wrap;margin:.2rem 0">{#each answerParts(t.text) as part}{#if part.href}<a href={part.href}>{part.text}</a>{:else}{part.text}{/if}{/each}</p>
        {#if t.original}<details><summary>翻訳前の原文</summary><p style="white-space:pre-wrap">{t.original}</p></details>{/if}
      </div>
    {/each}
    {#if chatError}
      <p class="err" role="alert">{chatError}
        <button class="secondary" type="button" disabled={asking} onclick={() => void ask()}>再試行する</button></p>
    {/if}
    <label>質問
      <textarea bind:value={question} rows="3" style="width:100%" placeholder="使い方について質問してください"></textarea>
    </label>
    <p><button type="button" disabled={asking || !question.trim()} onclick={() => void ask()}>
      <span class="material-symbols-rounded">send</span> {asking ? 'AIが応答中です…' : '質問する'}</button></p>
    <p class="hint">使用中モデル: {currentModelId()}（翻訳: {translationEnabled(currentModelId()) ? 'する' : 'しない'}）</p>
  </section>
{/if}

<section class="panel" aria-labelledby="contact-h">
  <h2 id="contact-h">問い合わせ</h2>
  <p><a href="/licenses/ffmpeg-core-GPL-2.0.txt" target="_blank" rel="noreferrer">@ffmpeg/core ライセンス全文（GPL-2.0）</a></p>
  <p><a href={contactUrl} target="_blank" rel="noreferrer">問い合わせ（GitHub Issue）</a> ・ <a href="/">エンコード画面へ</a> ・ <a href="/presets">プリセット一覧へ</a></p>
  <p class="warn">問い合わせ先は公開の場です。APIキーや個人情報は書かないでください。画面やブラウザの情報（画面URL・ブラウザ・画面サイズ・言語・アプリの版）は自動で付きます。送信前にGitHubの画面で内容を確認できます。</p>
</section>
