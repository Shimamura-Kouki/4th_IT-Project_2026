import { describe, expect, it } from 'vitest';
import {
  LOCAL_MODELS, contactIssueUrl, localModelId, maskSecret, parseProposals, proposalPrompt,
  recommendTier, recommendTranslation, settingsDiff
} from './ai';
import { decryptCredentials, encryptCredentials } from './credentials';
import { makeDefaultSettings } from './settings';

describe('AI提案の検証（110.A/508.A/33.B）', () => {
  const good = JSON.stringify({
    proposals: [1, 2, 3].map((i) => ({
      settings: { ...makeDefaultSettings(), quantizer: 24 + i * 2 },
      reason: `理由${i}`
    }))
  });
  it('3件＋理由をそのままの順で受け取る（445.A）', () => {
    const p = parseProposals(good);
    expect(p).toHaveLength(3);
    expect(p.map((x) => x.reason)).toEqual(['理由1', '理由2', '理由3']);
    expect(p[0].settings.audioCodec).toBe('aac'); // 648.A: 映像と音声の両方
  });
  it('コードフェンス付き・think付きでも取り出せる', () => {
    expect(parseProposals('```json\n' + good + '\n```')).toHaveLength(3);
    expect(parseProposals('<think>考え中</think>' + good)).toHaveLength(3);
  });
  it('不正JSONはエラーになる（自動適用しない）', () => {
    expect(() => parseProposals('提案は3つあります')).toThrow();
    expect(() => parseProposals('{"proposals":[{"settings":{"videoCodec":"unknown-codec"},"reason":"x"}]}')).toThrow();
  });
  it('プロンプトにファイル名を含めない（649.A）', () => {
    const msgs = proposalPrompt(makeDefaultSettings(), { width: 1920, height: 1080, fps: 30, durationSec: 60 }, '容量', false);
    const text = msgs.map((m) => m.content).join('\n');
    expect(text).toContain('1920×1080');
    expect(text).not.toMatch(/\.mp4|\.webm|ファイル名:/);
  });
  it('差分表示ができる', () => {
    const a = makeDefaultSettings();
    const b = { ...a, videoCodec: 'vp9' as const, container: 'webm' as const, quantizer: 128 };
    expect(settingsDiff(a, b).join(' ')).toContain('VP9');
  });
});

describe('日本語判定と翻訳推奨（652.B/655.A/662）', () => {
  it('日本語が得意なモデルは翻訳しない', () => {
    expect(recommendTranslation('qwen/qwen3-32b')).toBe(false);
    expect(recommendTranslation('anthropic/claude-sonnet-4.5')).toBe(false);
    expect(recommendTranslation('openrouter/auto')).toBe(false);
    expect(recommendTranslation('Qwen3-1.7B-q4f16_1-MLC')).toBe(false);
  });
  it('日本語が下手なモデル・未知モデルは翻訳を推奨', () => {
    expect(recommendTranslation('meta-llama/llama-3.1-8b-instruct')).toBe(true);
    expect(recommendTranslation('mistralai/mistral-7b')).toBe(true);
    expect(recommendTranslation('unknown/model')).toBe(true);
  });
});

describe('ローカルAIモデル選定・判定（857〜860/867〜869）', () => {
  it('2段階ともApache-2.0のQwen3', () => {
    expect(LOCAL_MODELS.light.baseModel).toBe('Qwen3-1.7B');
    expect(LOCAL_MODELS.standard.baseModel).toBe('Qwen3-4B');
    expect(LOCAL_MODELS.light.license).toBe('Apache-2.0');
    expect(LOCAL_MODELS.standard.license).toBe('Apache-2.0');
    expect(localModelId('light', true)).toBe('Qwen3-1.7B-q4f16_1-MLC');
    expect(localModelId('standard', false)).toBe('Qwen3-4B-q4f32_1-MLC');
  });
  it('メモリとGPUで判定し、判定不能時は軽量', () => {
    const base = { webgpu: true, fallbackAdapter: false, shaderF16: true, deviceMemoryGb: 8, maxBufferBytes: 2_000_000_000 };
    expect(recommendTier(base).tier).toBe('standard');
    expect(recommendTier({ ...base, deviceMemoryGb: 4 }).tier).toBe('light');
    expect(recommendTier({ ...base, deviceMemoryGb: null }).tier).toBe('light');
    expect(recommendTier({ ...base, fallbackAdapter: true }).tier).toBe('light');
    expect(recommendTier({ ...base, webgpu: false }).tier).toBe('light');
  });
});

describe('暗号化保存（#12/68.A/673.A）', () => {
  it('パスフレーズで暗号化・復号でき、平文が残らない', async () => {
    const blob = await encryptCredentials(
      { apiKey: 'sk-or-test-1234', accessToken: 'at', refreshToken: 'rt' }, 'correct horse'
    );
    expect(JSON.stringify(blob)).not.toContain('sk-or-test-1234');
    const back = await decryptCredentials(blob, 'correct horse');
    expect(back.apiKey).toBe('sk-or-test-1234');
    expect(back.accessToken).toBe('at');
    expect(back.refreshToken).toBe('rt');
  });
  it('違うパスフレーズではエラーになる（673.A）', async () => {
    const blob = await encryptCredentials({ apiKey: 'sk-or-test-1234' }, 'right');
    await expect(decryptCredentials(blob, 'wrong')).rejects.toMatchObject({ code: 'decrypt_failed' });
  });
  it('保存済みキーは末尾だけ出す（536.A）', () => {
    expect(maskSecret('sk-or-abcdef1234')).toBe('••••1234');
  });
});

describe('問い合わせ（538.B/544.A）', () => {
  it('画面・ブラウザ情報を自動で付け、公開警告文を含む', () => {
    const url = contactIssueUrl({
      page: 'https://example.test/help', userAgent: 'TestBrowser/1.0',
      screen: '1920×1080', language: 'ja', version: '0.1.0'
    });
    const decoded = decodeURIComponent(url);
    expect(decoded).toContain('TestBrowser/1.0');
    expect(decoded).toContain('APIキーや個人情報は書かないでください');
    expect(url.startsWith('https://github.com/Shimamura-Kouki/4th_IT-Project_2026/issues/new')).toBe(true);
  });
});
