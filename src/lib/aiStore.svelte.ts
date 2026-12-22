// AI接続状態（ブラウザ内のみ）。APIキーはメモリ保持が初期状態（11.C）。
// 非秘密の設定（モデルID・プロバイダ・翻訳の上書き・ローカル段階）は localStorage に保存（23.A/68.A）。
import {
  DEFAULT_CLOUD_MODEL, OPENROUTER_BASE, aiError, localModelId, recommendTier, recommendTranslation,
  type AiProvider, type ChatMessage, type DeviceInfo, type LocalTier
} from './ai';
import {
  clearEncryptedBlob, clearSessionCredentials, decryptCredentials, encryptCredentials,
  loadEncryptedBlob, loadSessionCredentials, saveEncryptedBlob, saveSessionCredentials,
  type Credentials
} from './credentials';

const PREFS_KEY = 'bvth-ai-prefs';
const LOCAL_CONSENT_KEY = 'bvth-local-ai-consented';

interface AiPrefs {
  provider: AiProvider;
  cloudModel: string;
  /** 662: モデルごとの日本語判定は推奨のみ。利用者の上書きを保持する。 */
  translationOverrides: Record<string, boolean>;
  localTierOverride: LocalTier | null;
}

export const aiState = $state({
  ready: false,
  provider: 'cloud' as AiProvider,
  cloudModel: DEFAULT_CLOUD_MODEL,
  hasApiKey: false,
  hasOAuthKey: false, // 893.A/910.A: OAuthで得たキー
  apiKeyTail: '',
  encryptedSaved: false,
  locked: false, // 暗号化保存はあるが未復号（パスフレーズ入力待ち）
  translationOverrides: {} as Record<string, boolean>,
  localTierOverride: null as LocalTier | null,
  localConsented: false,
  device: null as DeviceInfo | null,
  localLoadedModelId: '',
  localCached: { light: false, standard: false } as Record<LocalTier, boolean>,
  busy: false,
  statusText: ''
});

// 平文の認証情報はモジュール内メモリだけに置く。ログに出さない（537.A）。
let credentials: Credentials | null = null;
let prefs: AiPrefs = {
  provider: 'cloud', cloudModel: DEFAULT_CLOUD_MODEL, translationOverrides: {}, localTierOverride: null
};

function savePrefs() {
  prefs = {
    provider: aiState.provider, cloudModel: aiState.cloudModel,
    translationOverrides: aiState.translationOverrides, localTierOverride: aiState.localTierOverride
  };
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch {}
}

let channel: BroadcastChannel | null = null;
function broadcastCredentials() {
  try { channel?.postMessage({ type: 'credentials', credentials }); } catch {}
}

export async function initAiState(): Promise<void> {
  if (aiState.ready) return;
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<AiPrefs>;
      if (p.provider === 'cloud' || p.provider === 'local') aiState.provider = p.provider;
      if (typeof p.cloudModel === 'string' && p.cloudModel) aiState.cloudModel = p.cloudModel;
      if (p.translationOverrides && typeof p.translationOverrides === 'object') aiState.translationOverrides = p.translationOverrides;
      if (p.localTierOverride === 'light' || p.localTierOverride === 'standard') aiState.localTierOverride = p.localTierOverride;
    }
    aiState.localConsented = localStorage.getItem(LOCAL_CONSENT_KEY) === '1';
  } catch { /* 壊れた保存設定は安全な初期値で続行（#8） */ }
  aiState.encryptedSaved = Boolean(loadEncryptedBlob());
  // 893.A/910.A: OAuthで得たキーは手入力なしでクラウドAIに使える。手入力キーがあればそちらを優先する。
  try {
    const s = await fetch('/api/auth/openrouter/session');
    if (s.ok) {
      const b = await s.json() as { authenticated?: boolean; hasKey?: boolean; key?: string | null };
      if (b.authenticated && b.hasKey && b.key) {
        aiState.hasOAuthKey = true;
        if (!credentials) setCredentials({ apiKey: b.key }, false);
      }
    }
  } catch { /* 未ログイン・オフラインでは手入力キーだけを使う */ }
  // 68.A: 同じブラウザセッション中はタブを閉じても再入力不要にする。
  const session = await loadSessionCredentials().catch(() => null);
  if (session) setCredentials(session, false);
  aiState.locked = aiState.encryptedSaved && !credentials;
  try {
    channel = new BroadcastChannel('bvth-ai');
    channel.onmessage = (ev) => {
      const m = ev.data as { type?: string; credentials?: Credentials | null };
      if (m.type === 'request-credentials' && credentials) broadcastCredentials();
      if (m.type === 'credentials') {
        if (m.credentials) setCredentials(m.credentials, false);
        else { credentials = null; aiState.hasApiKey = false; aiState.apiKeyTail = ''; aiState.locked = aiState.encryptedSaved; }
      }
    };
    if (!credentials) channel.postMessage({ type: 'request-credentials' });
  } catch { /* BroadcastChannel 非対応でも単独タブで動作 */ }
  aiState.ready = true;
}

