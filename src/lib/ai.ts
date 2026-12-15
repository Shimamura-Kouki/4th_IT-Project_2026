// AI（クラウド=OpenRouter / ローカル=WebLLM）共通ロジック。
// 仕様の正本は Issue #1。関係: #8 モデル選択 / #9 提案・診断 / #10 ローカルAI / #12 暗号化保存。
// 動画本体・ファイル名・ローカルパス・APIキーはAIへ送らない（#1/#9）。
import { CODECS, parseSettingsJson, type EncodeSettings } from './settings';

export type AiProvider = 'cloud' | 'local';
export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface AiError extends Error { code: string }
export const aiError = (code: string, message: string): AiError =>
  Object.assign(new Error(message), { code });

/** 653.A: モデル未選択でも既定モデルでそのまま使える。 */
export const DEFAULT_CLOUD_MODEL = 'openrouter/auto';
export const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

/** 536.A: 保存済みキーは末尾の数文字だけ出す。 */
export const maskSecret = (v: string) => (v.length <= 4 ? '••••' : `••••${v.slice(-4)}`);

/**
 * 652.B/655.A/662: 日本語が下手なモデルだけ双方向翻訳を噛ませる。
 * ここは推奨（既定）判定で、利用者がモデルごとに変更できる。
 */
const JAPANESE_STRONG = [
  /qwen/i, /gemma/i, /claude/i, /gpt-/i, /gemini/i, /deepseek/i,
  /command/i, /sonar/i, /grok/i, /nova/i, /openrouter\/auto/i
];
const JAPANESE_WEAK = [/llama/i, /mistral/i, /ministral/i, /phi-/i, /smollm/i, /tinyllama/i, /stablelm/i, /hermes/i];
export function recommendTranslation(modelId: string): boolean {
  if (!modelId) return false;
  if (JAPANESE_STRONG.some((r) => r.test(modelId))) return false;
  if (JAPANESE_WEAK.some((r) => r.test(modelId))) return true;
  return true; // 未知モデルは翻訳を推奨（利用者が変更可）
}

export interface SourceMeta { width: number; height: number; fps: number; durationSec: number }
export interface Proposal { settings: EncodeSettings; reason: string; notices: string[] }

const SETTINGS_SCHEMA_TEXT = `設定JSONの形式（versionは1固定）:
{"version":1,"name":"","videoCodec":"avc|hevc|vp8|vp9|av1","container":"mp4|webm|mkv","audioCodec":"aac|opus","bitrateMode":"quantizer|variable|constant","quantizer":数値,"bitrateKbps":数値,"audioBitrateKbps":数値,"width":数値またはnull,"height":数値またはnull,"framerate":数値またはnull}
QPの範囲: avc/hevcは0〜51（既定28/32）、vp8/vp9/av1は0〜255（既定128）。容器は avc/hevc=mp4かmkv、vp8/vp9/av1=webmかmp4かmkv。`;

export function proposalPrompt(current: EncodeSettings, meta: SourceMeta | null, purpose: string, translate: boolean): ChatMessage[] {
  const lang = translate
    ? 'Write each "reason" in English.'
    : '理由（reason）は日本語で書いてください（660.A）。';
  return [
    {
      role: 'system',
      content: `あなたはブラウザ内動画エンコーダーの設定提案AIです。映像と音声の両方を含む設定を、ちょうど3件、JSONのみで返してください（説明文やコードフェンスは付けない）。
形式: {"proposals":[{"settings":{...},"reason":"..."}, ...3件]}
${SETTINGS_SCHEMA_TEXT}
${lang}`
    },
    {
      role: 'user',
      content: `目的: ${purpose}
元動画の情報（ファイル名は含みません）: ${meta ? `${meta.width}×${meta.height} / ${meta.fps}fps / ${Math.round(meta.durationSec)}秒` : '未選択'}
現在の設定: ${JSON.stringify(current)}
互換性・画質・容量・速度のバランスが異なる3案を、比較できるよう出してください。`
    }
  ];
}

