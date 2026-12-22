import {
  ALL_FORMATS, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget,
  Input, MkvOutputFormat, Mp4OutputFormat, Output, Quality,
  VideoSampleSink, VideoSampleSource, WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo
} from 'mediabunny';
import { clampQuantizer, defaultBitrateKbps, type EncodeSettings } from './settings';
import { frameQueueLimit } from './queueLimits';
import { detectSubtitlesInFile } from './subtitleDetect';

interface Job { id: string; file: Blob; settings: EncodeSettings; srcMeta: { width: number; height: number; fps: number } }
const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
const fail = (id: string, e: unknown) => post({ type: 'error', id, code: (e as { code?: string })?.code ?? 'encode_failed', message: e instanceof Error ? e.message : String(e) });

// 748.A/749.A: 一時停止・止めた所から再開。フレーム投入の手前で止めるため、
// 既にエンコーダーへ渡した分はそのまま処理され、再開時は続きのフレームから投入する。
let paused = false;
let pauseWaiters: Array<() => void> = [];
function setPaused(next: boolean, id: string) {
  if (paused === next) return;
  paused = next;
  post({ type: next ? 'paused' : 'resumed', id });
  if (!next) {
    const waiters = pauseWaiters;
    pauseWaiters = [];
    for (const wake of waiters) wake();
  }
}
async function waitWhilePaused() {
  while (paused) await new Promise<void>((resolve) => pauseWaiters.push(resolve));
}

async function canVideo(cfg: { codec: string; width: number; height: number; frameRate: number; quality: Quality; hardwareAcceleration: 'prefer-hardware' | 'prefer-software' }) {
  try {
    return await canEncodeVideo(cfg.codec as Parameters<typeof canEncodeVideo>[0], {
      width: cfg.width,
      height: cfg.height,
      frameRate: cfg.frameRate,
      quality: cfg.quality,
      latencyMode: 'quality',
      hardwareAcceleration: cfg.hardwareAcceleration
    });
  } catch {
    return false;
  }
}

async function findVideoAcceleration(config: { codec: string; width: number; height: number; frameRate: number; quality: Quality }) {
  // ハードウェア優先（156.A）、不可ならソフトウェアへ落とす（quantizer可否判定も同様）
  for (const hardwareAcceleration of ['prefer-hardware', 'prefer-software'] as const) {
    if (await canVideo({ ...config, hardwareAcceleration })) return hardwareAcceleration;
  }
  return null;
}