function setCredentials(creds: Credentials, persistSession = true) {
  credentials = creds;
  aiState.hasApiKey = Boolean(creds.apiKey);
  aiState.apiKeyTail = creds.apiKey ? creds.apiKey.slice(-4) : '';
  aiState.locked = false;
  if (persistSession) void saveSessionCredentials(creds).catch(() => {});
}

/** 設定画面からのAPIキー入力（599.A）。初期状態ではメモリのみ保持。 */
export function setApiKey(apiKey: string) {
  setCredentials({ ...(credentials ?? { apiKey: '' }), apiKey: apiKey.trim() });
  broadcastCredentials();
}
export function disconnectCloud(deleteEncrypted = false) {
  credentials = null;
  aiState.hasApiKey = false;
  aiState.apiKeyTail = '';
  clearSessionCredentials();
  if (deleteEncrypted) { clearEncryptedBlob(); aiState.encryptedSaved = false; }
  aiState.locked = aiState.encryptedSaved;
  broadcastCredentials();
}

/** 11.C: 明示的に希望した場合だけパスフレーズで暗号化して永続保存する。 */
export async function saveEncrypted(passphrase: string): Promise<void> {
  if (!credentials?.apiKey) throw aiError('api_key_missing', '先にAPIキーを入力してください。');
  saveEncryptedBlob(await encryptCredentials(credentials, passphrase));
  aiState.encryptedSaved = true;
}
export async function unlockEncrypted(passphrase: string): Promise<void> {
  const blob = loadEncryptedBlob();
  if (!blob) throw aiError('no_saved_credentials', '暗号化保存された接続情報がありません。');
  setCredentials(await decryptCredentials(blob, passphrase)); // 失敗時は673.Aのエラー
  broadcastCredentials();
}
export function deleteEncrypted() {
  clearEncryptedBlob();
  aiState.encryptedSaved = false;
  aiState.locked = false;
}

export function setProvider(p: AiProvider) { aiState.provider = p; savePrefs(); }
export function setCloudModel(id: string) { aiState.cloudModel = id.trim() || DEFAULT_CLOUD_MODEL; savePrefs(); }
export function setLocalTierOverride(t: LocalTier | null) { aiState.localTierOverride = t; savePrefs(); }

/** 662: 推奨判定＋利用者の上書き。 */
export function translationEnabled(modelId: string): boolean {
  return aiState.translationOverrides[modelId] ?? recommendTranslation(modelId);
}
export function setTranslationOverride(modelId: string, enabled: boolean) {
  aiState.translationOverrides = { ...aiState.translationOverrides, [modelId]: enabled };
  savePrefs();
}

export const currentModelId = () =>
  aiState.provider === 'cloud'
    ? aiState.cloudModel
    : localModelId(effectiveTier(), aiState.device?.shaderF16 ?? true);

export function effectiveTier(): LocalTier {
  if (aiState.localTierOverride) return aiState.localTierOverride;
  if (aiState.device) return recommendTier(aiState.device).tier;
  return 'light'; // 869.A: 判定できないときは軽量側
}

/** 120.A: APIキー未入力時はクラウドAIは使えないと明示し、自動切替しない。 */
export function aiUnavailableReason(): string {
  if (aiState.provider === 'cloud') {
    if (!aiState.hasApiKey) {
      return aiState.locked
        ? '暗号化保存された接続情報が未復号です。パスフレーズで復号するか、設定画面でAPIキーを入力してください。'
        : 'クラウドAIはAPIキーが未入力のため使えません。設定画面で利用者自身のOpenRouter APIキーを入力してください。自動では切り替えません。';
    }
    return '';
  }
  if (aiState.device && !aiState.device.webgpu) return 'このブラウザではWebGPUが使えないため、ローカルAIは利用できません。';
  return '';
}

// ---- 送信確認（17.B: クラウドは毎回 / 66.A: ローカルは初回のみ明示） ----
export interface ConfirmRequest { title: string; preview: string; resolve: (ok: boolean) => void }
export const confirmState = $state<{ pending: ConfirmRequest | null }>({ pending: null });

export function confirmSend(title: string, preview: string): Promise<boolean> {
  if (aiState.provider === 'local' && aiState.localConsented) return Promise.resolve(true);
  return new Promise((resolve) => {
    confirmState.pending = {
      title, preview,
      resolve: (ok) => {
        confirmState.pending = null;
        if (ok && aiState.provider === 'local') {
          aiState.localConsented = true;
          try { localStorage.setItem(LOCAL_CONSENT_KEY, '1'); } catch {}
        }
        resolve(ok);
      }
    };
  });
}

export interface AiResult { text: string; originalText?: string; translated: boolean; modelId: string }

let abortController: AbortController | null = null;
/** 453.A: クラウドAIの応答待ちは途中で止められる。 */
export function cancelAiRequest() { abortController?.abort(); }