export function compatibilityPrompt(original: EncodeSettings, supportNote: string, translate: boolean): ChatMessage[] {
  const lang = translate ? 'Write each "reason" in English.' : '理由（reason）は日本語で書いてください。';
  return [
    {
      role: 'system',
      content: `あなたはブラウザ内動画エンコーダーの互換変換AIです。非対応設定をこのブラウザで使える設定へ変換する候補を、ちょうど3件、JSONのみで返してください。
画質維持を優先し、必要ならコーデックも変更してよい（38.B）。形式: {"proposals":[{"settings":{...},"reason":"..."}, ...3件]}
${SETTINGS_SCHEMA_TEXT}
${lang}`
    },
    {
      role: 'user',
      content: `変換元の設定: ${JSON.stringify(original)}
このブラウザの対応状況: ${supportNote}`
    }
  ];
}

export function diagnosisPrompt(kind: string, message: string, code: string, context: string, translate: boolean): ChatMessage[] {
  return [
    {
      role: 'system',
      content: translate
        ? 'You explain video encoding / web app errors. Explain the cause and concrete fixes. Gloss technical terms.'
        : 'あなたは動画エンコードとWebアプリのエラー解説AIです。原因と具体的な対処を日本語で説明し、専門用語には解説を補ってください（661.A）。分からない場合は分からないと答えてください。'
    },
    { role: 'user', content: `種別: ${kind}\nエラー: ${message}\nエラーコード: ${code}\n状況: ${context}` }
  ];
}

/** AI応答から提案JSONを取り出して検証する。不正なら理由付きで例外（33.B）。 */
export function parseProposals(text: string): Proposal[] {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw aiError('ai_invalid_json', 'AIの回答に設定JSONが含まれていませんでした。');
  let raw: unknown;
  try { raw = JSON.parse(cleaned.slice(start, end + 1)); }
  catch (e) { throw aiError('ai_invalid_json', `AIの回答JSONを解析できませんでした: ${(e as Error).message}`); }
  const list = (raw as { proposals?: unknown })?.proposals;
  if (!Array.isArray(list) || list.length === 0) throw aiError('ai_invalid_json', 'AIの回答に proposals 配列がありませんでした。');
  const out: Proposal[] = [];
  const problems: string[] = [];
  list.slice(0, 3).forEach((item, i) => {
    const o = item as { settings?: unknown; reason?: unknown };
    if (!o?.settings || typeof o.settings !== 'object') { problems.push(`${i + 1}件目: settingsがありません`); return; }
    try {
      const { settings, notices } = parseSettingsJson(JSON.stringify(o.settings));
      out.push({ settings, reason: typeof o.reason === 'string' && o.reason.trim() ? o.reason.trim() : '理由は示されませんでした。', notices });
    } catch (e) {
      problems.push(`${i + 1}件目: ${(e as Error).message}`);
    }
  });
  if (out.length === 0) throw aiError('ai_invalid_settings', `AIの提案設定がすべて不正でした。${problems.join(' / ')}`);
  if (problems.length) out[0].notices = [...out[0].notices, `不正な提案を除外しました: ${problems.join(' / ')}`];
  return out;
}

export function settingsDiff(before: EncodeSettings, after: EncodeSettings): string[] {
  const label: Record<string, string> = {
    videoCodec: '映像コーデック', container: '容器', audioCodec: '音声コーデック',
    bitrateMode: 'レート制御', quantizer: 'QP', bitrateKbps: '映像ビットレート(kbps)',
    audioBitrateKbps: '音声ビットレート(kbps)', audioChannels: '音声チャンネル', width: '幅', height: '高さ', framerate: 'フレームレート'
  };
  const fmt = (k: string, v: unknown) =>
    k === 'videoCodec' ? (CODECS[v as keyof typeof CODECS]?.label ?? String(v)) : v === null ? '元のまま' : String(v);
  return Object.keys(label)
    .filter((k) => JSON.stringify(before[k as keyof EncodeSettings]) !== JSON.stringify(after[k as keyof EncodeSettings]))
    .map((k) => `${label[k]}: ${fmt(k, before[k as keyof EncodeSettings])} → ${fmt(k, after[k as keyof EncodeSettings])}`);
}

