<script lang="ts">
  import { onMount } from 'svelte';
  import { DEFAULT_CLOUD_MODEL, LOCAL_MODELS, WEBLLM_VERSION, maskSecret, recommendTier, recommendTranslation, type LocalTier } from '$lib/ai';
  import {
    aiState, aiUnavailableReason, currentModelId, deleteEncrypted, disconnectCloud, effectiveTier,
    fetchCloudModels, initAiState, saveEncrypted, setApiKey, setCloudModel, setLocalTierOverride,
    setProvider, setTranslationOverride, translationEnabled, unlockEncrypted, type CloudModel
  } from '$lib/aiStore.svelte';
  import { cancelLocalLoad, deleteLocalModel, detectDevice, detectPromptApi, loadLocalModel, refreshLocalCache, unloadLocalAi } from '$lib/localAi';
  import AiExplain from '$lib/AiExplain.svelte';
  import { loadAv1FfmpegErrorHandling, saveAv1FfmpegErrorHandling, type Av1FfmpegErrorHandling } from '$lib/av1Fallback';

  let msg = $state('');
  let errorMsg = $state('');
  let keyInput = $state('');
  let passphrase = $state('');
  let saveOptIn = $state(false);
  let models = $state<CloudModel[]>([]);
  let modelQuery = $state('');
  let manualModel = $state('');
  let loadingModels = $state(false);
  let promptApi = $state('');
  let localProgress = $state<{ progress: number; text: string } | null>(null);
  let localBusy = $state(false);
  // アカウント削除（587.B/605〜614.A）。入口は設定ページ（614.A）。
  let auth = $state<{ configured: boolean; authenticated: boolean; user: { name: string | null } | null }>({ configured: false, authenticated: false, user: null });
  let deleteStep = $state<0 | 1 | 2>(0);
  let deleteAck = $state(false);
  let deletingAccount = $state(false);
  let accountDeleted = $state('');
  let localError = $state('');
  // 896/905.B/908.A: ffmpeg経路でAV1出力がエラーになるときの扱い（既定は自動切替）。
  let av1Handling = $state<Av1FfmpegErrorHandling>('auto');

  const filteredModels = $derived(
    modelQuery.trim()
      ? models.filter((m) => (m.id + ' ' + m.name).toLowerCase().includes(modelQuery.trim().toLowerCase())).slice(0, 50)
      : models.slice(0, 50)
  );
  const tierRec = $derived(aiState.device ? recommendTier(aiState.device) : null);

  onMount(async () => {
    av1Handling = loadAv1FfmpegErrorHandling();
    await initAiState();
    manualModel = aiState.cloudModel;
    await detectDevice();
    promptApi = await detectPromptApi();
    await refreshLocalCache();
    try {
      const r = await fetch('/api/auth/openrouter/session');
      if (r.ok) auth = await r.json();
    } catch {}
  });

  async function deleteAccount() {
    if (deletingAccount || !deleteAck) return;
    deletingAccount = true; errorMsg = '';
    try {
      const r = await fetch('/api/auth/openrouter/delete-account', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true })
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? 'アカウントを削除できませんでした。'} [${b?.error?.code ?? r.status}]`);
      // 610.A 完了と出す。612.A ログアウト済み。613.A 同じアカウントで再び使える。
      accountDeleted = `アカウント削除が完了しました。自分の投稿${b.deleted?.posts ?? 0}件・サーバー分のお気に入り${b.deleted?.favorites ?? 0}件・いいね${b.deleted?.likes ?? 0}件を削除し、ログアウトしました。同じOpenRouterアカウントで再びログインして使うこともできます。`;
      auth = { ...auth, authenticated: false, user: null };
      deleteStep = 0; deleteAck = false;
    } catch (e) { showError(e); }
    finally { deletingAccount = false; }
  }

  function showError(e: unknown) {
    errorMsg = `${(e as Error).message} [${(e as { code?: string }).code ?? 'error'}]`;
  }

  async function applyKey() {
    errorMsg = ''; msg = '';
    if (!keyInput.trim()) { errorMsg = 'APIキーを入力してください。'; return; }
    setApiKey(keyInput);
    keyInput = '';
    msg = 'APIキーをメモリに保持しました（初期状態では永続保存しません）。';
    if (saveOptIn) {
      try {
        await saveEncrypted(passphrase);
        passphrase = '';
        msg = 'APIキーをパスフレーズで暗号化してこのブラウザに保存しました。次回ブラウザを開いたときに復号します。';
      } catch (e) { showError(e); }
    }
  }

  async function unlock() {
    errorMsg = ''; msg = '';
    try { await unlockEncrypted(passphrase); passphrase = ''; msg = '接続情報を復号しました。'; }
    catch (e) { showError(e); }
  }

  async function loadModels() {
    loadingModels = true; errorMsg = '';
    try { models = await fetchCloudModels(); msg = `モデル一覧を${models.length}件取得しました。`; }
    catch (e) { showError(e); }
    finally { loadingModels = false; }
  }

  async function downloadLocal(tier: LocalTier) {
    const info = LOCAL_MODELS[tier];
    if (!confirm(`${info.label}モデル ${info.baseModel}（${info.license}）をダウンロードしますか？\nダウンロード容量: ${info.downloadApprox} / 必要メモリ目安: ${info.vramApprox}\nブラウザに保存して再利用します。`)) return;
    localBusy = true; localError = ''; localProgress = { progress: 0, text: '開始しています…' };
    try {
      const id = await loadLocalModel(tier, (p) => (localProgress = p));
      setLocalTierOverride(tier);
      setProvider('local');
      msg = `ローカルAIモデル ${id} を読み込みました。`;
    } catch (e) {
      localError = `${(e as Error).message} [${(e as { code?: string }).code ?? 'local_failed'}]`;
    } finally { localBusy = false; localProgress = null; await refreshLocalCache(); }
  }

  async function removeLocal(tier: LocalTier) {
    if (!confirm(`${LOCAL_MODELS[tier].label}モデル（${LOCAL_MODELS[tier].baseModel}）をブラウザから削除しますか？`)) return;
    try { await deleteLocalModel(tier); msg = 'ローカルAIモデルを削除しました。'; }
    catch (e) { showError(e); }
  }

  function clearLast() { try { localStorage.removeItem('bvth-last-settings'); msg = '前回使った設定を消しました。'; } catch { msg = '消せませんでした。'; } }
  function clearBrowser() {
    if (!confirm('ブラウザに保存した設定・お気に入りなどを消しますか？下書きと保存済み設定の一部が対象です。')) return;
    try { ['bvth-last-settings', 'bvth-my-settings', 'bvth-search-history'].forEach((k) => localStorage.removeItem(k)); msg = 'ブラウザ保存データを消しました。'; } catch { msg = '消せませんでした。'; }
  }
</script>

<svelte:head><title>設定 | Browser Video Transcoding Hub</title></svelte:head>
<h1><span class="material-symbols-rounded">settings</span> 設定</h1>
{#if msg}<p class="ok" role="status">{msg}</p>{/if}
{#if errorMsg}
  <p class="err" role="alert">{errorMsg}</p>
  <AiExplain kind="設定画面のエラー" message={errorMsg} context="設定画面で発生しました" />
{/if}

<section class="panel" aria-labelledby="cloud-h">
  <h2 id="cloud-h"><span class="material-symbols-rounded">cloud</span> クラウドAI接続（OpenRouter）</h2>
  <p class="hint">利用者自身のAPIキーと利用枠で使います。運営者の負担はありません。キーは伏せ字で表示し、初期状態ではメモリのみ保持します。サーバーやデータベースには保存しません。</p>
  {#if aiState.hasApiKey}
    <p role="status">接続中: APIキー {maskSecret('x'.repeat(8) + aiState.apiKeyTail)}（末尾のみ表示）</p>
  {:else if aiState.locked}
    <p class="warn" role="status">暗号化保存された接続情報があります。パスフレーズで復号してください。</p>
  {:else}
    <p class="warn" role="status">APIキーが未入力のため、クラウドAIは使えません。入力してください。自動ではローカルAIへ切り替えません。</p>
  {/if}
  <label>OpenRouter APIキー
    <input type="password" bind:value={keyInput} placeholder="sk-or-…" autocomplete="off" style="width:min(420px,100%)" />
  </label>
  <label style="font-weight:400"><input type="checkbox" bind:checked={saveOptIn} /> このブラウザに接続情報を暗号化して保存する（任意・初期状態はOFF）</label>
  {#if saveOptIn || aiState.locked}
    <label>パスフレーズ
      <input type="password" bind:value={passphrase} autocomplete="current-password" style="width:min(420px,100%)" />
    </label>
    <p class="hint">暗号化対象はAPIキー・アクセストークン・リフレッシュトークンです。モデルIDは別に保存します。パスフレーズの再入力はブラウザを再び開いたときだけです。パスフレーズを忘れると復号できません。</p>
  {/if}
  <p style="display:flex;gap:.6rem;flex-wrap:wrap">
    <button type="button" onclick={() => void applyKey()}>APIキーを設定する</button>
    {#if aiState.locked}<button class="secondary" type="button" onclick={() => void unlock()}>パスフレーズで復号する</button>{/if}
    {#if aiState.hasApiKey}<button class="secondary" type="button" onclick={() => { disconnectCloud(false); msg = '接続を解除しました（暗号化保存は残ります）。'; }}>接続を解除する</button>{/if}
    {#if aiState.encryptedSaved}<button class="secondary" type="button" onclick={() => { deleteEncrypted(); msg = '暗号化保存データを削除しました。'; }}>暗号化保存を削除する</button>{/if}
  </p>

  <h3>モデル選択</h3>
  <p class="hint">利用可能なモデルを自由に検索・選択できます。選ばなくても既定モデル（{DEFAULT_CLOUD_MODEL}）でそのまま使えます。料金は<a href="https://openrouter.ai/models" target="_blank" rel="noreferrer">OpenRouter公式サイト</a>で確認してください（アプリ内では料金を表示しません）。</p>
  <p>使用中モデル: <strong>{aiState.cloudModel}</strong></p>
  <p style="display:flex;gap:.6rem;flex-wrap:wrap;align-items:end">
    <button class="secondary" type="button" disabled={loadingModels} onclick={() => void loadModels()}>{loadingModels ? '取得中…' : 'モデル一覧を取得する'}</button>
    <label>モデルを検索 <input bind:value={modelQuery} placeholder="qwen / claude / gemini など" /></label>
  </p>
  {#if filteredModels.length}
    <label>モデルを選ぶ
      <select value={aiState.cloudModel} onchange={(e) => { setCloudModel(e.currentTarget.value); manualModel = e.currentTarget.value; msg = `モデルを ${e.currentTarget.value} にしました。`; }} style="width:min(560px,100%)">
        <option value={DEFAULT_CLOUD_MODEL}>{DEFAULT_CLOUD_MODEL}（既定）</option>
        {#each filteredModels as m}<option value={m.id}>{m.name}（{m.id}）</option>{/each}
      </select>
    </label>
  {/if}
  <label>モデルIDを直接入力
    <input bind:value={manualModel} style="width:min(420px,100%)" />
  </label>
  <p><button class="secondary" type="button" onclick={() => { setCloudModel(manualModel); msg = `モデルを ${aiState.cloudModel} にしました。`; }}>このモデルIDを使う</button></p>
  <label style="font-weight:400">
    <input type="checkbox" checked={translationEnabled(aiState.cloudModel)}
      onchange={(e) => setTranslationOverride(aiState.cloudModel, e.currentTarget.checked)} />
    このモデルでは日本語⇔英語の双方向翻訳を噛ませる
    （推奨: {recommendTranslation(aiState.cloudModel) ? '翻訳する' : '翻訳しない'}。判定は推奨のみで、変更できます）
  </label>
  <p class="hint">AIの答える言語は制限しません。日本語が下手なモデルだけ翻訳し、翻訳したことと原文も表示します。</p>
</section>

<section class="panel" aria-labelledby="local-h">
  <h2 id="local-h"><span class="material-symbols-rounded">memory</span> ローカルAI（ブラウザ内・WebLLM {WEBLLM_VERSION}）</h2>
  <p class="hint">PCのメモリとGPUの有無で軽量／標準を使い分けます。日本語が得意なモデルを優先し、ライセンスはApache等の緩いもののみです。モデルはバージョン固定で、更新は手動で行います。ダウンロードは許可後にだけ開始し、ブラウザに保存して再利用します。</p>
  {#if aiState.device}
    <p role="status">
      判定: WebGPU {aiState.device.webgpu ? '利用可' : '利用不可'}
      / メモリ {aiState.device.deviceMemoryGb === null ? '判定不能' : `約${aiState.device.deviceMemoryGb}GB`}
      / shader-f16 {aiState.device.shaderF16 ? '対応' : '非対応'}
      {#if tierRec}・{tierRec.reason}{/if}
    </p>
  {:else}<p>端末を判定中です…</p>{/if}
  {#if promptApi}<p class="hint">{promptApi}</p>{/if}
  <p>使用中モデル: <strong>{aiState.provider === 'local' ? currentModelId() : `${LOCAL_MODELS[effectiveTier()].baseModel}（${LOCAL_MODELS[effectiveTier()].label}・未使用）`}</strong>
    {#if aiState.localLoadedModelId}・読み込み済み: {aiState.localLoadedModelId}{/if}</p>
  {#each (['light', 'standard'] as LocalTier[]) as tier}
    {@const info = LOCAL_MODELS[tier]}
    <div class="panel">
      <h3>{info.label}: {info.baseModel}（{info.license}）</h3>
      <p class="hint">ダウンロード容量 {info.downloadApprox} / 必要メモリ目安 {info.vramApprox} / 状態: {aiState.localCached[tier] ? 'ブラウザに保存済み' : '未ダウンロード'}
        {#if effectiveTier() === tier}・このPCの推奨{/if}</p>
      <p style="display:flex;gap:.6rem;flex-wrap:wrap">
        <button type="button" disabled={localBusy || (aiState.device ? !aiState.device.webgpu : false)} onclick={() => void downloadLocal(tier)}>
          {aiState.localCached[tier] ? 'このモデルを読み込む' : '許可してダウンロードする'}
        </button>
        {#if aiState.localCached[tier]}<button class="secondary" type="button" disabled={localBusy} onclick={() => void removeLocal(tier)}>モデルを削除する</button>{/if}
      </p>
    </div>
  {/each}
  {#if localProgress}
    <p role="status">ダウンロード／読み込み中: {Math.round(localProgress.progress * 100)}% {localProgress.text}</p>
    <progress value={localProgress.progress} max="1" style="width:100%" aria-label="ローカルAIダウンロード進捗"></progress>
    <p><button class="secondary" type="button" onclick={() => void cancelLocalLoad()}>ダウンロードをキャンセルする</button>
      <span class="hint">取得済み分は残り、再試行は続きから再開します。</span></p>
  {/if}
  {#if localError}
    <p class="err" role="alert">{localError}</p>
    <AiExplain kind="ローカルAIのエラー" message={localError} context="ローカルAIモデルの読み込みで発生しました" />
  {/if}
  <p style="display:flex;gap:.6rem;flex-wrap:wrap">
    <button class="secondary" type="button" onclick={() => { setLocalTierOverride(null); msg = 'モデル使い分けを自動判定に戻しました。'; }}>自動判定に戻す</button>
    {#if aiState.localLoadedModelId}<button class="secondary" type="button" onclick={() => void unloadLocalAi().then(() => (msg = 'ローカルAIをアンロードしてGPUメモリを解放しました。'))}>アンロードする</button>{/if}
  </p>
  <p class="hint">エンコード開始時はGPUメモリ解放のため自動でアンロードします（ダウンロード済みデータは消しません）。オフライン中はローカルAIだけ使えます。</p>
</section>

<section class="panel" aria-labelledby="provider-h">
  <h2 id="provider-h">使うAI</h2>
  <label style="font-weight:400"><input type="radio" name="provider" checked={aiState.provider === 'cloud'} onchange={() => setProvider('cloud')} /> クラウドAI（OpenRouter）</label>
  <label style="font-weight:400"><input type="radio" name="provider" checked={aiState.provider === 'local'} onchange={() => setProvider('local')} /> ローカルAI（ブラウザ内）</label>
  {#if aiUnavailableReason()}<p class="warn" role="status">{aiUnavailableReason()}</p>{/if}
</section>

<section class="panel" aria-labelledby="av1-h">
  <h2 id="av1-h"><span class="material-symbols-rounded">movie</span> ffmpeg経路でAV1が出力できないとき</h2>
  <p class="hint">ffmpeg.wasm経路（@ffmpeg/core）にはAV1エンコーダーが含まれていないため、この経路ではAV1で出力できません。そのときの扱いを選べます。</p>
  <label style="font-weight:400"><input type="radio" name="av1-handling" checked={av1Handling === 'auto'} onchange={() => { av1Handling = 'auto'; saveAv1FfmpegErrorHandling('auto'); msg = 'AV1出力エラー時はVP9へ自動で切り替えるようにしました。'; }} /> 自動で切り替える（VP9で出力し、お知らせします）</label>
  <label style="font-weight:400"><input type="radio" name="av1-handling" checked={av1Handling === 'manual'} onchange={() => { av1Handling = 'manual'; saveAv1FfmpegErrorHandling('manual'); msg = 'AV1出力エラー時はエラーで知らせ、切り替えはご自身で選ぶようにしました。'; }} /> エラーで知らせる（切り替えは自分で選ぶ）</label>
</section>

<section class="panel"><h2>ブラウザ保存データ</h2>
  <p><button onclick={clearLast}>前回使った設定を消す</button> <button class="secondary" onclick={clearBrowser}>ブラウザ保存データをまとめて消す</button></p></section>
<section class="panel" aria-labelledby="account-h">
  <h2 id="account-h"><span class="material-symbols-rounded">person</span> アカウント</h2>
  <p class="hint">ログインは共通メニューから行えます。</p>
  {#if accountDeleted}<p class="ok" role="status">{accountDeleted}</p>{/if}
  {#if auth.authenticated}
    <p role="status">ログイン中: {'OpenRouter認証済み'}</p>
    {#if deleteStep === 0}
      <p><button class="secondary" type="button" onclick={() => (deleteStep = 1)}>
        <span class="material-symbols-rounded">delete</span> アカウントを削除する</button></p>
    {:else}
      <!-- 606.A 確認を出す。611.A 前に書き出しの案内。609.A 取り消せない。 -->
      <div class="panel">
        <h3>アカウント削除の確認</h3>
        <p>自分の投稿・サーバー分のお気に入り・いいねを全部物理削除し、ログアウトします。削除は取り消せません。
          このブラウザに保存したお気に入り・下書き・保存済み設定は消えません。</p>
        <p class="hint">削除前に必要な設定は書き出しておいてください:
          <a href="/presets/mine">自分の投稿一覧</a>から各投稿の設定JSONを確認できます。
          エンコード画面では保存済み設定をJSONで書き出せます。</p>
        <label style="font-weight:400"><input type="checkbox" bind:checked={deleteAck} />
          削除が取り消せないことを理解しました</label>
        <p style="display:flex;gap:.6rem;flex-wrap:wrap">
          <button type="button" disabled={!deleteAck || deletingAccount} onclick={() => void deleteAccount()}>
            {deletingAccount ? '削除中…' : 'アカウントを削除する（取り消せません）'}</button>
          <button class="secondary" type="button" disabled={deletingAccount} onclick={() => { deleteStep = 0; deleteAck = false; }}>キャンセルする</button>
        </p>
      </div>
    {/if}
  {:else}
    <p class="hint">ゲストはアカウント削除の対象外です。ログインするとここから削除できます。</p>
  {/if}
</section>