async function cloudChat(messages: ChatMessage[], signal: AbortSignal): Promise<string> {
  if (!credentials?.apiKey) throw aiError('api_key_missing', aiUnavailableReason());
  // 787.B: 応答待ち時間に上限は決めない（タイムアウトなし）。手動キャンセルのみ。
  const res = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${credentials.apiKey}`,
      'http-referer': location.origin,
      'x-title': 'Browser Video Transcoding Hub'
    },
    body: JSON.stringify({ model: aiState.cloudModel, messages })
  });
  const body = await res.json().catch(() => null) as
    { choices?: { message?: { content?: string | { type?: string; text?: string }[] } }[]; error?: { message?: string; code?: string | number } } | null;
  if (!res.ok) {
    throw aiError(
      `openrouter_${body?.error?.code ?? res.status}`,
      body?.error?.message ?? `OpenRouterへの接続に失敗しました (${res.status})。残高やモデルIDを確認してください。`
    );
  }
  const content = body?.choices?.[0]?.message?.content;
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content) ? content.map((p) => p.text ?? '').join('') : '';
  if (!text.trim()) throw aiError('ai_empty_response', 'AIから空の回答が返りました。モデルを変えるか、再試行してください。');
  return text;
}

export interface CloudModel { id: string; name: string }
/** #8: 利用可能モデルを検索・手動選択できる。料金は公式サイトに委ね、表示しない（28.C）。 */
export async function fetchCloudModels(): Promise<CloudModel[]> {
  const res = await fetch(`${OPENROUTER_BASE}/models`, {
    headers: credentials?.apiKey ? { authorization: `Bearer ${credentials.apiKey}` } : {}
  });
  if (!res.ok) throw aiError(`openrouter_${res.status}`, `モデル一覧を取得できませんでした (${res.status})。`);
  const body = await res.json() as { data?: { id: string; name?: string }[] };
  return (body.data ?? []).map((m) => ({ id: m.id, name: m.name ?? m.id }));
}

async function rawChat(messages: ChatMessage[], signal: AbortSignal): Promise<string> {
  if (aiState.provider === 'cloud') return cloudChat(messages, signal);
  const { localChat } = await import('./localAi');
  return localChat(messages, signal);
}

/**
 * AIへ送る共通入口。送信前に内容を見せて確認する（449.A/17.B/66.A）。
 * 日本語が下手なモデルには双方向翻訳を噛ませる（652.B）。
 * 履歴は残さない（447.A/543.A）。
 */
export async function runAi(opts: {
  title: string;
  messages: ChatMessage[];
  /** 構造化JSONを期待する場合は翻訳で壊さないため、理由だけ後で翻訳する */
  structured?: boolean;
  skipConfirm?: boolean;
}): Promise<AiResult> {
  const reason = aiUnavailableReason();
  if (reason) throw aiError('ai_unavailable', reason);
  const modelId = currentModelId();
  const translate = translationEnabled(modelId);
  const preview = [
    `送信先: ${aiState.provider === 'cloud' ? 'OpenRouter（クラウドAI・利用者自身の利用枠）' : 'ローカルAI（このブラウザ内）'}`,
    `モデル: ${modelId}`,
    translate ? '日本語が下手なモデルのため、質問と回答に双方向翻訳を噛ませます（追加の送信を含みます）。' : '',
    '動画本体・ファイル名・ローカルパス・APIキーは送りません。',
    '',
    ...opts.messages.map((m) => `[${m.role}]\n${m.content}`)
  ].filter(Boolean).join('\n');
  if (!opts.skipConfirm && !(await confirmSend(opts.title, preview))) {
    throw aiError('send_cancelled', '送信をキャンセルしました。設定や動画処理には影響ありません。');
  }
  abortController = new AbortController();
  const signal = abortController.signal;
  aiState.busy = true;
  aiState.statusText = 'AIが応答中です…'; // 788.A
  try {
    let messages = opts.messages;
    if (translate && !opts.structured) {
      aiState.statusText = '翻訳中です（時間がかかる場合があります）…'; // 663.A
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      if (lastUser && /[ぁ-んァ-ヶ一-龠]/.test(lastUser.content)) {
        try {
          const en = await rawChat([
            { role: 'system', content: 'Translate the following Japanese text into English. Output only the translation.' },
            { role: 'user', content: lastUser.content }
          ], signal);
          messages = messages.map((m) => (m === lastUser ? { ...m, content: en } : m));
        } catch { /* 664.A: 翻訳に失敗したら原文のまま出す */ }
      }
      aiState.statusText = 'AIが応答中です…';
    }
    const text = await rawChat(messages, signal);
    if (translate && !opts.structured && !/[ぁ-んァ-ヶ]/.test(text)) {
      aiState.statusText = '翻訳中です（時間がかかる場合があります）…';
      try {
        const ja = await rawChat([
          { role: 'system', content: 'Translate the following text into natural Japanese. Keep technical terms and gloss them briefly. Output only the translation.' },
          { role: 'user', content: text }
        ], signal);
        return { text: ja, originalText: text, translated: true, modelId }; // 656.A/658.A
      } catch {
        return { text, translated: false, modelId }; // 664.A
      }
    }
    return { text, translated: false, modelId };
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw aiError('ai_cancelled', 'AIの応答待ちを止めました。');
    throw e;
  } finally {
    aiState.busy = false;
    aiState.statusText = '';
    abortController = null;
  }
}
