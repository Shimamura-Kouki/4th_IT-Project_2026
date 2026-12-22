// ローカルAI（WebLLM / WebGPU）。モデルは明示許可後にだけダウンロードする（34.A）。
// ブラウザに保存して再利用し（118.A）、ダウンロードはキャンセル・続きから再開できる（785.A/786.A）。
import { LOCAL_MODELS, aiError, localModelId, type ChatMessage, type DeviceInfo, type LocalTier } from './ai';
import { aiState, effectiveTier } from './aiStore.svelte';

type WebLlm = typeof import('@mlc-ai/web-llm');
type Engine = InstanceType<WebLlm['MLCEngine']>;
let webllm: WebLlm | null = null;
let engine: Engine | null = null;
let loadingModelId = '';

async function loadWebLlm(): Promise<WebLlm> {
  if (!webllm) webllm = await import('@mlc-ai/web-llm');
  return webllm;
}

/** 867.A: メモリとGPUの有無で自動判定するための情報収集。 */
export async function detectDevice(): Promise<DeviceInfo> {
  const nav = navigator as Navigator & { deviceMemory?: number; gpu?: GPU };
  const base: DeviceInfo = {
    webgpu: false, fallbackAdapter: false, shaderF16: false,
    deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    maxBufferBytes: null
  };
  try {
    if (!nav.gpu) { aiState.device = base; return base; }
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) { aiState.device = base; return base; }
    const info = adapter as GPUAdapter & { isFallbackAdapter?: boolean; info?: { isFallbackAdapter?: boolean } };
    base.webgpu = true;
    base.fallbackAdapter = Boolean(info.isFallbackAdapter ?? info.info?.isFallbackAdapter);
    base.shaderF16 = adapter.features.has('shader-f16');
    base.maxBufferBytes = adapter.limits?.maxBufferSize ?? null;
  } catch { /* 判定不能時は軽量側（869.A） */ }
  aiState.device = base;
  return base;
}

/** ブラウザ内蔵Prompt APIの機能検出（#10）。使える場合もモデル選択はWebLLM側に統一する。 */
export async function detectPromptApi(): Promise<string> {
  const w = window as unknown as {
    LanguageModel?: { availability?: () => Promise<string> };
    ai?: { languageModel?: { availability?: () => Promise<string> } };
  };
  try {
    const api = w.LanguageModel ?? w.ai?.languageModel;
    if (!api?.availability) return 'このブラウザではブラウザ内蔵Prompt APIは検出されませんでした。';
    const a = await api.availability();
    return `ブラウザ内蔵Prompt API: ${a}`;
  } catch {
    return 'ブラウザ内蔵Prompt APIの可用性を判定できませんでした。';
  }
}

export async function refreshLocalCache(): Promise<void> {
  try {
    const llm = await loadWebLlm();
    const f16 = aiState.device?.shaderF16 ?? true;
    for (const tier of ['light', 'standard'] as LocalTier[]) {
      aiState.localCached[tier] = await llm.hasModelInCache(localModelId(tier, f16)).catch(() => false);
    }
  } catch { /* 未対応環境では未保存として扱う */ }
}

export interface LoadProgress { progress: number; text: string }

/**
 * モデルのダウンロード／読み込み。初回はサイズ提示後に利用者が許可してから呼ぶ（117.A/34.A）。
 * キャンセルしても取得済み分はキャッシュに残り、再試行は続きから再開する（786.A）。
 */
export async function loadLocalModel(
  tier: LocalTier,
  onProgress: (p: LoadProgress) => void
): Promise<string> {
  const device = aiState.device ?? (await detectDevice());
  if (!device.webgpu) throw aiError('webgpu_unavailable', 'このブラウザではWebGPUが使えないため、ローカルAIは利用できません。');
  const modelId = localModelId(tier, device.shaderF16);
  if (engine && aiState.localLoadedModelId === modelId) return modelId;
  const llm = await loadWebLlm();
  if (!engine) {
    engine = new llm.MLCEngine({
      initProgressCallback: (report) => onProgress({ progress: report.progress, text: report.text })
    });
  } else {
    engine.setInitProgressCallback((report) => onProgress({ progress: report.progress, text: report.text }));
  }
  loadingModelId = modelId;
  try {
    await engine.reload(modelId);
    aiState.localLoadedModelId = modelId;
    aiState.localCached[tier] = true;
    return modelId;
  } catch (e) {
    aiState.localLoadedModelId = '';
    throw aiError('local_model_load_failed',
      `ローカルAIモデル（${LOCAL_MODELS[tier].baseModel}）の読み込みに失敗しました: ${(e as Error).message}。取得済み分は残っているため、再試行すると続きから再開します。`);
  } finally {
    loadingModelId = '';
  }
}

/** 785.A: ダウンロードをキャンセルできる。 */
export async function cancelLocalLoad(): Promise<void> {
  if (engine && loadingModelId) await engine.unload().catch(() => {});
  aiState.localLoadedModelId = '';
}

/** 54.C: エンコード開始時にWebLLMをアンロードしてGPUメモリを解放する（キャッシュは消さない）。 */
export async function unloadLocalAi(): Promise<void> {
  if (!engine) return;
  try { await engine.unload(); } catch { /* 解放失敗でもエンコードは続ける */ }
  aiState.localLoadedModelId = '';
}

/** 451.A: ローカルAIモデルは設定から消せる。 */
export async function deleteLocalModel(tier: LocalTier): Promise<void> {
  const llm = await loadWebLlm();
  const f16 = aiState.device?.shaderF16 ?? true;
  for (const id of [LOCAL_MODELS[tier].modelIdF16, LOCAL_MODELS[tier].modelIdF32]) {
    await llm.deleteModelAllInfoInCache(id).catch(() => {});
    if (aiState.localLoadedModelId === id) await unloadLocalAi();
  }
  void f16;
  aiState.localCached[tier] = false;
}

export async function localChat(messages: ChatMessage[], signal: AbortSignal): Promise<string> {
  const tier = effectiveTier();
  const modelId = localModelId(tier, aiState.device?.shaderF16 ?? true);
  if (!engine || aiState.localLoadedModelId !== modelId) {
    throw aiError('local_model_not_loaded',
      `ローカルAIモデル（${LOCAL_MODELS[tier].label}: ${LOCAL_MODELS[tier].baseModel}、${LOCAL_MODELS[tier].downloadApprox}）が未ダウンロードです。設定画面で許可してダウンロードしてください。自動では取得しません。`);
  }
  const onAbort = () => { void engine?.interruptGenerate().catch(() => {}); };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const reply = await engine.chat.completions.create({
      messages: [
        { role: 'system', content: '/no_think' },
        ...messages
      ],
      temperature: 0.7
    });
    const text = reply.choices?.[0]?.message?.content ?? '';
    const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    if (!cleaned) throw aiError('ai_empty_response', 'ローカルAIから空の回答が返りました。再試行してください。');
    return cleaned;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
