<script lang="ts">
  import { onMount } from 'svelte';
  import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
  import { diagnosisPrompt, parseProposals, proposalPrompt, settingsDiff, type Proposal } from '$lib/ai';
  import { aiState, currentModelId, initAiState, runAi, translationEnabled } from '$lib/aiStore.svelte';
  import AiStatus from '$lib/AiStatus.svelte';
  import AiExplain from '$lib/AiExplain.svelte';
  import { AUDIO_BITRATE_CANDIDATES, CODECS, FRAMERATE_CANDIDATES, autoTitle, bitrateRange, clampKbps, clampQuantizer, defaultAudioForContainer, defaultBitrateKbps, evenRound, makeDefaultSettings, parseSettingsJson, sanitizeFilename, type ContainerId, type EncodeSettings } from '$lib/settings';
  import { currentDeviceHints, exceedsFfmpegLimit, isResultExpired, maxQueueItems, resultExpiresAt } from '$lib/queueLimits';
  import { deleteAllDrafts, deleteDraft, listDrafts, saveDraft, type DraftListItem, type MeasuredValue } from '$lib/drafts';
  import { MEASURED_UNITS, isLargerThanSource, parseMeasuredInput, summarizeMeasuredClient, type MeasuredUnitId } from '$lib/measured';
  import { formatBytes } from '$lib/format';
  import { detectSubtitlesInFile } from '$lib/subtitleDetect';

  interface Meta { width: number; height: number; duration: number; fps: number; audioChannels?: number; audioTracks?: number }
  interface QueueItem { id: string; file: File; url: string; meta?: Meta; error?: string; route: 'normal' | 'ffmpeg'; routeReason?: string; consentExempt?: boolean; sample?: boolean; status: 'waiting' | 'processing' | 'done' | 'skipped' | 'failed' }
  interface ResultItem { id: string; name: string; url: string; size: number; notices: string[]; effective: string; srcName: string; srcSize: number; completedAt: number; sample?: boolean; settings: EncodeSettings }
  interface SavedSetting { name: string; settings: EncodeSettings; savedAt: number }

  let settings = $state<EncodeSettings>(makeDefaultSettings());
  let queue = $state<QueueItem[]>([]);
  let results = $state<ResultItem[]>([]);
  let selectedId = $state('');
  let encoding = $state(false);
  let cancelRequested = $state(false);
  // 748〜752.A: 一時停止・再開・順序変更・手動スキップ・残りまとめてキャンセル
  let paused = $state(false);
  let currentId = $state('');
  let currentRoute = $state<'normal' | 'ffmpeg'>('normal');
  let skipRequested = false;
  let ffmpegConsented = false;
  let webCodecsSupported = $state(true);
  let rejectCurrent: ((e: Error) => void) | null = null;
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
  let features = $state<{ turnstile: boolean; turnstileSiteKey: string | null; capacity?: { known: boolean; guestStopped: boolean } | null }>({ turnstile: false, turnstileSiteKey: null });
  let remainingPosts = $state<number | null>(null);
  // AI提案・診断（109.B/110.A/108.B/135.A）。履歴は残さない（447.A/543.A）。
  let aiPurpose = $state('画質と容量のバランス');
  let proposals = $state<Proposal[]>([]);
  let aiError = $state('');
  let aiInvalidRaw = $state('');
  let aiRunning = $state(false);
  let previousSettings = $state<EncodeSettings | null>(null);
  let diagnosis = $state('');
  let diagnosisOriginal = $state('');
  let diagnosisTranslated = $state(false);
  let lastFailure = $state<{ message: string; code: string } | null>(null);
  let askAiDismissed = $state(false);
  let shareError = $state('');
  // 投稿画面・下書き（285〜300・360〜374）。入口は投稿画面のみ（369.B）。
  let postOpen = $state(false);
  let postStep = $state<'edit' | 'confirm'>('edit');
  let postTitle = $state('');
  let postDescription = $state('');
  let postSettings = $state<EncodeSettings>(makeDefaultSettings());
  let postMeasured = $state<MeasuredValue[]>([]);
  let measuredInput = $state('');
  let measuredUnit = $state<MeasuredUnitId>('MiB');
  let measuredInputError = $state('');
  let editingDraftId = $state('');
  let draftItems = $state<DraftListItem[]>([]);
  let draftNotice = $state('');
  let draftError = $state('');
  // サンプル動画・対応確認テスト（690.B/695〜704/835.A）
  let sampleLoading = $state(false);
  let compatRunning = $state(false);
  let compatProgress = $state(0);
  let compatResult = $state('');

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
    // 145.B: WebCodecs非対応ブラウザではffmpeg.wasmで処理する
    webCodecsSupported = typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';
    if (!webCodecsSupported) notices = [...notices, 'このブラウザはWebCodecsに対応していないため、ffmpeg.wasmで処理します（145.B）。使う前に警告と承諾を確認します。'];
    void initAiState();
    try {
      const pending = sessionStorage.getItem('bvth-pending-settings');
      if (pending) {
        sessionStorage.removeItem('bvth-pending-settings');
        const parsed = parseSettingsJson(pending);
        settings = parsed.settings; keepRes = !parsed.settings.width; bitrateTouched = true;
        notices = [...notices, '互換変換候補の設定を読み込みました。内容を確認してからエンコードしてください。'];
      }
    } catch { /* 壊れた受け渡しは無視 */ }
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
  $effect(() => { // 827.B: 完了ファイルは30分で消える
    const timer = setInterval(() => {
      const now = Date.now();
      const expired = results.filter(r => isResultExpired(r.completedAt, now));
      if (!expired.length) return;
      for (const r of expired) URL.revokeObjectURL(r.url);
      results = results.filter(r => !isResultExpired(r.completedAt, now));
      notices = [...notices, `完了から30分が過ぎたため、${expired.map(r => r.name).join('、')} を消しました（827.B）。`];
    }, 30_000);
    return () => clearInterval(timer);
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
      const audioTracks = await input.getAudioTracks().catch(() => []);
      let audioChannels: number | undefined;
      if (audioTracks.length) {
        try { audioChannels = Math.max(...await Promise.all(audioTracks.map(t => t.getNumberOfChannels()))); } catch {}
      }
      const duration = await input.computeDuration().catch(() => 0);
      if (!vt) return { width: 0, height: 0, duration, fps: 0, audioChannels, audioTracks: audioTracks.length };
      const width = await vt.getDisplayWidth(); const height = await vt.getDisplayHeight();
      let fps = 30;
      try { const fr = await (vt as unknown as { computeFrameRate?: () => Promise<number> }).computeFrameRate?.(); if (fr && fr > 0) fps = fr; } catch {}
      return { width, height, duration, fps, audioChannels, audioTracks: audioTracks.length };
    } catch { return undefined; }
  }
  // 732.A: フォルダをドロップしたら中のファイルを取り込む（入れ子フォルダも辿る）。
  async function filesFromDrop(dt: DataTransfer | null): Promise<File[]> {
    if (!dt) return [];
    const entries = Array.from(dt.items ?? [])
      .map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
      .filter((e): e is FileSystemEntry => Boolean(e));
    if (!entries.length) return Array.from(dt.files ?? []);
    const out: File[] = [];
    const walk = async (entry: FileSystemEntry): Promise<void> => {
      if (entry.isFile) {
        const file = await new Promise<File | null>((resolve) =>
          (entry as FileSystemFileEntry).file(resolve, () => resolve(null))
        );
        if (file) out.push(file);
      } else if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        // readEntriesは分割して返ることがあるため空になるまで読む。
        for (;;) {
          const batch = await new Promise<FileSystemEntry[]>((resolve) =>
            reader.readEntries(resolve, () => resolve([]))
          );
          if (!batch.length) break;
          for (const child of batch) await walk(child);
        }
      }
    };
    for (const entry of entries) await walk(entry);
    return out.length ? out : Array.from(dt.files ?? []);
  }
  async function addFiles(list: FileList | File[] | null, options: { sample?: boolean } = {}) {
    if (!list?.length) return;
    for (const file of Array.from(list)) {
      if (queue.some(q => q.file.name === file.name && q.file.size === file.size && q.file.lastModified === file.lastModified)) { notices = [...notices, `重複するファイルのため追加しませんでした: ${file.name}`]; continue; }
      const meta = await probe(file);
      // 148.A: キューの上限はデバイス・解像度で変える
      const limit = maxQueueItems(currentDeviceHints(), meta?.width ?? effW, meta?.height ?? effH);
      if (queue.filter(q => q.status === 'waiting' || q.status === 'processing').length >= limit) {
        notices = [...notices, `キューの上限（${limit}件、この端末と解像度での上限）に達しているため追加しませんでした: ${file.name}`];
        continue;
      }
      // 895.A/907.A: 通常経路で字幕を検出したら、警告・承諾なしで自動でffmpeg経路へ回す。
      let subtitleRoute = false;
      if (webCodecsSupported && meta) {
        try { subtitleRoute = (await detectSubtitlesInFile(file)).length > 0; } catch { subtitleRoute = false; }
      }
      // 144.B/145.B: Mediabunny対応外、またはWebCodecs非対応ならffmpeg.wasm経路
      const useFfmpeg = !webCodecsSupported || !meta || subtitleRoute;
      const routeReason = subtitleRoute
        ? '字幕を検出したためffmpeg.wasmで処理します（895.A）'
        : !webCodecsSupported
          ? 'WebCodecs非対応ブラウザのためffmpeg.wasmで処理します（145.B）'
          : !meta
            ? 'Mediabunnyで解析できない形式のためffmpeg.wasmで処理します（144.B）'
            : undefined;
      // 157.A: ffmpeg.wasm経路は2GBまで。通常経路は制限なし（155修正）
      const error = useFfmpeg && exceedsFfmpegLimit(file.size)
        ? 'ffmpeg.wasm経路では入力ファイルは2GBまでです。このファイルは上限を超えているため処理できません（157.A）。'
        : undefined;
      const item: QueueItem = { id: crypto.randomUUID(), file, url: URL.createObjectURL(file), meta, error, route: useFfmpeg ? 'ffmpeg' : 'normal', routeReason, consentExempt: subtitleRoute, sample: options.sample, status: 'waiting' };
      queue = [...queue, item];
      if (routeReason && !error && !subtitleRoute) notices = [...notices, `${file.name}: ${routeReason}。開始前に遅い・重い旨の警告と承諾を確認します。`];
      else if (subtitleRoute && !error) notices = [...notices, `${file.name}: ${routeReason}。`];
      if (!selectedId) selectedId = item.id;
    }
    if (!bitrateTouched && firstMeta) settings.bitrateKbps = defaultBitrateKbps(effW, effH, effFps, settings.videoCodec);
  }
  function removeItem(id: string) {
    const item = queue.find(q => q.id === id);
    if (item?.status === 'processing') return;
    queue = queue.filter(q => q.id !== id);
    if (selectedId === id) selectedId = queue[0]?.id ?? '';
  }
  function moveItem(id: string, dir: number) {
    // 750.A: 処理中でも次以降のファイルの順序は変えられる。処理中のファイル自体は動かさない。
    const i = queue.findIndex(q => q.id === id); const j = i + dir;
    if (i < 0 || j < 0 || j >= queue.length) return;
    if (queue[i].status === 'processing' || queue[j].status === 'processing') return;
    const next = [...queue]; [next[i], next[j]] = [next[j], next[i]]; queue = next;
  }
  const selected = $derived(queue.find(q => q.id === selectedId));

  function resultName(item: QueueItem, useSettings: EncodeSettings) {
    const base = item.file.name.replace(/\.[^.]+$/, '');
    const title = sanitizeFilename(useSettings.name.trim() || autoTitle(useSettings, { width: item.meta?.width ?? 0, height: item.meta?.height ?? 0, fps: item.meta?.fps ?? 0 }));
    return `${sanitizeFilename(base)}_${title}.${useSettings.container}`;
  }
  async function encodeOneNormal(item: QueueItem, jobId: string, useSettings: EncodeSettings): Promise<ResultItem> {
    const w = getWorker();
    return new Promise((resolve, reject) => {
      rejectCurrent = reject;
      const onMsg = (ev: MessageEvent) => {
        const m = ev.data;
        if (m.id !== jobId) return;
        if (m.type === 'progress') { progress = m.progress ?? 0; if (m.notices?.length) notices = [...notices, ...m.notices.filter((n: string) => !notices.includes(n))]; }
        else if (m.type === 'paused') { paused = true; }
        else if (m.type === 'resumed') { paused = false; }
        else if (m.type === 'done') {
          w.removeEventListener('message', onMsg); rejectCurrent = null;
          const blob = new Blob([m.buffer], { type: m.mime });
          const eff = m.effective?.bitrateMode === 'quantizer' ? `QP${m.effective.quantizer}` : `${m.effective?.bitrateMode} ${m.effective?.bitrateKbps}kbps`;
          resolve({ id: jobId, name: resultName(item, useSettings), url: URL.createObjectURL(blob), size: blob.size, notices: m.notices ?? [], effective: `${CODECS[useSettings.videoCodec].label} ${eff} / ${String(m.effective?.audioCodec ?? '').toUpperCase()}`, srcName: item.file.name, srcSize: item.file.size, completedAt: Date.now(), sample: item.sample, settings: { ...useSettings } });
        } else if (m.type === 'error') { w.removeEventListener('message', onMsg); rejectCurrent = null; reject(Object.assign(new Error(m.message), { code: m.code })); }
      };
      w.addEventListener('message', onMsg);
      w.postMessage({ id: jobId, file: item.file, settings: { ...useSettings, quantizer: clampQuantizer(useSettings.videoCodec, useSettings.quantizer) }, srcMeta: { width: item.meta?.width ?? useSettings.width ?? 0, height: item.meta?.height ?? useSettings.height ?? 0, fps: item.meta?.fps ?? 30 } });
    });
  }
  async function encodeOneFfmpeg(item: QueueItem, jobId: string, useSettings: EncodeSettings): Promise<ResultItem> {
    // 動的読み込みで初期バンドルに含めない
    const { encodeWithFfmpeg } = await import('$lib/ffmpegEncode');
    return new Promise((resolve, reject) => {
      rejectCurrent = reject;
      encodeWithFfmpeg(item.file, { ...useSettings, quantizer: clampQuantizer(useSettings.videoCodec, useSettings.quantizer) }, {
        srcAudioChannels: item.meta?.audioChannels,
        onProgress: (p) => { progress = p; },
        onNotice: (message) => { notices = [...notices, message]; }
      }).then((r) => {
        rejectCurrent = null;
        const eff = r.effective.bitrateMode === 'quantizer' ? `QP${r.effective.quantizer}` : `${r.effective.bitrateMode} ${r.effective.bitrateKbps}kbps`;
        resolve({ id: jobId, name: resultName(item, useSettings), url: URL.createObjectURL(r.blob), size: r.blob.size, notices: r.notices, effective: `${CODECS[useSettings.videoCodec].label} ${eff} / ${r.effective.audioCodec.toUpperCase()}（ffmpeg.wasm）`, srcName: item.file.name, srcSize: item.file.size, completedAt: Date.now(), sample: item.sample, settings: { ...useSettings } });
      }).catch((e) => { rejectCurrent = null; reject(e); });
    });
  }
  function encodeOne(item: QueueItem, jobId: string, useSettings: EncodeSettings = settings): Promise<ResultItem> {
    return item.route === 'ffmpeg' ? encodeOneFfmpeg(item, jobId, useSettings) : encodeOneNormal(item, jobId, useSettings);
  }
  async function confirmFfmpegUse(items: QueueItem[]): Promise<boolean> {
    // 907.A: 字幕検出による自動経路は警告・承諾を挟まない。
    const ffmpegItems = items.filter(q => q.route === 'ffmpeg' && !q.consentExempt);
    if (!ffmpegItems.length || ffmpegConsented) return true;
    // 144.B: 使う前に遅い・重い旨を警告して、承諾してから使う
    const ok = confirm(
      `ffmpeg.wasmで処理するファイルが${ffmpegItems.length}件あります（${ffmpegItems.map(q => q.file.name).join('、')}）。\n` +
      'ffmpeg.wasmは通常経路より大幅に遅く、メモリを多く使います。初回は約32MBの読み込みも必要です。入力は2GBまでです。\n' +
      '承諾してffmpeg.wasmを使いますか？（承諾しない場合、そのファイルは飛ばします）'
    );
    if (ok) ffmpegConsented = true;
    return ok;
  }
  async function startEncode() {
    if (encoding) return;
    const targets = queue.filter(q => !q.error && q.status === 'waiting');
    if (!targets.length) return;
    if (!(await confirmFfmpegUse(targets))) {
      queue = queue.map(q => q.route === 'ffmpeg' && !q.consentExempt && q.status === 'waiting' ? { ...q, status: 'skipped' as const } : q);
      notices = [...notices, 'ffmpeg.wasmの使用を承諾しなかったため、対象ファイルを飛ばしました。'];
      if (!queue.some(q => !q.error && q.status === 'waiting')) return;
    }
    encoding = true; cancelRequested = false; paused = false; errorMsg = '';
    lastFailure = null; askAiDismissed = false; diagnosis = '';
    // 54.C: エンコード開始時にWebLLMをアンロードしてGPUメモリを解放する。
    try { const { unloadLocalAi } = await import('$lib/localAi'); await unloadLocalAi(); } catch {}
    startedAt = Date.now(); timer = setInterval(() => (elapsed = Math.floor((Date.now() - startedAt) / 1000)), 500);
    try {
      // 158.A: 複数ファイルは1件ずつ順番に処理する。750.A: 順序はその時点のキュー順に従う。
      for (;;) {
        if (cancelRequested) break;
        const item = queue.find(q => !q.error && q.status === 'waiting');
        if (!item) break;
        currentId = item.id; currentName = item.file.name; currentRoute = item.route; selectedId = item.id;
        queue = queue.map(q => q.id === item.id ? { ...q, status: 'processing' as const } : q);
        skipRequested = false;
        try {
          const r = await encodeOne(item, crypto.randomUUID());
          queue = queue.map(q => q.id === item.id ? { ...q, status: 'done' as const } : q);
          results = [...results, r];
          if (r.notices.length) notices = [...notices, ...r.notices];
          // 115.B/342.A: 完了順に自動ダウンロード（ブロック時は下のボタンで再ダウンロード可）
          const a = document.createElement('a'); a.href = r.url; a.download = r.name; document.body.appendChild(a); a.click(); a.remove();
        } catch (e) {
          if (skipRequested) {
            queue = queue.map(q => q.id === item.id ? { ...q, status: 'skipped' as const } : q);
            notices = [...notices, `手動でスキップしました: ${item.file.name}（751.A）`];
          } else if (cancelRequested) {
            queue = queue.map(q => q.id === item.id ? { ...q, status: 'waiting' as const } : q);
            break;
          } else {
            queue = queue.map(q => q.id === item.id ? { ...q, status: 'failed' as const } : q);
            const code = (e as { code?: string }).code ?? 'encode_failed';
            lastFailure = { message: (e as Error).message, code };
            askAiDismissed = false;
            notices = [...notices, `エンコードに失敗したため飛ばしました: ${(e as Error).message} (${code})`];
          }
        }
        progress = 0; paused = false;
      }
      if (!cancelRequested && results.length && 'Notification' in window && Notification.permission === 'granted') new Notification('エンコードが完了しました', { body: results.map(r => r.name).join('、') });
    } finally {
      encoding = false; clearInterval(timer); currentName = ''; currentId = ''; paused = false;
    }
  }
  function pauseEncode() {
    if (!encoding || paused) return;
    if (currentRoute === 'ffmpeg') { notices = [...notices, 'ffmpeg.wasm経路では一時停止できません。スキップまたはキャンセルはできます。']; return; }
    worker?.postMessage({ type: 'pause', id: '' });
    // Workerからの paused 通知でも更新されるが、表示は即時反映する
    paused = true;
  }
  function resumeEncode() {
    if (!encoding || !paused) return;
    worker?.postMessage({ type: 'resume', id: '' });
    paused = false;
  }
  async function stopCurrent() {
    if (currentRoute === 'ffmpeg') {
      const { terminateFfmpeg } = await import('$lib/ffmpegEncode');
      terminateFfmpeg();
    } else {
      worker?.terminate(); worker = null;
    }
    rejectCurrent?.(Object.assign(new Error('キャンセルされました'), { code: 'cancelled' }));
    rejectCurrent = null;
  }
  function skipCurrent() {
    if (!encoding) return;
    // 751.A: 処理中のファイルは手動でもスキップできる
    skipRequested = true;
    void stopCurrent();
  }
  function cancelEncode() {
    // 752.A: 残りのファイルはまとめてキャンセルできる。333.A: キャンセル時は確認を出す。
    if (confirm('エンコードをキャンセルしますか？処理中の出力は捨てられ、残りのファイルも処理しません。')) {
      cancelRequested = true;
      void stopCurrent();
    }
  }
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
  function refreshDrafts() {
    try { draftItems = listDrafts(); } catch (e) { draftError = `下書き一覧を読み込めませんでした: ${(e as Error).message}`; }
  }
  function openPostPanel(result?: ResultItem) {
    // 359.B: 投稿はエンコード完了からだけ。698.A: サンプルの結果は投稿できない。
    if (result?.sample) { notices = [...notices, 'サンプル動画の結果は投稿できません（698.A）。']; return; }
    postSettings = { ...(result?.settings ?? settings) };
    // 765.B: 自動生成タイトルは投稿画面を開いたときに作る。122.A: 生成後に編集できる。
    postTitle = postSettings.name.trim() || autoTitle(postSettings, { width: effW, height: effH, fps: effFps });
    postDescription = '';
    // 246.A: 完了画面から投稿へ進んだとき実測値は自動で入る。消すこともできる。
    postMeasured = results.filter(r => !r.sample).map(r => ({ sizeBytes: r.size, sourceSizeBytes: r.srcSize }));
    editingDraftId = '';
    postStep = 'edit';
    draftNotice = ''; draftError = '';
    refreshDrafts();
    postOpen = true;
  }
  function saveCurrentDraft(auto = false): boolean {
    // 366.B: 自動保存はしない（DB障害時の285.Bを除く）。364.A/365.A: ボタンで保存し、保存したと出す。
    try {
      const saved = saveDraft({
        id: editingDraftId || undefined,
        title: postTitle.trim() || autoTitle(postSettings, { width: effW, height: effH, fps: effFps }),
        description: postDescription,
        settings: postSettings,
        measured: postMeasured
      });
      editingDraftId = saved.id;
      refreshDrafts();
      draftNotice = auto
        ? '投稿できなかったため、投稿内容を下書きとしてブラウザに残しました（285.B）。自動では投稿しません（286.A）。'
        : '下書きに保存しました。';
      draftError = '';
      return true;
    } catch (e) {
      // 300.A: 保存できなかったと出す。古い下書きは消さない。
      draftError = `下書きを保存できませんでした: ${(e as Error).message}。古い下書きは消えていません。`;
      return false;
    }
  }
  function openDraft(item: DraftListItem) {
    // 373.A: 壊れた下書きはエラーを出して残す
    if (!item.draft) { draftError = item.error ?? 'この下書きは開けません。'; return; }
    // 372.A/295.A: 下書きを開いたらそのまま続きを編集できる
    editingDraftId = item.draft.id;
    postTitle = item.draft.title;
    postDescription = item.draft.description;
    postSettings = { ...item.draft.settings };
    postMeasured = item.draft.measured.map(m => ({ ...m }));
    postStep = 'edit';
    draftNotice = `下書き「${item.draft.title}」を開きました。`;
    draftError = '';
  }
  function removeDraft(id: string) {
    // 296.B: 下書きの削除は確認なしで消す
    try {
      deleteDraft(id);
      if (editingDraftId === id) editingDraftId = '';
      refreshDrafts();
      draftNotice = '下書きを削除しました。';
    } catch (e) { draftError = `下書きを削除できませんでした: ${(e as Error).message}`; }
  }
  function removeAllDrafts() {
    // 374.B: 下書きはまとめて全部消せる
    if (!confirm('下書きをすべて削除しますか？')) return;
    try {
      deleteAllDrafts();
      editingDraftId = '';
      refreshDrafts();
      draftNotice = '下書きをすべて削除しました。';
    } catch (e) { draftError = `下書きを削除できませんでした: ${(e as Error).message}`; }
  }
  function addMeasured() {
    // 355.A: 自動で入った分以外も手で入れられる。357.A/510.A/715.A: 単位を選んで小数入力。
    const bytes = parseMeasuredInput(measuredInput, measuredUnit);
    if (bytes === null) { measuredInputError = '実測値は0より大きい数で入力してください（0は入力できません）。'; return; }
    measuredInputError = '';
    postMeasured = [...postMeasured, { sizeBytes: bytes }];
    measuredInput = '';
  }
  function validatePost(): string {
    if (postTitle.trim().length > 100) return '投稿タイトルは100文字までです。';
    if (postDescription.length > 200) return '説明は200文字までです。';
    // 353.B: 投稿の説明には絵文字を使えない
    if (/\p{Extended_Pictographic}/u.test(postDescription)) return '説明に絵文字は使えません。';
    return '';
  }
  async function sharePreset() {
    const validation = validatePost();
    if (validation) { shareError = validation; errorMsg = validation; return; }
    sharing = true;
    try {
      // 認証済み投稿は再認証を要求し、失効時にゲストへ自動切替しない（53.A）。
      // 294.A: 下書きから投稿するときもTurnstileとレート制限は通常通り通す。
      const intent = authenticated ? 'openrouter' : 'guest';
      const res = await fetch('/api/presets', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-guest-id': guestId },
        body: JSON.stringify({
          title: postTitle.trim() || autoTitle(postSettings, { width: effW, height: effH, fps: effFps }),
          description: postDescription.trim(),
          settings: { ...postSettings, name: postSettings.name.trim() },
          measured: postMeasured,
          intent,
          ...(intent === 'guest' ? { turnstileToken: captchaToken } : {})
        })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (body?.error?.code === 'turnstile_failed' || body?.error?.code === 'turnstile_required') captchaToken = '';
        throw Object.assign(new Error(body?.error?.message ?? `投稿に失敗しました (${res.status})`), { code: body?.error?.code ?? 'post_failed', status: res.status });
      }
      if (typeof body?.remaining === 'number') remainingPosts = body.remaining;
      // 367.A: 下書きから投稿したら、その下書きは消える
      if (editingDraftId) { try { deleteDraft(editingDraftId); } catch {} editingDraftId = ''; refreshDrafts(); }
      notices = [...notices, `共有プリセット「${body?.post?.title ?? ''}」を公開しました（${body?.authorType === 'openrouter' ? 'OpenRouter認証済み' : 'ゲスト'}）。`];
      postOpen = false;
      // 241.A: 投稿後は投稿した詳細ページへ行く
      if (body?.post?.id) location.assign(`/presets/${encodeURIComponent(body.post.id)}`);
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      const status = (e as { status?: number }).status ?? 0;
      shareError = (e as Error).message;
      errorMsg = `プリセット投稿に失敗しました: ${(e as Error).message}`;
      // 285.B: DB障害で投稿できないときは投稿内容を下書きとして残す。286.A: 自動投稿しない。
      // 363.A: それ以外の失敗でも入力内容はそのまま残る。
      if (status >= 500 || code === 'database_not_configured' || e instanceof TypeError) {
        saveCurrentDraft(true);
      }
      postStep = 'edit';
    } finally { sharing = false; }
  }
  async function loadSample(kind: 'trial' | 'test-pattern') {
    // 695.A: サンプル動画はアプリに同梱する。試用はCC0自然映像、対応確認はテストパターン。
    sampleLoading = true;
    try {
      const url = kind === 'trial' ? '/samples/sample-trial.mp4' : '/samples/sample-test-pattern.mp4';
      const res = await fetch(url);
      if (!res.ok) throw new Error(`サンプル動画を取得できませんでした (${res.status})`);
      const blob = await res.blob();
      const file = new File([blob], kind === 'trial' ? 'sample-trial.mp4' : 'sample-test-pattern.mp4', { type: 'video/mp4' });
      await addFiles([file], { sample: true });
      notices = [...notices, kind === 'trial'
        ? '試用サンプル動画（CC0の自然映像、720p・5秒・音声付き）をキューに入れました。結果はダウンロードできますが投稿はできません。'
        : 'テストパターンのサンプル動画をキューに入れました。結果はダウンロードできますが投稿はできません。'];
    } catch (e) {
      errorMsg = (e as Error).message;
    } finally { sampleLoading = false; }
  }
  async function runCompatTest() {
    // 690.B/699.A: 短い動画を実際にエンコードして確かめる。701.A: ボタンを押したときだけ。
    // 703.A: 設定は既定。702.B: 結果は残さない（保存しない）。704.A: 進捗を出す。
    if (compatRunning || encoding) return;
    compatRunning = true; compatProgress = 0; compatResult = '';
    try {
      const res = await fetch('/samples/sample-test-pattern.mp4');
      if (!res.ok) throw new Error(`テストパターンを取得できませんでした (${res.status})`);
      const blob = await res.blob();
      const file = new File([blob], 'sample-test-pattern.mp4', { type: 'video/mp4' });
      const meta = await probe(file);
      const item: QueueItem = {
        id: crypto.randomUUID(), file, url: '', meta,
        route: webCodecsSupported && meta ? 'normal' : 'ffmpeg',
        sample: true, status: 'processing'
      };
      if (item.route === 'ffmpeg' && !(await confirmFfmpegUse([item]))) {
        compatResult = '対応確認を中止しました（ffmpeg.wasmの使用を承諾しなかったため）。';
        return;
      }
      const savedProgress = progress;
      const timer = setInterval(() => { compatProgress = progress; }, 200);
      try {
        const r = await encodeOne(item, crypto.randomUUID(), makeDefaultSettings());
        URL.revokeObjectURL(r.url);
        compatResult = `対応しています。既定設定（H.264+AAC、QP28）でテストパターン（720p・5秒）をエンコードできました。出力 ${fmtSize(r.size)}。${r.notices.length ? ' ' + r.notices.join(' ') : ''}`;
      } finally {
        clearInterval(timer);
        progress = savedProgress;
      }
    } catch (e) {
      // 700.A: 対応かどうかと理由を出す
      compatResult = `対応していません。理由: ${(e as Error).message} [${(e as { code?: string }).code ?? 'encode_failed'}]`;
    } finally {
      compatRunning = false;
    }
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
  async function requestProposals(fixRaw = '') {
    aiRunning = true; aiError = '';
    try {
      const translate = translationEnabled(currentModelId());
      const meta = firstMeta ? { width: firstMeta.width, height: firstMeta.height, fps: firstMeta.fps, durationSec: firstMeta.duration } : null;
      const messages = fixRaw
        ? [
            { role: 'system' as const, content: '前回の回答は不正でした。ちょうど3件の提案を、指定形式のJSONのみで返し直してください。理由は' + (translate ? '英語' : '日本語') + 'で書いてください。' },
            { role: 'user' as const, content: `不正だった回答:\n${fixRaw}\n現在の設定: ${JSON.stringify(settings)}\n目的: ${aiPurpose}` }
          ]
        : proposalPrompt(settings, meta, aiPurpose, translate);
      const r = await runAi({ title: fixRaw ? 'AI修正依頼の送信確認' : 'AI設定提案の送信確認', messages, structured: true });
      try {
        proposals = parseProposals(r.text);
        aiInvalidRaw = '';
        if (translate) {
          // 660.A: 提案の理由は日本語で出す（翻訳失敗時は原文のまま 664.A）。
          try {
            const ja = await runAi({
              title: '提案理由の翻訳確認', skipConfirm: true,
              messages: [
                { role: 'system', content: 'Translate each numbered line into Japanese. Keep the numbering. Output only the translations.' },
                { role: 'user', content: proposals.map((p, i) => `${i + 1}. ${p.reason}`).join('\n') }
              ]
            });
            const lines = ja.text.split('\n').map((l) => l.replace(/^\d+[.、]\s*/, '').trim()).filter(Boolean);
            if (lines.length === proposals.length) proposals = proposals.map((p, i) => ({ ...p, reason: lines[i] }));
          } catch { /* 原文のまま */ }
        }
      } catch (e) {
        // 33.B/40.C: 不正箇所を提示し、追加確認を得てから修正依頼できる（回数上限なし）。
        aiInvalidRaw = r.text;
        aiError = `${(e as Error).message} [${(e as { code?: string }).code ?? 'ai_invalid'}]`;
      }
    } catch (e) {
      aiError = `${(e as Error).message} [${(e as { code?: string }).code ?? 'ai_failed'}]`;
    } finally { aiRunning = false; }
  }
  function applyProposal(p: Proposal) {
    const diff = settingsDiff(settings, p.settings);
    // 446.A: 提案を選んだら確認を出してから設定に反映する。自動エンコードはしない。
    if (!confirm(`この提案を現在の設定に反映しますか？\n${diff.length ? diff.join('\n') : '現在の設定と同じです'}\n理由: ${p.reason}`)) return;
    previousSettings = { ...settings };
    settings = { ...p.settings };
    keepRes = !settings.width; bitrateTouched = true;
    notices = [...notices, 'AI提案を設定に反映しました。内容を確認してからエンコードしてください。'];
  }
  function undoProposal() {
    if (!previousSettings) return;
    settings = previousSettings; previousSettings = null;
    keepRes = !settings.width;
    notices = [...notices, 'AI提案を適用する前の設定に戻しました。'];
  }
  async function requestDiagnosis() {
    if (!lastFailure) return;
    aiRunning = true; aiError = '';
    try {
      const r = await runAi({
        title: 'AI診断の送信確認',
        messages: diagnosisPrompt('エンコード失敗', lastFailure.message, lastFailure.code,
          `設定: ${JSON.stringify(settings)} / 元動画: ${firstMeta ? `${firstMeta.width}×${firstMeta.height} ${firstMeta.fps}fps` : '不明'}（ファイル名は含みません）`,
          translationEnabled(currentModelId()))
      });
      diagnosis = r.text; diagnosisOriginal = r.originalText ?? ''; diagnosisTranslated = r.translated;
    } catch (e) {
      aiError = `${(e as Error).message} [${(e as { code?: string }).code ?? 'ai_failed'}]`;
    } finally { aiRunning = false; }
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
    ondrop={(e) => { e.preventDefault(); dragging = false; dragDepth = 0; void filesFromDrop(e.dataTransfer).then((files) => addFiles(files)); }}
    style="border-style:dashed;outline:{dragging ? '3px solid var(--accent)' : 'none'}">
    <p>{dragging ? 'ここにドロップしてください' : 'ファイルをドラッグ＆ドロップ、貼り付け、またはボタンから選んでください。フォルダをドロップした場合は中のファイルを取り込みます。'}</p>
    <label>ファイルを選ぶ <input type="file" accept="video/*,audio/*,.mkv,.mov,.webm,.mp4" multiple onchange={(e) => void addFiles(e.currentTarget.files)} /></label>
    <p style="display:flex;gap:.6rem;flex-wrap:wrap">
      <button class="secondary" type="button" disabled={sampleLoading || encoding} onclick={() => void loadSample('trial')}><span class="material-symbols-rounded">play_circle</span> 試用サンプル動画で試す</button>
      <button class="secondary" type="button" disabled={compatRunning || encoding} onclick={() => void runCompatTest()}><span class="material-symbols-rounded">fact_check</span> {compatRunning ? '対応確認テスト中…' : '対応確認テストを実行する'}</button>
    </p>
    <p class="hint">試用サンプルはCC0の自然映像（Saltstraumenの潮流、Wikimedia Commons、720p・5秒・音声付きMP4）です。対応確認テストはテストパターンのサンプル動画を既定設定で実際にエンコードして確かめます。結果は保存しません。サンプルの結果はダウンロードできますが投稿はできません。</p>
    {#if compatRunning}<progress value={compatProgress} max="1" style="width:100%" aria-label="対応確認テストの進捗"></progress><p>{Math.round(compatProgress * 100)}%</p>{/if}
    {#if compatResult}<p role="status"><span class="material-symbols-rounded">info</span> 対応確認テスト結果: {compatResult}</p>{/if}
    {#if queue.length}<p class="hint">合計: {fmtSize(totalSize)} / 長さ {fmtTime(totalDuration)}（{queue.length}件、1件ずつ順番に処理します）</p>{/if}
  </div>
  <p><button class="secondary" disabled={!queue.some(q => q.status === 'waiting')} onclick={() => (queue = queue.filter(q => q.status === 'processing'))}>すべてのファイルを取り消す</button></p>
  <ul>
    {#each queue as q (q.id)}
      <li style="margin:.4rem 0">
        <button class="secondary" onclick={() => (selectedId = q.id)} aria-pressed={selectedId === q.id}>{q.file.name}</button>
        <span class="hint">{fmtSize(q.file.size)}{q.meta ? ` / ${q.meta.width}×${q.meta.height} / ${fmtTime(q.meta.duration)}` : ''}{q.meta?.audioTracks ? ` / 音声${q.meta.audioTracks}トラック` : ''}</span>
        {#if q.route === 'ffmpeg'}<span class="warn"> ffmpeg.wasm経路</span>{/if}
        {#if q.sample}<span class="hint"> サンプル</span>{/if}
        {#if q.status === 'processing'}<span class="hint"> 処理中</span>{:else if q.status === 'done'}<span class="hint"> 完了</span>{:else if q.status === 'skipped'}<span class="hint"> スキップ済み</span>{:else if q.status === 'failed'}<span class="err"> 失敗</span>{/if}
        {#if q.error}<span class="err"> {q.error}</span>{/if}
        <button class="secondary" disabled={q.status === 'processing'} onclick={() => moveItem(q.id, -1)} aria-label="上に移動"><span class="material-symbols-rounded">arrow_upward</span></button>
        <button class="secondary" disabled={q.status === 'processing'} onclick={() => moveItem(q.id, 1)} aria-label="下に移動"><span class="material-symbols-rounded">arrow_downward</span></button>
        <button class="secondary" disabled={q.status === 'processing'} onclick={() => removeItem(q.id)} aria-label="取り消す"><span class="material-symbols-rounded">close</span> 取り消す</button>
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

  <label for="ach">音声チャンネル</label>
  <select id="ach" disabled={encoding} value={settings.audioChannels ?? ''} onchange={(e) => (settings.audioChannels = e.currentTarget.value ? Number(e.currentTarget.value) : null)}>
    <option value="">元のまま</option>
    <option value="2">ステレオ（2ch）へダウンミックス</option>
    <option value="1">モノラル（1ch）へダウンミックス</option>
  </select>
  <p class="hint">チャンネル数は元のままが既定です。ダウンミックス方向のみ対応し、増やす方向はしません（モノラルをステレオ化しません）。</p>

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


<section aria-labelledby="ai-h" class="panel">
  <h2 id="ai-h"><span class="material-symbols-rounded">smart_toy</span> AI設定提案・診断</h2>
  <AiStatus compact />
  <label>目的
    <select bind:value={aiPurpose} disabled={encoding}>
      <option>画質と容量のバランス</option>
      <option>容量をできるだけ小さく</option>
      <option>画質をできるだけ高く</option>
      <option>再生互換性を最優先</option>
      <option>エンコード速度を優先</option>
    </select>
  </label>
  <p style="display:flex;gap:.6rem;flex-wrap:wrap">
    <button type="button" disabled={aiRunning || aiState.busy || encoding} onclick={() => void requestProposals()}>
      <span class="material-symbols-rounded">auto_awesome</span> {aiRunning ? 'AIが応答中です…' : 'AIに設定を提案してもらう'}
    </button>
    {#if previousSettings}<button class="secondary" type="button" onclick={undoProposal}>提案適用前の設定に戻す</button>{/if}
  </p>
  <p class="hint">ボタンで求めたときだけ提案します。理由付きで3件出し、確認してから反映します。元動画の情報（解像度・fps・長さ）は送る前に確認します。ファイル名と動画本体は送りません。</p>
  {#if aiError}
    <p class="err" role="alert">{aiError}</p>
    <p style="display:flex;gap:.6rem;flex-wrap:wrap">
      <button class="secondary" type="button" disabled={aiRunning} onclick={() => void requestProposals()}>再試行する</button>
      {#if aiInvalidRaw}<button class="secondary" type="button" disabled={aiRunning} onclick={() => void requestProposals(aiInvalidRaw)}>AIに修正を依頼する（送信前に確認します）</button>{/if}
    </p>
    {#if aiInvalidRaw}<details><summary>不正だったAIの回答</summary><pre style="white-space:pre-wrap">{aiInvalidRaw}</pre></details>{/if}
  {/if}
  {#each proposals as p, i}
    <div class="panel" style="margin:.6rem 0">
      <h3>提案{i + 1}: {autoTitle(p.settings, { width: effW, height: effH, fps: effFps })}</h3>
      <p>{p.reason}</p>
      {#each settingsDiff(settings, p.settings) as d}<p class="hint" style="margin:.1rem 0">{d}</p>{/each}
      {#each p.notices as n}<p class="warn">{n}</p>{/each}
      <p><button type="button" disabled={encoding} onclick={() => applyProposal(p)}>この提案を確認して反映する</button></p>
    </div>
  {/each}
  {#if lastFailure && !askAiDismissed}
    <div class="panel" role="alert">
      <p>エンコードに失敗しました: {lastFailure.message} [{lastFailure.code}]</p>
      <p><strong>AIに尋ねますか？</strong></p>
      <p style="display:flex;gap:.6rem;flex-wrap:wrap">
        <button type="button" disabled={aiRunning} onclick={() => void requestDiagnosis()}>はい、AIに診断してもらう</button>
        <button class="secondary" type="button" onclick={() => (askAiDismissed = true)}>いいえ</button>
      </p>
    </div>
  {:else if lastFailure}
    <p><button class="secondary" type="button" disabled={aiRunning} onclick={() => void requestDiagnosis()}>
      <span class="material-symbols-rounded">smart_toy</span> AI診断を出す</button></p>
  {/if}
  {#if diagnosis}
    <div class="panel" aria-label="AI診断結果">
      <h3>AI診断結果</h3>
      {#if diagnosisTranslated}<p class="hint">翻訳して表示しています。</p>{/if}
      <p style="white-space:pre-wrap">{diagnosis}</p>
      {#if diagnosisOriginal}<details><summary>翻訳前の原文</summary><p style="white-space:pre-wrap">{diagnosisOriginal}</p></details>{/if}
    </div>
  {/if}
</section>

{#each notices as n}<p class="warn" role="status"><span class="material-symbols-rounded">info</span> {n}</p>{/each}
{#if errorMsg}<p class="err" role="alert">{errorMsg}</p>
  <AiExplain kind={shareError ? '投稿のエラー' : 'エンコード画面のエラー'} message={errorMsg} context="エンコード画面で発生しました（ファイル名は含みません）" />{/if}

<div style="margin:1.2rem 0">
  {#if encoding}
    <p>処理中: {currentName}（{queue.findIndex(q => q.file.name === currentName) + 1}/{queue.length}件目）経過 {fmtTime(elapsed)} / 残り時間の目安 {fmtTime(remaining)}</p>
    <progress value={progress} max="1" style="width:100%;height:1.2rem" aria-label="進捗"></progress>
    <p>{Math.round(progress * 100)}%{#if paused}（一時停止中）{/if}{#if currentRoute === 'ffmpeg'}（ffmpeg.wasm経路）{/if}</p>
    <p style="display:flex;gap:.6rem;flex-wrap:wrap">
      {#if paused}
        <button onclick={resumeEncode}><span class="material-symbols-rounded">play_arrow</span> 再開する</button>
      {:else}
        <button class="secondary" disabled={currentRoute === 'ffmpeg'} onclick={pauseEncode}><span class="material-symbols-rounded">pause</span> 一時停止する</button>
      {/if}
      <button class="secondary" onclick={skipCurrent}><span class="material-symbols-rounded">skip_next</span> このファイルをスキップする</button>
      <button onclick={cancelEncode}><span class="material-symbols-rounded">stop</span> 残りをまとめてキャンセルする</button>
    </p>
    <p class="hint">処理中でも次以降のファイルの順序は変えられます。一時停止は止めた所から再開できます。{#if currentRoute === 'ffmpeg'}ffmpeg.wasm経路では一時停止できないため、一時停止ボタンは無効です。スキップまたはキャンセルはできます（897.A）。{/if}</p>
  {:else}
    <button disabled={!queue.some(q => !q.error && q.status === 'waiting')} onclick={() => void startEncode()} style="font-size:1.1rem"><span class="material-symbols-rounded">play_arrow</span> エンコードを開始する</button>
    <span class="hint"> ファイルと設定が揃ったときだけ押せます。</span>
    <p><button class="secondary" type="button" onclick={() => openPostPanel()}><span class="material-symbols-rounded">drafts</span> 投稿画面・下書き一覧</button>
    <span class="hint"> 再読み込み直後でも下書きを開けます（898.A）。</span></p>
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
        {#if r.sample}
          <span class="hint">サンプルの結果は投稿できません。</span>
        {:else}
          <button class="secondary" disabled={sharing || encoding} onclick={() => openPostPanel(r)}>この設定で投稿する</button>
        {/if}</p>
        {#if remainingPosts !== null}<p class="hint" role="status">この時間の残り投稿回数: {remainingPosts}件</p>{/if}
        <p class="hint">完了ファイルは30分で消えます（{new Date(resultExpiresAt(r.completedAt)).toLocaleTimeString('ja-JP')} までダウンロードできます）。</p>
      </div>
    {/each}
  </section>
{/if}

{#if postOpen}
  <section aria-labelledby="post-h" class="panel">
    <h2 id="post-h"><span class="material-symbols-rounded">publish</span> 投稿画面</h2>
    {#if postStep === 'edit'}
      <label for="ptitle">投稿タイトル（最大100文字、残り{100 - postTitle.length}文字）</label>
      <input id="ptitle" maxlength="100" bind:value={postTitle} style="width:100%" />
      <label for="pdesc">説明（任意、最大200文字、残り{200 - postDescription.length}文字、絵文字は使えません）</label>
      <input id="pdesc" maxlength="200" bind:value={postDescription} style="width:100%" />
      <label for="pname">設定名（最大50文字）</label>
      <input id="pname" maxlength="50" bind:value={postSettings.name} style="width:100%" />
      <p class="hint">設定: {autoTitle(postSettings, { width: effW, height: effH, fps: effFps })}</p>
      <h3>実測値（出力容量）</h3>
      {#if postMeasured.length}
        {#each postMeasured as m, i}
          <p>{formatBytes(m.sizeBytes)}
            {#if isLargerThanSource(m.sizeBytes, m.sourceSizeBytes)}<span class="warn" role="status">元ファイル（{formatBytes(m.sourceSizeBytes)}）より大きい実測値です。</span>{/if}
            <button class="secondary" type="button" onclick={() => (postMeasured = postMeasured.filter((_, j) => j !== i))}>消す</button></p>
        {/each}
        {@const ms = summarizeMeasuredClient(postMeasured)}
        <p class="hint">合計 {formatBytes(ms.totalBytes)} / 平均 {formatBytes(ms.averageBytes)}（{ms.count}件）</p>
      {:else}
        <p class="hint">実測値は任意です。エンコード結果から自動で入るほか、手でも入れられます。</p>
      {/if}
      <p style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:end">
        <label>実測値を手で追加
          <input type="number" min="0" step="any" bind:value={measuredInput} placeholder="例: 12.5" style="width:9rem" />
        </label>
        <label>単位
          <select bind:value={measuredUnit}>
            {#each MEASURED_UNITS as u}<option value={u.id}>{u.label}</option>{/each}
          </select>
        </label>
        <button class="secondary" type="button" onclick={addMeasured}>実測値を追加する</button>
      </p>
      {#if measuredInputError}<p class="err" role="alert">{measuredInputError}</p>{/if}
      {#if features.capacity && !features.capacity.known}
        <p class="warn" role="status">容量を確認できないため、投稿を一時停止しています。</p>
      {:else if features.capacity?.guestStopped && !authenticated}
        <!-- 279.A/280.A: 停止中だと出し、ログインすれば投稿できると案内する -->
        <p class="warn" role="status">容量の残量が少ないため、ゲスト投稿を停止中です。OpenRouterでログインすれば投稿できます。</p>
      {/if}
      {#if features.turnstile && features.turnstileSiteKey && !authenticated}
        <div class="panel" aria-label="Bot対策の確認">
          <p class="hint">ゲスト投稿にはBot対策の確認が必要です（認証済み投稿では不要です）。</p>
          <div class="cf-turnstile" data-sitekey={features.turnstileSiteKey} data-callback="bvthTurnstileDone"></div>
        </div>
      {/if}
      <p style="display:flex;gap:.6rem;flex-wrap:wrap">
        <button type="button" disabled={sharing} onclick={() => { const v = validatePost(); if (v) { draftError = v; } else { draftError = ''; postStep = 'confirm'; } }}>確認画面へ進む</button>
        <button class="secondary" type="button" disabled={sharing} onclick={() => saveCurrentDraft()}>下書きに保存する</button>
        <button class="secondary" type="button" disabled={sharing} onclick={() => (postOpen = false)}>閉じる</button>
      </p>
      <h3>下書き</h3>
      <p class="hint">下書きはこのブラウザに保存され、件数と期限に上限はありません。自動保存はしません。ゲストも残せます。</p>
      {#if draftItems.length}
        <ul>
          {#each draftItems as d}
            <li style="margin:.4rem 0">
              <strong>{d.title}</strong>
              <span class="hint">{d.savedAt ? new Date(d.savedAt).toLocaleString('ja-JP') : ''}</span>
              {#if d.error}<span class="err"> {d.error}</span>{/if}
              <button class="secondary" type="button" disabled={!d.draft} onclick={() => openDraft(d)}>開く</button>
              <button class="secondary" type="button" onclick={() => removeDraft(d.id)}>削除</button>
            </li>
          {/each}
        </ul>
        <p><button class="secondary" type="button" onclick={removeAllDrafts}>下書きをすべて削除する</button></p>
      {:else}
        <p class="hint">下書きはありません。</p>
      {/if}
    {:else}
      <h3>投稿前の確認</h3>
      <p><strong>{postTitle.trim() || autoTitle(postSettings, { width: effW, height: effH, fps: effFps })}</strong></p>
      {#if postDescription.trim()}<p>{postDescription.trim()}</p>{/if}
      <p class="hint">設定: {autoTitle(postSettings, { width: effW, height: effH, fps: effFps })} / 投稿区分: {authenticated ? 'OpenRouter認証済み' : '未認証ゲスト'}</p>
      {#if postMeasured.length}
        <p class="hint">実測値: {postMeasured.map(m => formatBytes(m.sizeBytes)).join('、')}
          （合計 {formatBytes(summarizeMeasuredClient(postMeasured).totalBytes)} / 平均 {formatBytes(summarizeMeasuredClient(postMeasured).averageBytes)}）</p>
        {#if postMeasured.some(m => isLargerThanSource(m.sizeBytes, m.sourceSizeBytes))}<p class="warn" role="status">元ファイルより大きい実測値が含まれています。</p>{/if}
      {/if}
      <p class="hint">環境情報: {webCodecsSupported ? 'WebCodecs対応ブラウザ' : 'WebCodecs非対応ブラウザ（ffmpeg.wasm経路）'}</p>
      <details><summary>設定JSON</summary><pre style="white-space:pre-wrap">{JSON.stringify(postSettings, null, 2)}</pre></details>
      <p class="hint">確認画面では直せません。直す場合は前の画面に戻ってください。</p>
      <p style="display:flex;gap:.6rem;flex-wrap:wrap">
        <button type="button" disabled={sharing} onclick={() => void sharePreset()}>{sharing ? '投稿中…' : 'この内容で投稿する'}</button>
        <button class="secondary" type="button" disabled={sharing} onclick={() => (postStep = 'edit')}>戻って直す</button>
      </p>
    {/if}
    {#if draftNotice}<p role="status"><span class="material-symbols-rounded">info</span> {draftNotice}</p>{/if}
    {#if draftError}<p class="err" role="alert">{draftError}</p>{/if}
  </section>
{/if}
