<script lang="ts">
  import { onMount } from 'svelte';
  import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
  import { AUDIO_BITRATE_CANDIDATES, CODECS, FRAMERATE_CANDIDATES, autoTitle, bitrateRange, clampKbps, clampQuantizer, defaultAudioForContainer, defaultBitrateKbps, evenRound, makeDefaultSettings, parseSettingsJson, sanitizeFilename, type ContainerId, type EncodeSettings } from '$lib/settings';

  interface Meta { width: number; height: number; duration: number; fps: number }
  interface QueueItem { id: string; file: File; url: string; meta?: Meta; error?: string }
  interface ResultItem { id: string; name: string; url: string; size: number; notices: string[]; effective: string; srcName: string; srcSize: number }
  interface SavedSetting { name: string; settings: EncodeSettings; savedAt: number }

  let settings = $state<EncodeSettings>(makeDefaultSettings());
  let queue = $state<QueueItem[]>([]);
  let results = $state<ResultItem[]>([]);
  let selectedId = $state('');
  let encoding = $state(false);
  let cancelRequested = $state(false);
  let progress = $state(0); let currentName = $state(''); let elapsed = $state(0);
  let notices = $state<string[]>([]); let errorMsg = $state('');
  let bitrateTouched = $state(false);
  let keepRes = $state(true);
  let dragging = $state(false);
  let dragDepth = 0;
  let worker: Worker | null = null;
  let startedAt = 0; let timer: ReturnType<typeof setInterval> | undefined;
  let savedList = $state<SavedSetting[]>([]);
  let jsonText = $state('');
  let firstVisit = $state(false);
  let sharing = $state(false);
  let guestId = $state('');
  let captchaToken = $state('');
  let authenticated = $state(false);
  let features = $state<{ turnstile: boolean; turnstileSiteKey: string | null }>({ turnstile: false, turnstileSiteKey: null });
  let remainingPosts = $state<number | null>(null);

  const info = $derived(CODECS[settings.videoCodec]);
  const firstMeta = $derived(queue.find(q => q.meta)?.meta);
  const effW = $derived(settings.width ?? firstMeta?.width ?? 0);
  const effH = $derived(settings.height ?? firstMeta?.height ?? 0);
  const effFps = $derived(settings.framerate ?? firstMeta?.fps ?? 30);
  const defKbps = $derived(defaultBitrateKbps(effW || 1920, effH || 1080, effFps, settings.videoCodec));
  const brRange = $derived(bitrateRange(defKbps));
  const remaining = $derived(progress > 0.01 && elapsed > 0 ? Math.round((elapsed / progress) * (1 - progress)) : 0);
  const totalSize = $derived(queue.reduce((a, q) => a + q.file.size, 0));
  const totalDuration = $derived(queue.reduce((a, q) => a + (q.meta?.duration ?? 0), 0));
  const fmtSize = (b: number) => b > 1073741824 ? (b / 1073741824).toFixed(1) + ' GiB' : b > 1048576 ? (b / 1048576).toFixed(1) + ' MiB' : b > 1024 ? (b / 1024).toFixed(1) + ' KiB' : `${b} B`;
  const fmtTime = (s: number) => `${Math.floor(s / 60)}分${Math.round(s % 60)}秒`;

  function syncBitrateIfUntouched() { if (!bitrateTouched) settings.bitrateKbps = defKbps; }
  function onCodecChange() {
    const prevInfo = info;
    settings.container = prevInfo.defaultContainer;
    settings.audioCodec = defaultAudioForContainer(settings.container);
    settings.quantizer = prevInfo.qpDefault;
    void prevInfo;
    if (!bitrateTouched) settings.bitrateKbps = defaultBitrateKbps(effW || 1920, effH || 1080, effFps, settings.videoCodec);
  }
  function onModeChange() { // 810.B 方式を切り替えたら値は既定に戻す
    settings.quantizer = info.qpDefault; bitrateTouched = false; settings.bitrateKbps = defKbps;
  }
  function getWorker() {
    if (!worker) worker = new Worker(new URL('../lib/encode.worker.ts', import.meta.url), { type: 'module' });
    return worker;
  }
  onMount(() => {
    try {
      const last = localStorage.getItem('bvth-last-settings');
      if (last) { const parsed = parseSettingsJson(last); settings = parsed.settings; keepRes = !parsed.settings.width; bitrateTouched = true; }
      const savedRaw = localStorage.getItem('bvth-my-settings');
      if (savedRaw) savedList = JSON.parse(savedRaw);
      firstVisit = !localStorage.getItem('bvth-seen');
      localStorage.setItem('bvth-seen', '1');
    } catch { /* 保存が壊れていても既定で続行 */ }
    const presetId = new URLSearchParams(location.search).get('preset');
    if (presetId) void loadSharedPreset(presetId);
    // 25.A/32.A: 暗号学的にランダムなブラウザIDを localStorage に保持（本人確認には使わない）。
    try {
      let id = localStorage.getItem('bvth-guest-id');
      if (!id) { id = crypto.randomUUID(); localStorage.setItem('bvth-guest-id', id); }
      guestId = id || 'unidentified';
    } catch { guestId = 'unidentified'; }
    void (async () => {
      try {
        const f = await fetch('/api/features');
        if (f.ok) features = await f.json();
        const s = await fetch('/api/auth/openrouter/session');
        if (s.ok) authenticated = Boolean((await s.json()).authenticated);
        if (features.turnstile && features.turnstileSiteKey && !authenticated && !document.querySelector('script[data-bvth-turnstile]')) {
          (window as unknown as { bvthTurnstileDone?: (t: string) => void }).bvthTurnstileDone = (t) => { captchaToken = t; };
          const script = document.createElement('script');
          script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
          script.async = true; script.defer = true; script.dataset.bvthTurnstile = '1';
          document.head.appendChild(script);
        }
      } catch { /* 未設定/オフラインでもブラウザ内エンコードは継続 */ }
    })();
  });
  $effect(() => { // 前回使った設定を自動保存（482.A/483.A）
    if (encoding) return;
    try { localStorage.setItem('bvth-last-settings', JSON.stringify(settings)); } catch {}
  });
  $effect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (encoding) { e.preventDefault(); } };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  });

  async function probe(file: File): Promise<Meta | undefined> {
    try {
      const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
      const fmt = await (input as unknown as { getFormat?: () => Promise<unknown> }).getFormat?.().catch(() => null);
      if (fmt === null) throw new Error('unsupported');
      const vt = await input.getPrimaryVideoTrack();
      const duration = await input.computeDuration().catch(() => 0);
      if (!vt) return { width: 0, height: 0, duration, fps: 0 };
      const width = await vt.getDisplayWidth(); const height = await vt.getDisplayHeight();
      let fps = 30;
      try { const fr = await (vt as unknown as { computeFrameRate?: () => Promise<number> }).computeFrameRate?.(); if (fr && fr > 0) fps = fr; } catch {}
      return { width, height, duration, fps };
    } catch { return undefined; }
  }
  async function addFiles(list: FileList | File[] | null) {
    if (!list?.length) return;
    for (const file of Array.from(list)) {
      if (queue.some(q => q.file.name === file.name && q.file.size === file.size && q.file.lastModified === file.lastModified)) { notices = [...notices, `重複するファイルのため追加しませんでした: ${file.name}`]; continue; }
      const item: QueueItem = { id: crypto.randomUUID(), file, url: URL.createObjectURL(file) };
      queue = [...queue, item];
      const meta = await probe(file);
      queue = queue.map(q => q.id === item.id ? { ...q, meta, error: meta ? undefined : '対応できない形式です（Mediabunnyで解析できませんでした）。' } : q);
      if (!selectedId) selectedId = item.id;
    }
    if (!bitrateTouched && firstMeta) settings.bitrateKbps = defaultBitrateKbps(effW, effH, effFps, settings.videoCodec);
  }
  function removeItem(id: string) { queue = queue.filter(q => q.id !== id); if (selectedId === id) selectedId = queue[0]?.id ?? ''; }
  function moveItem(id: string, dir: number) {
    const i = queue.findIndex(q => q.id === id); const j = i + dir; if (i < 0 || j < 0 || j >= queue.length) return;
    const next = [...queue]; [next[i], next[j]] = [next[j], next[i]]; queue = next;
  }
  const selected = $derived(queue.find(q => q.id === selectedId));

  async function encodeOne(item: QueueItem, jobId: string): Promise<ResultItem> {
    const w = getWorker();
    return new Promise((resolve, reject) => {
      const onMsg = (ev: MessageEvent) => {
        const m = ev.data;
        if (m.id !== jobId) return;
        if (m.type === 'progress') { progress = m.progress ?? 0; if (m.notices?.length) notices = [...m.notices]; }
        else if (m.type === 'done') {
          w.removeEventListener('message', onMsg);
          const blob = new Blob([m.buffer], { type: m.mime });
          const base = item.file.name.replace(/\.[^.]+$/, '');
          const title = sanitizeFilename(settings.name.trim() || autoTitle(settings, { width: item.meta?.width ?? 0, height: item.meta?.height ?? 0, fps: item.meta?.fps ?? 0 }));
          const ext = settings.container;
          const eff = m.effective?.bitrateMode === 'quantizer' ? `QP${m.effective.quantizer}` : `${m.effective?.bitrateMode} ${m.effective?.bitrateKbps}kbps`;
          resolve({ id: jobId, name: `${sanitizeFilename(base)}_${title}.${ext}`, url: URL.createObjectURL(blob), size: blob.size, notices: m.notices ?? [], effective: `${CODECS[settings.videoCodec].label} ${eff} / ${String(m.effective?.audioCodec ?? '').toUpperCase()}`, srcName: item.file.name, srcSize: item.file.size });
        } else if (m.type === 'error') { w.removeEventListener('message', onMsg); reject(Object.assign(new Error(m.message), { code: m.code })); }
      };
      w.addEventListener('message', onMsg);
      w.postMessage({ id: jobId, file: item.file, settings: { ...settings, quantizer: clampQuantizer(settings.videoCodec, settings.quantizer) }, srcMeta: { width: item.meta?.width ?? settings.width ?? 0, height: item.meta?.height ?? settings.height ?? 0, fps: item.meta?.fps ?? 30 } });
    });
  }
  async function startEncode() {
    const targets = queue.filter(q => !q.error);
    if (!targets.length || encoding) return;
    encoding = true; cancelRequested = false; errorMsg = ''; results = [];
    startedAt = Date.now(); timer = setInterval(() => (elapsed = Math.floor((Date.now() - startedAt) / 1000)), 500);
    try {
      for (let i = 0; i < targets.length; i++) {
        if (cancelRequested) break;
        const item = targets[i]; currentName = item.file.name;
        selectedId = item.id;
        try {
          const r = await encodeOne(item, crypto.randomUUID());
          results = [...results, r];
          if (r.notices.length) notices = [...notices, ...r.notices];
          // 115.B/342.A: 完了順に自動ダウンロード（ブロック時は下のボタンで再ダウンロード可）
          const a = document.createElement('a'); a.href = r.url; a.download = r.name; document.body.appendChild(a); a.click(); a.remove();
        } catch (e) {
          if (cancelRequested) break;
          notices = [...notices, `${item.file.name} は失敗したため飛ばしました: ${(e as Error).message} (${(e as { code?: string }).code ?? 'encode_failed'})`];
        }
        progress = 0;
      }
      if (!cancelRequested && results.length && 'Notification' in window && Notification.permission === 'granted') new Notification('エンコードが完了しました', { body: results.map(r => r.name).join('、') });
    } finally {
      encoding = false; clearInterval(timer); currentName = '';
      if (cancelRequested) { worker?.terminate(); worker = null; }
    }
  }
  function cancelEncode() { if (confirm('エンコードをキャンセルしますか？途中の出力は捨てられます。')) { cancelRequested = true; worker?.terminate(); worker = null; } }
  function resetSettings() { if (confirm('設定をすべて既定値に戻しますか？（保存済み設定は残ります）')) { settings = makeDefaultSettings(); keepRes = true; bitrateTouched = false; } }
  function saveMine() {
    const name = settings.name.trim().slice(0, 50) || autoTitle(settings, { width: effW, height: effH, fps: effFps });
    const existing = savedList.find(s => s.name === name);
    if (existing && !confirm(`「${name}」は既にあります。上書きしますか？`)) return;
    const entry: SavedSetting = { name, settings: { ...settings, name }, savedAt: Date.now() };
    savedList = existing ? savedList.map(s => s.name === name ? entry : s) : [entry, ...savedList];
    try { localStorage.setItem('bvth-my-settings', JSON.stringify(savedList)); } catch { notices = [...notices, '保存済み設定を保存できませんでした。古い設定は消えていません。']; }
  }
  function loadMine(name: string) {
    const e = savedList.find(s => s.name === name); if (!e) return;
    if (!confirm(`今の設定を「${name}」に置き換えますか？`)) return;
    settings = { ...makeDefaultSettings(), ...e.settings }; keepRes = !settings.width; bitrateTouched = true; notices = [...notices, `「${name}」を読み込みました。`];
  }
  function deleteMine(name: string) { if (!confirm(`保存済み設定「${name}」を削除しますか？`)) return; savedList = savedList.filter(s => s.name !== name); try { localStorage.setItem('bvth-my-settings', JSON.stringify(savedList)); } catch {} }
  function exportJson() {
    const blob = new Blob([JSON.stringify({ ...settings, name: settings.name.trim() || autoTitle(settings, { width: effW, height: effH, fps: effFps }) }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${sanitizeFilename(settings.name.trim() || autoTitle(settings, { width: effW, height: effH, fps: effFps }))}.json`; a.click(); URL.revokeObjectURL(a.href);
  }
  function importJson(text: string) {
    try { const { settings: s, notices: n } = parseSettingsJson(text); if (!confirm('今の設定を読み込んだ設定に置き換えますか？')) return; settings = s; keepRes = !s.width; bitrateTouched = true; notices = [...n, '設定JSONを読み込みました。']; }
    catch (e) { errorMsg = `${(e as Error).message}`; }
  }
  async function sharePreset() {
    sharing = true;
    try {
      // 認証済み投稿は再認証を要求し、失効時にゲストへ自動切替しない（53.A）。
      const intent = authenticated ? 'openrouter' : 'guest';
      const res = await fetch('/api/presets', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-guest-id': guestId },
        body: JSON.stringify({
          title: settings.name.trim() || autoTitle(settings, { width: effW, height: effH, fps: effFps }),
          settings: { ...settings, name: settings.name.trim() },
          intent,
          ...(intent === 'guest' ? { turnstileToken: captchaToken } : {})
        })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (body?.error?.code === 'turnstile_failed' || body?.error?.code === 'turnstile_required') captchaToken = '';
        throw new Error(body?.error?.message ?? `投稿に失敗しました (${res.status})`);
      }
      if (typeof body?.remaining === 'number') remainingPosts = body.remaining;
      notices = [...notices, `共有プリセット「${body?.post?.title ?? ''}」を公開しました（${body?.authorType === 'openrouter' ? 'OpenRouter認証済み' : 'ゲスト'}）。一覧から確認できます。`];
    } catch (e) {
      errorMsg = `プリセット投稿に失敗しました: ${(e as Error).message}`;
    } finally { sharing = false; }
  }
  async function loadSharedPreset(id: string) {
    try {
      const res = await fetch(`/api/presets/${encodeURIComponent(id)}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error?.message ?? '取得できませんでした');
      const s = body?.post?.settings;
      if (!s) throw new Error('設定データがありません');
      settings = parseSettingsJson(JSON.stringify(s)).settings;
      keepRes = !settings.width; bitrateTouched = true;
      notices = [...notices, `共有プリセット「${body.post.title}」を読み込みました。`];
    } catch (e) {
      errorMsg = `共有プリセットの読み込みに失敗しました: ${(e as Error).message}`;
    }
  }
</script>

<svelte:head><title>エンコード | Browser Video Transcoding Hub</title></svelte:head>
<h1><span class="material-symbols-rounded">movie</span> 動画をエンコードする</h1>
{#if firstVisit}<div class="panel" role="note"><strong>使い方:</strong> 動画を選ぶ → 設定を選ぶ → エンコード開始。動画はブラウザから送信されません。対応形式は Mediabunny が読み込める MP4 / WebM / MKV などです。</div>{/if}

<section aria-labelledby="file-h">
  <h2 id="file-h">ファイル</h2>
  <div class="panel" role="region" aria-label="ファイル選択"
    ondragover={(e) => { e.preventDefault(); dragging = true; }}
    ondragenter={() => dragDepth++} ondragleave={() => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dragging = false; }}
    ondrop={(e) => { e.preventDefault(); dragging = false; dragDepth = 0; void addFiles(e.dataTransfer?.files ?? null); }}
    style="border-style:dashed;outline:{dragging ? '3px solid var(--accent)' : 'none'}">
    <p>{dragging ? 'ここにドロップしてください' : 'ファイルをドラッグ＆ドロップ、貼り付け、またはボタンから選んでください。フォルダをドロップした場合は中のファイルを取り込みます（次段階で完全対応）。'}</p>
    <label>ファイルを選ぶ <input type="file" accept="video/*,audio/*,.mkv,.mov,.webm,.mp4" multiple onchange={(e) => void addFiles(e.currentTarget.files)} /></label>
    {#if queue.length}<p class="hint">合計: {fmtSize(totalSize)} / 長さ {fmtTime(totalDuration)}（{queue.length}件、1件ずつ順番に処理します）</p>{/if}
  </div>
  <p><button class="secondary" disabled={!queue.length || encoding} onclick={() => (queue = [])}>すべてのファイルを取り消す</button></p>
  <ul>
    {#each queue as q (q.id)}
      <li style="margin:.4rem 0">
        <button class="secondary" onclick={() => (selectedId = q.id)} aria-pressed={selectedId === q.id}>{q.file.name}</button>
        <span class="hint">{fmtSize(q.file.size)}{q.meta ? ` / ${q.meta.width}×${q.meta.height} / ${fmtTime(q.meta.duration)}` : ''}</span>
        {#if q.error}<span class="err"> {q.error}</span>{/if}
        <button class="secondary" disabled={encoding} onclick={() => moveItem(q.id, -1)} aria-label="上に移動"><span class="material-symbols-rounded">arrow_upward</span></button>
        <button class="secondary" disabled={encoding} onclick={() => moveItem(q.id, 1)} aria-label="下に移動"><span class="material-symbols-rounded">arrow_downward</span></button>
        <button class="secondary" disabled={encoding} onclick={() => removeItem(q.id)} aria-label="取り消す"><span class="material-symbols-rounded">close</span> 取り消す</button>
      </li>
    {/each}
  </ul>
  {#if selected}<div><h3>プレビュー</h3><video src={selected.url} controls style="max-width:100%;max-height:360px;background:#000" aria-label="元動画プレビュー"></video></div>{/if}
</section>

<section aria-labelledby="set-h">
  <h2 id="set-h">エンコード設定</h2>
  <label for="sname">設定名（最大50文字）</label>
  <input id="sname" maxlength="50" bind:value={settings.name} disabled={encoding} placeholder={autoTitle(settings, { width: effW, height: effH, fps: effFps })} />
  <span class="hint"> 自動生成タイトル: {autoTitle(settings, { width: effW, height: effH, fps: effFps })}</span>

  <label for="vcodec">映像コーデック</label>
  <select id="vcodec" bind:value={settings.videoCodec} disabled={encoding} onchange={onCodecChange}>
    {#each Object.values(CODECS) as c}<option value={c.id}>{c.label}（{c.id}）</option>{/each}
  </select>
  <p class="hint">{info.description}</p>

  <label for="container">出力容器（コーデックから自動で決まります。変更できます）</label>
  <select id="container" bind:value={settings.container} disabled={encoding} onchange={() => (settings.audioCodec = defaultAudioForContainer(settings.container))}>
    {#each info.containers as c}<option value={c}>{c.toUpperCase()}</option>{/each}
  </select>

  <label for="acodec">音声コーデック</label>
  <select id="acodec" bind:value={settings.audioCodec} disabled={encoding}>
    <option value="aac">AAC</option><option value="opus">Opus</option>
  </select>
  <p class="hint">MP4ではAACを既定とし、エンコードできない環境ではOpusに切り替えてお知らせします。</p>

  <label for="bmode">レート制御方式</label>
  <select id="bmode" bind:value={settings.bitrateMode} disabled={encoding} onchange={onModeChange}>
    <option value="quantizer">quantizer（QP）- 推奨・既定</option>
    <option value="variable">variable（可変ビットレート）</option>
    <option value="constant">constant（固定ビットレート）</option>
  </select>

  {#if settings.bitrateMode === 'quantizer'}
    <label for="qp">QP: {settings.quantizer}（{info.qpMin}〜{info.qpMax}、刻み{info.qpStep}）</label>
    <input id="qp" type="range" min={info.qpMin} max={info.qpMax} step={info.qpStep} value={settings.quantizer} disabled={encoding}
      oninput={(e) => (settings.quantizer = clampQuantizer(settings.videoCodec, Number(e.currentTarget.value)))} style="width:60%" />
    <input type="number" aria-label="QP数値" min={info.qpMin} max={info.qpMax} value={settings.quantizer} disabled={encoding}
      onchange={(e) => { const v = clampQuantizer(settings.videoCodec, Number(e.currentTarget.value)); if (v !== settings.quantizer) notices = [...notices, `QPを範囲内 ${v} に丸めました。`]; settings.quantizer = v; }} />
    <p class="hint">quantizerが使えない環境では、同じコーデックのvariable＋ビットレート（画素数×fps×係数）へ切り替えてお知らせします。</p>
  {:else}
    <label for="br">映像ビットレート: {settings.bitrateKbps} kbps（既定 {defKbps} kbps）</label>
    <input id="br" type="range" min={brRange.min} max={brRange.max} value={settings.bitrateKbps} disabled={encoding}
      oninput={(e) => { bitrateTouched = true; settings.bitrateKbps = clampKbps(Number(e.currentTarget.value)); }} style="width:60%" />
    <input type="number" aria-label="ビットレート数値（kbps）" value={settings.bitrateKbps} disabled={encoding}
      onchange={(e) => { bitrateTouched = true; settings.bitrateKbps = clampKbps(Number(e.currentTarget.value)); }} /> kbps
    <p class="hint">スライダー範囲は既定値の0.1〜4倍です。手で触れていない間は解像度・fps・コーデック変更に合わせて自動で再計算します。</p>
  {/if}

  <fieldset>
    <legend>解像度</legend>
    <label><input type="checkbox" bind:checked={keepRes} disabled={encoding} onchange={() => { if (keepRes) { settings.width = null; settings.height = null; } else { settings.width = evenRound(effW || 1920); settings.height = evenRound(effH || 1080); } syncBitrateIfUntouched(); }} /> 元のまま</label>
    {#if !keepRes}
      <label>幅 <input type="number" min="2" value={settings.width ?? ''} disabled={encoding} onchange={(e) => { const v = evenRound(Number(e.currentTarget.value)); if (settings.height && firstMeta) settings.height = evenRound(v * (firstMeta.height / firstMeta.width)); settings.width = v; syncBitrateIfUntouched(); }} /> px</label>
      <label>高さ <input type="number" min="2" value={settings.height ?? ''} disabled={encoding} onchange={(e) => { const v = evenRound(Number(e.currentTarget.value)); if (settings.width && firstMeta) settings.width = evenRound(v * (firstMeta.width / firstMeta.height)); settings.height = v; syncBitrateIfUntouched(); }} /> px</label>
      <p class="hint">縦横比を保ちます。奇数は偶数に直してお知らせします。</p>
    {/if}
  </fieldset>

  <label for="fps">フレームレート</label>
  <select id="fps" disabled={encoding} value={settings.framerate ?? ''} onchange={(e) => { settings.framerate = e.currentTarget.value ? Number(e.currentTarget.value) : null; syncBitrateIfUntouched(); }}>
    <option value="">元のまま</option>
    {#each FRAMERATE_CANDIDATES as f}<option value={f}>{f} fps</option>{/each}
  </select>

  <label for="ab">音声ビットレート</label>
  <select id="ab" bind:value={settings.audioBitrateKbps} disabled={encoding}>
    {#each AUDIO_BITRATE_CANDIDATES as b}<option value={b}>{b} kbps</option>{/each}
  </select>
  <input type="number" aria-label="音声ビットレート数値" value={settings.audioBitrateKbps} disabled={encoding} onchange={(e) => (settings.audioBitrateKbps = clampKbps(Number(e.currentTarget.value)))} /> kbps（既定128kbps、48kHzに統一します）

  <details><summary><span class="material-symbols-rounded">save</span> 保存済み設定</summary>
    <p><button disabled={encoding} onclick={saveMine}>現在の設定を保存</button></p>
    {#if savedList.length}<label>保存済み設定を選ぶ <select onchange={(e) => loadMine(e.currentTarget.value)}><option value="">選択…</option>{#each savedList as s}<option value={s.name}>{s.name}</option>{/each}</select></label>
    {#each savedList as s}<p>{s.name} <button class="secondary" disabled={encoding} onclick={() => deleteMine(s.name)}>削除</button></p>{/each}{:else}<p class="hint">保存済み設定はありません。</p>{/if}
  </details>
  <details><summary><span class="material-symbols-rounded">data_object</span> 設定JSONの出し入れ</summary>
    <p><button disabled={encoding} onclick={exportJson}>JSONを書き出す</button> <button disabled={encoding} onclick={() => { jsonText = JSON.stringify({ ...settings, name: settings.name.trim() || autoTitle(settings, { width: effW, height: effH, fps: effFps }) }, null, 2); }}>JSONを表示</button>
    <button disabled={encoding} onclick={() => void navigator.clipboard?.writeText(JSON.stringify(settings, null, 2)).then(() => (notices = [...notices, 'クリップボードにコピーしました。']))}>コピー</button></p>
    <label>JSONを貼り付けて読み込む <textarea bind:value={jsonText} rows="6" style="width:100%"></textarea></label>
    <p><button disabled={encoding} onclick={() => importJson(jsonText)}>読み込む</button> <label style="display:inline">ファイルから <input type="file" accept="application/json,.json" onchange={(e) => { const f = e.currentTarget.files?.[0]; if (f) void f.text().then(importJson); }} /></label></p>
  </details>
  <p><button class="secondary" disabled={encoding} onclick={resetSettings}><span class="material-symbols-rounded">restart_alt</span> 既定値に戻す</button></p>
</section>

{#each notices as n}<p class="warn" role="status"><span class="material-symbols-rounded">info</span> {n}</p>{/each}
{#if errorMsg}<p class="err" role="alert">{errorMsg}</p>{/if}

<div style="margin:1.2rem 0">
  {#if encoding}
    <p>処理中: {currentName}（{queue.findIndex(q => q.file.name === currentName) + 1}/{queue.length}件目）経過 {fmtTime(elapsed)} / 残り時間の目安 {fmtTime(remaining)}</p>
    <progress value={progress} max="1" style="width:100%;height:1.2rem" aria-label="進捗"></progress>
    <p>{Math.round(progress * 100)}%</p>
    <button onclick={cancelEncode}><span class="material-symbols-rounded">stop</span> キャンセルする</button>
  {:else}
    <button disabled={!queue.some(q => !q.error)} onclick={() => void startEncode()} style="font-size:1.1rem"><span class="material-symbols-rounded">play_arrow</span> エンコードを開始する</button>
    <span class="hint"> ファイルと設定が揃ったときだけ押せます。</span>
  {/if}
</div>

{#if results.length}
  <section aria-labelledby="res-h"><h2 id="res-h">エンコード結果</h2>
    {#each results as r}
      <div class="panel">
        <p><strong>{r.name}</strong></p>
        <p class="hint">{r.effective} / {fmtSize(r.size)}（元: {r.srcName} {fmtSize(r.srcSize)}）</p>
        {#each r.notices as n}<p class="warn">{n}</p>{/each}
        <video src={r.url} controls style="max-width:100%;max-height:360px;background:#000" aria-label="出力プレビュー"></video>
        <p><a class="btn" href={r.url} download={r.name}><span class="material-symbols-rounded">download</span> ダウンロードする</a>
        <button class="secondary" disabled={sharing || encoding} onclick={() => void sharePreset()}>{sharing ? '投稿中…' : 'この設定で投稿する'}</button></p>
        {#if remainingPosts !== null}<p class="hint" role="status">この時間の残り投稿回数: {remainingPosts}件</p>{/if}
        {#if features.turnstile && features.turnstileSiteKey && !authenticated}
          <div class="panel" aria-label="Bot対策の確認">
            <p class="hint">ゲスト投稿にはBot対策の確認が必要です（認証済み投稿では不要です）。</p>
            <div class="cf-turnstile" data-sitekey={features.turnstileSiteKey} data-callback="bvthTurnstileDone"></div>
          </div>
        {/if}
        <p class="hint">完了ファイルは画面を離れるまでダウンロードできます（30分で消える仕様は次段階で厳密化）。</p>
      </div>
    {/each}
  </section>
{/if}
