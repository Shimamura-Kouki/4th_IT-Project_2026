<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { CODECS, parseSettingsJson, type EncodeSettings } from '$lib/settings';
  import { compatibilityPrompt, parseProposals, settingsDiff, type Proposal } from '$lib/ai';
  import { aiState, aiUnavailableReason, currentModelId, initAiState, runAi, translationEnabled } from '$lib/aiStore.svelte';
  import AiStatus from '$lib/AiStatus.svelte';
  import AiExplain from '$lib/AiExplain.svelte';
  import PresetActions from '$lib/PresetActions.svelte';
  import { getGuestId, loadBrowserFavorites } from '$lib/browserFavorites';
  import { formatBytes, formatJst } from '$lib/format';

  let data = $state<Record<string, any> | null>(null);
  let error = $state('');
  let notice = $state('');
  let authenticated = $state(false);
  let browserFavorited = $state(false);
  let serverFavorited = $state(false);
  let editing = $state(false);
  let confirming = $state(false);
  let editTitle = $state('');
  let editDescription = $state('');
  let editSettings = $state<EncodeSettings | null>(null);
  let editError = $state('');
  let saving = $state(false);
  // 互換変換（16.B/27.C/38.B/46.B/57.C/66.A）: 生成はAI必須、確認後のみ適用。
  let supportNote = $state('');
  let supported = $state<boolean | null>(null);
  let compatProposals = $state<Proposal[]>([]);
  let compatError = $state('');
  let compatInvalidRaw = $state('');
  let compatRunning = $state(false);

  onMount(async () => {
    void initAiState();
    try {
      const s = await fetch('/api/auth/openrouter/session');
      if (s.ok) authenticated = Boolean((await s.json()).authenticated);
    } catch {}
    await load();
  });

  async function load() {
    error = '';
    try {
      const r = await fetch(`/api/presets/${encodeURIComponent(page.params.id ?? '')}`, { headers: { 'x-guest-id': getGuestId() } });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(b?.error?.message ?? '取得できませんでした'), { code: b?.error?.code ?? 'http_error' });
      // 238.A/239.A/560.A: 編集で消えた元のURLは最新の編集後投稿へ自動で飛ばす。
      if (b.redirectTo && b.redirectTo !== page.params.id) {
        await goto(`/presets/${encodeURIComponent(b.redirectTo)}`, { replaceState: true });
        return;
      }
      const post = b.post ?? b;
      data = post;
      void checkSupport(post.settings as EncodeSettings);
      browserFavorited = loadBrowserFavorites().items.some((f) => f.fingerprint === post.fingerprint);
      if (authenticated) {
        try {
          const fr = await fetch('/api/presets/favorites?limit=100');
          if (fr.ok) serverFavorited = ((await fr.json()).items ?? []).some((i: { fingerprint: string }) => i.fingerprint === post.fingerprint);
        } catch {}
      }
    } catch (e) {
      error = `${(e as Error).message} [${(e as { code?: string }).code ?? 'unknown'}]`;
    }
  }

  function startEdit() {
    if (!data) return;
    editTitle = data.title ?? '';
    editDescription = data.description ?? '';
    editSettings = { ...(data.settings as EncodeSettings) };
    editError = '';
    confirming = false;
    editing = true;
  }

  function editChanged(): boolean {
    if (!data || !editSettings) return false;
    return JSON.stringify(editSettings) !== JSON.stringify(data.settings)
      || editTitle.trim() !== (data.title ?? '')
      || editDescription.trim() !== (data.description ?? '');
  }

  function toConfirm() {
    editError = '';
    // 419.A: 変更がないと知らせて編集を止める。
    if (!editChanged()) { editError = '変更がありません。設定・タイトル・説明のいずれかを変更してください。'; return; }
    confirming = true;
  }

  async function saveEdit() {
    if (!data || !editSettings || saving) return;
    saving = true; editError = '';
    try {
      const r = await fetch(`/api/presets/${encodeURIComponent(data.id)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: editTitle, description: editDescription, settings: editSettings })
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '編集を保存できませんでした。'} [${b?.error?.code ?? r.status}]`);
      await goto(`/presets/${encodeURIComponent(b.post.id)}`, { replaceState: true });
    } catch (e) {
      editError = (e as Error).message;
      confirming = false;
    } finally { saving = false; }
  }

  async function deleteOwn() {
    if (!data) return;
    // 420.A: 自分の投稿の削除は取り消せない。
    if (!confirm(`「${data.title}」を削除しますか？削除は取り消せません。`)) return;
    try {
      const r = await fetch(`/api/presets/${encodeURIComponent(data.id)}`, { method: 'DELETE' });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${b?.error?.message ?? '削除できませんでした。'} [${b?.error?.code ?? r.status}]`);
      await goto('/presets/mine');
    } catch (e) { notice = (e as Error).message; }
  }

  async function copyShareUrl() {
    try { await navigator.clipboard.writeText(location.href); notice = '共有URLをコピーしました。'; }
    catch { notice = '共有URLをコピーできませんでした。アドレスバーのURLをコピーしてください。'; }
  }
  async function checkSupport(settings: EncodeSettings) {
    try {
      const { canEncodeVideo, canEncodeAudio, Quality } = await import('mediabunny');
      const w = settings.width ?? 1920; const h = settings.height ?? 1080; const fps = settings.framerate ?? 30;
      const quality = settings.bitrateMode === 'quantizer'
        ? new Quality({ quantizer: settings.quantizer })
        : new Quality({ bitrate: settings.bitrateKbps * 1000 });
      const videoOk = await canEncodeVideo(settings.videoCodec as never, {
        width: w, height: h, frameRate: fps, quality, latencyMode: 'quality', hardwareAcceleration: 'prefer-hardware'
      }).catch(() => false);
      const audioOk = await canEncodeAudio(settings.audioCodec as never, {
        numberOfChannels: 2, sampleRate: 48000, quality: new Quality({ bitrate: settings.audioBitrateKbps * 1000 })
      }).catch(() => false);
      supported = Boolean(videoOk && audioOk);
      supportNote = `映像 ${CODECS[settings.videoCodec].label} ${settings.bitrateMode}: ${videoOk ? '対応' : '非対応'} / 音声 ${settings.audioCodec.toUpperCase()}: ${audioOk ? '対応' : '非対応'}（${w}×${h} ${fps}fpsで確認）`;
    } catch {
      supported = null;
      supportNote = 'このブラウザの対応状況を判定できませんでした。';
    }
  }
  async function requestCompat(fixRaw = '') {
    if (!data) return;
    compatRunning = true; compatError = '';
    try {
      const original = parseSettingsJson(JSON.stringify(data.settings)).settings;
      const translate = translationEnabled(currentModelId());
      const messages = fixRaw
        ? [
            { role: 'system' as const, content: '前回の回答は不正でした。互換変換候補をちょうど3件、指定形式のJSONのみで返し直してください。' },
            { role: 'user' as const, content: `不正だった回答:\n${fixRaw}\n変換元: ${JSON.stringify(original)}\n対応状況: ${supportNote}` }
          ]
        : compatibilityPrompt(original, supportNote, translate);
      const r = await runAi({ title: '互換変換候補の送信確認', messages, structured: true });
      try {
        const parsed = parseProposals(r.text);
        // 候補もブラウザ対応を検証してから出す（#9）。
        const checked: Proposal[] = [];
        for (const p of parsed) {
          const before = supported; const noteBefore = supportNote;
          await checkSupport(p.settings);
          if (supported) checked.push(p);
          else p.notices = [...p.notices, 'この候補もこのブラウザでは非対応のため除外しました。'];
          supported = before; supportNote = noteBefore;
        }
        compatProposals = checked;
        compatInvalidRaw = '';
        if (!checked.length) compatError = 'AIの候補がすべてこのブラウザでは非対応でした。再試行するか、手動で設定を変更してください。';
      } catch (e) {
        compatInvalidRaw = r.text;
        compatError = `${(e as Error).message} [${(e as { code?: string }).code ?? 'ai_invalid'}]`;
      }
    } catch (e) {
      compatError = `${(e as Error).message} [${(e as { code?: string }).code ?? 'ai_failed'}]`;
    } finally { compatRunning = false; }
  }
  function applyCompat(p: Proposal) {
    if (!data) return;
    const original = parseSettingsJson(JSON.stringify(data.settings)).settings;
    const diff = settingsDiff(original, p.settings);
    if (!confirm(`この互換変換候補をエンコード画面に読み込みますか？\n${diff.length ? diff.join('\n') : '変更はありません'}\n理由: ${p.reason}`)) return;
    try { sessionStorage.setItem('bvth-pending-settings', JSON.stringify(p.settings)); } catch {}
    void goto('/');
  }
</script>
<svelte:head><title>プリセット詳細 | Browser Video Transcoding Hub</title></svelte:head>
<p><a href="/presets">← 一覧へ戻る</a></p>
<h1>プリセット詳細</h1>
{#if notice}<p role="status">{notice}</p>{/if}
{#if error}<p class="err" role="alert">{error}</p><p class="hint">共有機能だけ利用できません。ブラウザ内エンコードはそのまま使えます。</p>
  <AiExplain kind="プリセット詳細のエラー" message={error} context="共有プリセット詳細の取得で発生しました" />
{:else if data}
  <div class="panel">
    <h2>{data.title}</h2>
    {#if data.description}<p>{data.description}</p>{/if}
    <p class="hint">
      {CODECS[data.videoCodec as keyof typeof CODECS]?.label ?? data.videoCodec} / {data.container} / {String(data.audioCodec).toUpperCase()}
      ・ 投稿{data.group?.postCount ?? 1}件 ・ いいね{data.likeCount ?? 0}件
      {#if data.group?.hasVerified}・認証済み投稿あり{/if}
      ・ 投稿者: {data.authorName ?? (data.authorType === 'openrouter' ? '認証済みユーザー' : 'ゲスト')}
    </p>
    <p class="hint">
      投稿日時: {formatJst(data.createdAt)}
      {#if data.group?.firstAt}・グループの初投稿: {formatJst(data.group.firstAt)}{/if}
      {#if data.group?.latestAt}・グループの最新投稿: {formatJst(data.group.latestAt)}{/if}
    </p>
    <p style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:center">
      <a class="btn" href={`/?preset=${encodeURIComponent(data.id)}`}><span class="material-symbols-rounded">movie</span> この設定でエンコード</a>
      <PresetActions
        fingerprint={data.fingerprint}
        representativeId={data.group?.representativeId ?? data.id}
        title={data.title}
        videoCodec={data.videoCodec}
        audioCodec={data.audioCodec}
        container={data.container}
        settings={data.settings}
        likeCount={data.likeCount ?? 0}
        liked={Boolean(data.liked)}
        {browserFavorited}
        {serverFavorited}
        {authenticated}
        onNotice={(m) => (notice = m)}
      />
      <button class="secondary" type="button" onclick={() => void copyShareUrl()}><span class="material-symbols-rounded">link</span> 共有URLをコピー</button>
    </p>
    {#if data.isOwn && data.editable && !editing}
      <!-- 262.A: 期限切れの投稿には編集・削除ボタンを出さない。417.B: 編集入口は詳細だけ。 -->
      <p style="display:flex;gap:.5rem;flex-wrap:wrap">
        <button class="secondary" type="button" onclick={startEdit}><span class="material-symbols-rounded">edit</span> 編集する</button>
        <button class="secondary" type="button" onclick={() => void deleteOwn()}><span class="material-symbols-rounded">delete</span> 削除する</button>
      </p>
      <p class="hint">編集すると元の投稿は消えて、編集後の投稿だけが残ります。元のURLは編集後の投稿へ飛びます。</p>
    {:else if data.isOwn}
      <p class="hint">この投稿は編集・削除できる期間を過ぎています。</p>
    {/if}

    {#if data.measured?.length}
      <!-- 171.A/173.A: 実測値は詳細だけに全投稿分。722.B 合計・平均、777.A 投稿者も出す。 -->
      <section class="panel" aria-labelledby="measured-h">
        <h2 id="measured-h"><span class="material-symbols-rounded">straighten</span> 実測値（出力容量）</h2>
        <p class="hint">合計 {formatBytes(data.measuredSummary?.totalBytes)} / 平均 {formatBytes(data.measuredSummary?.averageBytes)}（{data.measuredSummary?.count ?? data.measured.length}件、新しい投稿順）</p>
        <ul>
          {#each data.measured as m}
            <li>{formatBytes(m.sizeBytes)} <span class="hint">投稿者: {m.authorName} ・ {formatJst(m.createdAt)}</span></li>
          {/each}
        </ul>
      </section>
    {/if}
    <section class="panel" aria-labelledby="compat-h">
      <h2 id="compat-h"><span class="material-symbols-rounded">smart_toy</span> このブラウザでの対応と互換変換</h2>
      {#if supported === null}<p class="hint">{supportNote || '対応状況を確認中です…'}</p>
      {:else if supported}<p class="ok" role="status">この設定はこのブラウザで対応しています。{supportNote}</p>
      {:else}<p class="warn" role="status">この設定はこのブラウザでは非対応です。{supportNote}</p>{/if}
      {#if supported === false}
        <AiStatus compact />
        {#if aiUnavailableReason()}
          <p class="warn" role="status">AIが使えないため互換変換候補を生成できません。{aiUnavailableReason()} 手動で設定を変更してエンコードすることはできます。</p>
        {/if}
        <p><button type="button" disabled={compatRunning || aiState.busy} onclick={() => void requestCompat()}>
          {compatRunning ? 'AIが応答中です…' : 'AIで互換変換候補を生成する'}</button></p>
        <p class="hint">画質維持を優先し、必要ならコーデックも変更します。候補は複数出して比較でき、確認後のみ適用します。クラウドAIは毎回、ローカルAIは初回のみ送信確認します。</p>
        {#if compatError}
          <p class="err" role="alert">{compatError}</p>
          <p style="display:flex;gap:.6rem;flex-wrap:wrap">
            <button class="secondary" type="button" disabled={compatRunning} onclick={() => void requestCompat()}>再試行する</button>
            {#if compatInvalidRaw}<button class="secondary" type="button" disabled={compatRunning} onclick={() => void requestCompat(compatInvalidRaw)}>AIに修正を依頼する（送信前に確認します）</button>{/if}
          </p>
        {/if}
        {#each compatProposals as p, i}
          <div class="panel" style="margin:.6rem 0">
            <h3>変換候補{i + 1}</h3>
            <p>{p.reason}</p>
            {#each settingsDiff(parseSettingsJson(JSON.stringify(data.settings)).settings, p.settings) as d}<p class="hint" style="margin:.1rem 0">{d}</p>{/each}
            {#each p.notices as n}<p class="warn">{n}</p>{/each}
            <p><button type="button" onclick={() => applyCompat(p)}>確認してこの候補でエンコードする</button></p>
          </div>
        {/each}
      {/if}
    </section>
    <details><summary>設定JSON</summary><pre>{JSON.stringify(data.settings, null, 2)}</pre></details>
  </div>

  {#if editing && editSettings}
    <section class="panel" aria-label="投稿の編集">
      <h2>投稿を編集する</h2>
      {#if editError}<p class="err" role="alert">{editError}</p>{/if}
      {#if !confirming}
        <label>タイトル <input bind:value={editTitle} maxlength="100" style="width:100%" /></label>
        <label>説明 <textarea bind:value={editDescription} maxlength="200" rows="3" style="width:100%"></textarea></label>
        <label>映像コーデック
          <select bind:value={editSettings.videoCodec}>
            {#each Object.values(CODECS) as c}<option value={c.id}>{c.label}</option>{/each}
          </select>
        </label>
        <label>出力容器
          <select bind:value={editSettings.container}>
            <option value="mp4">MP4</option><option value="webm">WebM</option><option value="mkv">MKV</option>
          </select>
        </label>
        <label>音声コーデック
          <select bind:value={editSettings.audioCodec}>
            <option value="aac">AAC</option><option value="opus">Opus</option>
          </select>
        </label>
        <label>レート制御
          <select bind:value={editSettings.bitrateMode}>
            <option value="quantizer">quantizer（QP）</option>
            <option value="variable">variable（可変ビットレート）</option>
            <option value="constant">constant（固定ビットレート）</option>
          </select>
        </label>
        {#if editSettings.bitrateMode === 'quantizer'}
          <label>QP <input type="number" bind:value={editSettings.quantizer} /></label>
        {:else}
          <label>映像ビットレート（kbps） <input type="number" bind:value={editSettings.bitrateKbps} min="10" /></label>
        {/if}
        <label>音声ビットレート（kbps） <input type="number" bind:value={editSettings.audioBitrateKbps} min="10" /></label>
        <label>幅（空欄は元のまま） <input type="number" bind:value={editSettings.width} /></label>
        <label>高さ（空欄は元のまま） <input type="number" bind:value={editSettings.height} /></label>
        <label>フレームレート（空欄は元のまま） <input type="number" bind:value={editSettings.framerate} step="0.01" /></label>
        <p style="display:flex;gap:.5rem;flex-wrap:wrap">
          <button type="button" onclick={toConfirm}>編集内容を確認する</button>
          <button class="secondary" type="button" onclick={() => (editing = false)}>キャンセル</button>
        </p>
      {:else}
        <!-- 418.A: 編集を保存するときも確認画面を挟む。 -->
        <h3>編集内容の確認</h3>
        <p>タイトル: {editTitle}</p>
        {#if editDescription}<p>説明: {editDescription}</p>{/if}
        <pre>{JSON.stringify(editSettings, null, 2)}</pre>
        <p class="hint">保存すると元の投稿は消えて、編集後の投稿だけが残ります。元のURLは編集後の投稿へ飛びます。</p>
        <p style="display:flex;gap:.5rem;flex-wrap:wrap">
          <button type="button" disabled={saving} onclick={() => void saveEdit()}>この内容で保存する</button>
          <button class="secondary" type="button" disabled={saving} onclick={() => (confirming = false)}>戻って直す</button>
        </p>
      {/if}
    </section>
  {/if}
{:else}<p>読み込み中です…</p>{/if}