async function runEncode(msg: Job, hardwareAcceleration: 'prefer-hardware' | 'prefer-software') {
  const { id, settings } = msg;
  const notices: string[] = [];
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(msg.file) });
  const videoTrack = await input.getPrimaryVideoTrack();
  // 164.A: 全ての音声トラックを引き継ぐ
  const audioTracks = await input.getAudioTracks();
  const outW = settings.width ?? msg.srcMeta.width;
  const outH = settings.height ?? msg.srcMeta.height;
  const fps = settings.framerate ?? msg.srcMeta.fps ?? 30;
  if (videoTrack && (!outW || !outH)) throw Object.assign(new Error('出力解像度を取得できませんでした'), { code: 'invalid_resolution' });
  if (!videoTrack && audioTracks.length === 0) throw Object.assign(new Error('映像も音声も見つかりませんでした'), { code: 'no_media_track' });

  // 163.A/489.A: Mediabunnyは字幕トラックを読めないため、通常経路では字幕を引き継げない。
  // 字幕らしい識別子があれば知らせて字幕なしで進む（ffmpeg.wasm経路では全字幕を引き継ぐ 490.A）。
  try {
    const subtitleMarkers = await detectSubtitlesInFile(msg.file);
    if (subtitleMarkers.length) {
      notices.push(`字幕トラック（${subtitleMarkers.join('、')}）を検出しましたが、通常経路では字幕を引き継げないため字幕なしで出力します（489.A）。字幕も引き継ぐ場合はffmpeg.wasm経路をご利用ください。`);
    }
  } catch { /* 検出失敗は無視して続行 */ }

  // 162: 回転など互換性が上がるものは映像に反映する
  let rotation = 0;
  if (videoTrack) {
    try { rotation = await videoTrack.getRotation(); } catch { rotation = 0; }
    if (rotation !== 0) notices.push(`回転情報（${rotation}度）を映像に反映して出力します（162）。`);
  }

  // 845.A: quantizer 不可環境では同じコーデックの variable+ビットレート（846式）へ切り替えて知らせる
  let effectiveMode = settings.bitrateMode;
  let effectiveBitrateKbps = settings.bitrateKbps;
  let quality: Quality;
  let selectedAcceleration = hardwareAcceleration;
  if (settings.bitrateMode === 'quantizer' && videoTrack) {
    const qp = clampQuantizer(settings.videoCodec, settings.quantizer);
    const q = new Quality({ quantizer: qp });
    const quantizerAccel = await findVideoAcceleration({ codec: settings.videoCodec, width: outW, height: outH, frameRate: fps, quality: q });
    if (quantizerAccel) {
      quality = q;
      selectedAcceleration = quantizerAccel;
    } else {
      effectiveMode = 'variable';
      effectiveBitrateKbps = defaultBitrateKbps(outW, outH, fps, settings.videoCodec); // 846
      quality = new Quality({ bitrate: effectiveBitrateKbps * 1000 });
      selectedAcceleration = (await findVideoAcceleration({ codec: settings.videoCodec, width: outW, height: outH, frameRate: fps, quality })) ?? 'prefer-software';
      notices.push(`quantizer（QP${qp}）がこの環境では使えないため、同じコーデックの variable + ${Math.round(effectiveBitrateKbps)}kbps に切り替えました（845.A・846）。`);
    }
  } else if (settings.bitrateMode === 'constant') {
    quality = new Quality({ bitrate: effectiveBitrateKbps * 1000, bitrateMode: 'constant' });
  } else {
    quality = new Quality({ bitrate: effectiveBitrateKbps * 1000 });
  }

  // 音声トラックごとのチャンネル数（161.A: 元のまま。813: ダウンミックス方向のみ）
  const audioChannels: number[] = [];
  for (const track of audioTracks) {
    let ch = 2;
    try { ch = await track.getNumberOfChannels(); } catch { ch = 2; }
    audioChannels.push(ch > 0 ? ch : 2);
  }
  const outChannels = audioChannels.map((ch) =>
    settings.audioChannels && settings.audioChannels > 0 && settings.audioChannels < ch ? settings.audioChannels : ch
  );
  if (outChannels.some((ch, i) => ch !== audioChannels[i])) {
    notices.push(`音声を${settings.audioChannels}チャンネルにダウンミックスします（813）。`);
  }

  // 137.A: AAC がエンコードできない環境では Opus に切り替える
  let audioCodec = settings.audioCodec;
  if (audioTracks.length) {
    const want = settings.audioCodec;
    const checkChannels = Math.max(...outChannels);
    let ok = false;
    try {
      ok = await canEncodeAudio(want, { numberOfChannels: checkChannels, sampleRate: 48000, quality: new Quality({ bitrate: settings.audioBitrateKbps * 1000 }) });
    } catch {
      ok = false;
    }
    if (!ok) {
      audioCodec = want === 'aac' ? 'opus' : 'aac';
      notices.push(`${want === 'aac' ? 'AAC' : 'Opus'} がこの環境ではエンコードできないため、${audioCodec === 'opus' ? 'Opus' : 'AAC'} に切り替えました（137.A）。`);
    }
    if (settings.container === 'webm' && audioCodec === 'aac') {
      audioCodec = 'opus';
      notices.push('WebM容器のため音声を Opus にしました。');
    }
    if (settings.container === 'mp4' && audioCodec === 'opus') {
      notices.push('MP4容器で Opus 音声を出力します（137.A）。');
    }
  }

  const format = settings.container === 'mp4' ? new Mp4OutputFormat() : settings.container === 'webm' ? new WebMOutputFormat() : new MkvOutputFormat();
  const output = new Output({ format, target: new BufferTarget() });
  const duration = await input.computeDuration().catch(() => 0);

  // 162/491.A/492.A: その他のメタデータ（タイトル・作成日時等）は引き継ぐ。
  // rawタグは容器が変わると意味を持たないため、同じ容器の場合だけ引き継ぐ。
  try {
    const tags = await input.getMetadataTags();
    const inputFormat = await input.getFormat().catch(() => null);
    const outMime = settings.container === 'mp4' ? 'video/mp4' : settings.container === 'webm' ? 'video/webm' : 'video/x-matroska';
    const copy = { ...tags };
    if (inputFormat && inputFormat.mimeType !== outMime) delete copy.raw;
    if (Object.keys(copy).length) output.setMetadataTags(copy);
  } catch { /* メタデータ取得失敗は無視して続行 */ }

  let videoSource: VideoSampleSource | null = null;
  if (videoTrack) {
    videoSource = new VideoSampleSource({
      codec: settings.videoCodec,
      quality,
      latencyMode: 'quality', // 140.A
      hardwareAcceleration: selectedAcceleration,
      keyFrameInterval: 60 * 60 * 24, // 141.B
      // fit は必須。force で回転・反転を映像に焼き込む（162）
      transform: { width: outW, height: outH, fit: 'fill', force: true, ...(settings.framerate ? { frameRate: settings.framerate } : {}) }
    });
    const [languageCode, name, disposition] = await Promise.all([
      videoTrack.getLanguageCode().catch(() => undefined),
      videoTrack.getName().catch(() => undefined),
      videoTrack.getDisposition().catch(() => undefined)
    ]);
    output.addVideoTrack(videoSource, { languageCode, name: name ?? undefined, disposition });
  }
  const audioSources: AudioSampleSource[] = [];
  for (let i = 0; i < audioTracks.length; i++) {
    const src = new AudioSampleSource({
      codec: audioCodec,
      quality: new Quality({ bitrate: settings.audioBitrateKbps * 1000 }),
      // 160.B: 48kHz統一。161.A/813: チャンネルは元のまま、指定時のみダウンミックス
      transform: { sampleRate: 48000, ...(outChannels[i] !== audioChannels[i] ? { numberOfChannels: outChannels[i] } : {}) }
    });
    const track = audioTracks[i];
    const [languageCode, name, disposition] = await Promise.all([
      track.getLanguageCode().catch(() => undefined),
      track.getName().catch(() => undefined),
      track.getDisposition().catch(() => undefined)
    ]);
    output.addAudioTrack(src, { languageCode, name: name ?? undefined, disposition });
    audioSources.push(src);
  }
  await output.start();
  post({ type: 'progress', id, progress: 0, notices });

  if (videoSource && videoTrack) {
    const sink = new VideoSampleSink(videoTrack);
    // 147.A: フレームキューを制限する。エンコーダーへ渡して完了待ちのフレーム数を上限以下に保つ。
    const limit = frameQueueLimit(outW, outH);
    const inFlight: Array<Promise<void>> = [];
    let lastPct = -1;
    for await (const sample of sink.samples()) {
      await waitWhilePaused();
      const added = videoSource.add(sample).then(() => sample.close());
      inFlight.push(added);
      if (inFlight.length >= limit) await inFlight.shift();
      const p = duration > 0 ? Math.min(1, sample.timestamp / duration) : 0;
      if (Math.round(p * 100) !== lastPct) {
        lastPct = Math.round(p * 100);
        post({ type: 'progress', id, progress: p });
      }
    }
    await Promise.all(inFlight);
    videoSource.close();
  }
  for (let i = 0; i < audioTracks.length; i++) {
    const sink = new AudioSampleSink(audioTracks[i]);
    for await (const sample of sink.samples()) {
      await waitWhilePaused();
      await audioSources[i].add(sample);
      sample.close();
    }
    audioSources[i].close();
  }
  await output.finalize();
  const buf = output.target.buffer;
  if (!buf) throw Object.assign(new Error('出力データが空でした'), { code: 'empty_output' });
  const mime = settings.container === 'mp4' ? 'video/mp4' : settings.container === 'webm' ? 'video/webm' : 'video/x-matroska';
  return {
    buffer: buf,
    mime,
    container: settings.container,
    notices,
    effective: { bitrateMode: effectiveMode, quantizer: effectiveMode === 'quantizer' ? settings.quantizer : undefined, bitrateKbps: effectiveBitrateKbps, audioCodec }
  };
}

