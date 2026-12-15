// エンコード設定の型・既定値・計算。仕様の正本は Issue #1（設問846/849-856/755-757/847-848）。
export type VideoCodecId = 'avc' | 'hevc' | 'vp8' | 'vp9' | 'av1';
export type AudioCodecId = 'aac' | 'opus';
export type ContainerId = 'mp4' | 'webm' | 'mkv';
export type BitrateMode = 'quantizer' | 'variable' | 'constant';
export const SETTINGS_VERSION = 1;

export interface EncodeSettings {
  version: typeof SETTINGS_VERSION;
  name: string;
  videoCodec: VideoCodecId;
  container: ContainerId;
  audioCodec: AudioCodecId;
  bitrateMode: BitrateMode;
  quantizer: number;
  /** kbps（476.B） */
  bitrateKbps: number;
  audioBitrateKbps: number;
  /** 813: ダウンミックス先チャンネル数。null = 元のまま（161.A）。増やす方向はしない */
  audioChannels: number | null;
  /** null = 元のまま */
  width: number | null;
  height: number | null;
  /** null = 元のまま */
  framerate: number | null;
}

export interface CodecInfo {
  id: VideoCodecId; label: string; description: string;
  defaultContainer: ContainerId; containers: ContainerId[];
  qpDefault: number; qpMin: number; qpMax: number; qpStep: number;
  /** 846: bit/画素 */
  coeff: number;
}
export const CODECS: Record<VideoCodecId, CodecInfo> = {
  avc:  { id:'avc',  label:'H.264', description:'互換性が最も高いため既定（132.A）。', defaultContainer:'mp4', containers:['mp4','mkv'], qpDefault:28, qpMin:0, qpMax:51, qpStep:1, coeff:0.15 },
  hevc: { id:'hevc', label:'H.265', description:'H.264より高効率。対応環境はブラウザ依存。', defaultContainer:'mp4', containers:['mp4','mkv'], qpDefault:32, qpMin:0, qpMax:51, qpStep:1, coeff:0.10 },
  vp9:  { id:'vp9',  label:'VP9',   description:'WebMで広く使われる高効率コーデック。', defaultContainer:'webm', containers:['webm','mp4','mkv'], qpDefault:128, qpMin:0, qpMax:255, qpStep:4, coeff:0.10 },
  av1:  { id:'av1',  label:'AV1',   description:'高効率だがエンコードは重め。', defaultContainer:'webm', containers:['webm','mp4','mkv'], qpDefault:128, qpMin:0, qpMax:255, qpStep:4, coeff:0.085 },
  vp8:  { id:'vp8',  label:'VP8',   description:'旧来的なWebM向けコーデック。', defaultContainer:'webm', containers:['webm','mp4','mkv'], qpDefault:128, qpMin:0, qpMax:255, qpStep:4, coeff:0.13 },
};
export const COEFF_FALLBACK = 0.15;
export const coeffFor = (c: string) => CODECS[c as VideoCodecId]?.coeff ?? COEFF_FALLBACK;
/** 846: ビットレート = 画素数 × fps × 係数。戻りは kbps。 */
export function defaultBitrateKbps(width:number,height:number,fps:number,codec:string):number{
  if (!(width>0&&height>0&&fps>0)) return 5000;
  return Math.max(100, Math.round(width*height*fps*coeffFor(codec)/1000));
}
/** 852: スライダー範囲は既定値の0.1〜4倍 */
export const bitrateRange = (defKbps:number) => ({ min: Math.max(100, Math.round(defKbps*0.1)), max: Math.round(defKbps*4) });
export function clampQuantizer(codec:string, v:number):number{
  const info = CODECS[codec as VideoCodecId]; const min=info?.qpMin??0, max=info?.qpMax??255;
  return Math.min(max, Math.max(min, Math.round(v)));
}
export const clampKbps = (v:number) => Math.max(10, Math.round(v));
export const evenRound = (v:number) => Math.max(2, Math.round(v/2)*2);
export const defaultAudioForContainer = (c:ContainerId):AudioCodecId => c==='mp4' ? 'aac' : 'opus';
export function makeDefaultSettings():EncodeSettings{
  return { version:1, name:'', videoCodec:'avc', container:'mp4', audioCodec:'aac', bitrateMode:'quantizer', quantizer:28, bitrateKbps:5000, audioBitrateKbps:128, audioChannels:null, width:null, height:null, framerate:null };
}
/** 72.A: コーデック・解像度・QPまたはビットレート・フレームレートの順 */
export function autoTitle(s:EncodeSettings, fallback={width:0,height:0,fps:0}):string{
  const info = CODECS[s.videoCodec]; const w=s.width??fallback.width, h=s.height??fallback.height, fps=s.framerate??fallback.fps;
  const res = w>0&&h>0 ? `${w}×${h}` : '元の解像度';
  const q = s.bitrateMode==='quantizer' ? `QP${s.quantizer}` : `${(s.bitrateKbps/1000).toFixed(1)}Mbps`;
  const f = fps>0 ? `${fps}fps` : '元のfps';
  return `${info?.label ?? s.videoCodec} ${res} ${q} ${f}`.trim();
}
/** 634: ファイル名に使えない文字を置換 */
export const sanitizeFilename = (name:string) => name.replace(/[\\/:*?"<>|]/g,'_').replace(/\s+/g,' ').trim() || 'video';
export function parseSettingsJson(text:string): { settings: EncodeSettings; notices: string[] } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch(e){ throw Object.assign(new Error(`設定JSONの解析に失敗しました: ${(e as Error).message}`),{code:'invalid_json'}); }
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw Object.assign(new Error('設定JSONはオブジェクトである必要があります'),{code:'invalid_settings'});
  const o = raw as Record<string,unknown>; const notices:string[]=[];
  const version = o.version===undefined ? 1 : Number(o.version);
  if (version > SETTINGS_VERSION) throw Object.assign(new Error(`未知の将来バージョン(${version})の設定は読み込めません`),{code:'unknown_version'});
  const s = makeDefaultSettings();
  // 375.A: 未知項目は無視。既知項目だけ検証して取り込む
  if (typeof o.name==='string') s.name=o.name.slice(0,50);
  if (typeof o.videoCodec==='string' && o.videoCodec in CODECS) s.videoCodec=o.videoCodec as VideoCodecId; else if(o.videoCodec) throw Object.assign(new Error(`このブラウザにないコーデックが指定されています: ${String(o.videoCodec)}`),{code:'unsupported_codec'});
  s.container = CODECS[s.videoCodec].defaultContainer;
  if (typeof o.container==='string' && CODECS[s.videoCodec].containers.includes(o.container as ContainerId)) s.container=o.container as ContainerId;
  else if (typeof o.container==='string') notices.push(`容器 ${o.container} は ${s.videoCodec} では使えないため ${s.container} にしました`);
  if (o.audioCodec==='aac'||o.audioCodec==='opus') s.audioCodec=o.audioCodec; else s.audioCodec=defaultAudioForContainer(s.container);
  if (o.bitrateMode==='quantizer'||o.bitrateMode==='variable'||o.bitrateMode==='constant') s.bitrateMode=o.bitrateMode;
  if (typeof o.quantizer==='number'){ const c=clampQuantizer(s.videoCodec,o.quantizer); if(c!==o.quantizer) notices.push(`QPを${c}に丸めました`); s.quantizer=c; }
  if (typeof o.bitrateKbps==='number') s.bitrateKbps=clampKbps(o.bitrateKbps);
  if (typeof o.audioBitrateKbps==='number') s.audioBitrateKbps=clampKbps(o.audioBitrateKbps);
  if (typeof o.audioChannels==='number' && o.audioChannels>=1) s.audioChannels=Math.min(8, Math.round(o.audioChannels));
  if (typeof o.width==='number'){ const e=evenRound(o.width); if(e!==o.width) notices.push(`幅を偶数 ${e} に直しました`); s.width=e; }
  if (typeof o.height==='number'){ const e=evenRound(o.height); if(e!==o.height) notices.push(`高さを偶数 ${e} に直しました`); s.height=e; }
  if (typeof o.framerate==='number'&&o.framerate>0) s.framerate=o.framerate;
  return { settings:s, notices };
}
export const AUDIO_BITRATE_CANDIDATES = [64,96,128,160,192,256,320];
export const FRAMERATE_CANDIDATES = [24,25,30,48,50,60,120];
