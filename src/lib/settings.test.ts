import { describe, expect, it } from 'vitest';
import { CODECS, clampQuantizer, defaultBitrateKbps, makeDefaultSettings, parseSettingsJson } from './settings';

describe('846 ビットレート式', () => {
  it('1920x1080 30fps の例と一致する', () => {
    expect(defaultBitrateKbps(1920,1080,30,'avc')).toBe(9331);
    expect(defaultBitrateKbps(1920,1080,30,'hevc')).toBe(6221);
    expect(defaultBitrateKbps(1920,1080,30,'av1')).toBe(5288);
    expect(defaultBitrateKbps(1920,1080,30,'vp8')).toBe(8087);
    expect(defaultBitrateKbps(1280,720,30,'avc')).toBe(4147);
  });
});
describe('既定QP（139.B/755-757/847）', () => {
  it('コーデックごとの既定値', () => {
    expect(CODECS.avc.qpDefault).toBe(28);
    expect(CODECS.hevc.qpDefault).toBe(32);
    expect(CODECS.vp9.qpDefault).toBe(128);
    expect(CODECS.av1.qpDefault).toBe(128);
    expect(CODECS.vp8.qpDefault).toBe(128);
  });
});
describe('parseSettingsJson', () => {
  it('未知項目は無視し version なしは1として扱う', () => {
    const { settings } = parseSettingsJson(JSON.stringify({ videoCodec:'avc', unknown:123 }));
    expect(settings.version).toBe(1); expect(settings.videoCodec).toBe('avc');
  });
  it('未知の将来versionはエラー', () => {
    expect(() => parseSettingsJson(JSON.stringify({ version:99 }))).toThrow();
  });
  it('QP範囲外は丸める（851.A）', () => {
    expect(clampQuantizer('avc', 999)).toBe(51);
    const s = makeDefaultSettings(); s.quantizer=28; expect(s.quantizer).toBe(28);
  });
});