self.onmessage = async (ev: MessageEvent<Job | { type: string; id?: string }>) => {
  const msg = ev.data as Job & { type?: string };
  if (msg.type === 'pause') { setPaused(true, msg.id ?? ''); return; }
  if (msg.type === 'resume') { setPaused(false, msg.id ?? ''); return; }
  if (msg.type === 'cancel') return;
  const { id } = msg;
  paused = false;
  try {
    try {
      const result = await runEncode(msg, 'prefer-hardware');
      post({ type: 'done', id, ...result }, [result.buffer]);
      return;
    } catch (e) {
      // ハードウェア優先で実エンコードが失敗した場合、ソフトウェアで1回だけ再試行
      const msgText = e instanceof Error ? e.message : String(e);
      post({ type: 'progress', id, progress: 0, notices: [`ハードウェア優先のエンコードに失敗したため、ソフトウェアへ切り替えて再試行します。（${msgText.slice(0, 120)}）`] });
      const result = await runEncode(msg, 'prefer-software');
      result.notices = ['ハードウェア優先のエンコードに失敗したため、ソフトウェアで再試行しました。', ...result.notices];
      post({ type: 'done', id, ...result }, [result.buffer]);
      return;
    }
  } catch (e) {
    fail(id, e);
  }
};
export {};