/** 538.B/544.A: 問い合わせ（公開のGitHub Issue）へ画面・ブラウザ情報を自動で付ける。 */
export function contactIssueUrl(info: { page: string; userAgent: string; screen: string; language: string; version: string }): string {
  const body = [
    '## 内容', '', '（ここに内容を書いてください。APIキーや個人情報は書かないでください）', '',
    '## 環境（自動添付）',
    `- 画面: ${info.page}`,
    `- ブラウザ: ${info.userAgent}`,
    `- 画面サイズ: ${info.screen}`,
    `- 言語: ${info.language}`,
    `- アプリの版: ${info.version}`
  ].join('\n');
  return `https://github.com/Shimamura-Kouki/4th_IT-Project_2026/issues/new?title=${encodeURIComponent('問い合わせ')}&body=${encodeURIComponent(body)}`;
}

// ---- ローカルAIモデル（857〜860/867〜871） ----
// 選定: Qwen3 は Apache-2.0、日本語を含む100以上の言語に対応し、WebLLM公式モデル一覧にある。
// Qwen2.5-3B は qwen-research ライセンス、Gemma 2 日本語版は Gemma 利用規約のため 859.A で除外。
export type LocalTier = 'light' | 'standard';
export interface LocalModelInfo {
  tier: LocalTier; label: string; baseModel: string; license: string;
  modelIdF16: string; modelIdF32: string;
  downloadApprox: string; vramApprox: string;
}
export const LOCAL_MODELS: Record<LocalTier, LocalModelInfo> = {
  light: {
    tier: 'light', label: '軽量', baseModel: 'Qwen3-1.7B', license: 'Apache-2.0',
    modelIdF16: 'Qwen3-1.7B-q4f16_1-MLC', modelIdF32: 'Qwen3-1.7B-q4f32_1-MLC',
    downloadApprox: '約1.1GB', vramApprox: '約2.0GB'
  },
  standard: {
    tier: 'standard', label: '標準', baseModel: 'Qwen3-4B', license: 'Apache-2.0',
    modelIdF16: 'Qwen3-4B-q4f16_1-MLC', modelIdF32: 'Qwen3-4B-q4f32_1-MLC',
    downloadApprox: '約2.5GB', vramApprox: '約3.4GB'
  }
};
/** WebLLM本体の版は固定し、手動で更新する（860.A/452.A）。 */
export const WEBLLM_VERSION = '0.2.89';

export interface DeviceInfo {
  webgpu: boolean;
  fallbackAdapter: boolean;
  shaderF16: boolean;
  /** navigator.deviceMemory（GB、取得できない環境では null） */
  deviceMemoryGb: number | null;
  maxBufferBytes: number | null;
}
/** 867.A/868.A/869.A: メモリとGPUの有無で自動判定。判定不能時は軽量側。 */
export function recommendTier(d: DeviceInfo): { tier: LocalTier; reason: string } {
  if (!d.webgpu) return { tier: 'light', reason: 'WebGPUが使えないためローカルAIは利用できません。' };
  if (d.fallbackAdapter) return { tier: 'light', reason: 'ソフトウェアGPUのため軽量モデルを推奨します。' };
  if (d.deviceMemoryGb === null) return { tier: 'light', reason: 'メモリ量を判定できないため軽量モデルを使います。' };
  if (d.deviceMemoryGb >= 8 && (d.maxBufferBytes === null || d.maxBufferBytes >= 1_000_000_000)) {
    return { tier: 'standard', reason: `メモリ約${d.deviceMemoryGb}GB以上とGPUが確認できたため標準モデルを推奨します。` };
  }
  return { tier: 'light', reason: `メモリ約${d.deviceMemoryGb}GBのため軽量モデルを推奨します。` };
}
export const localModelId = (tier: LocalTier, shaderF16: boolean) =>
  shaderF16 ? LOCAL_MODELS[tier].modelIdF16 : LOCAL_MODELS[tier].modelIdF32;
