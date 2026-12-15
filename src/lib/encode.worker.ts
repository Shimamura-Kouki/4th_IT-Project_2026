import {
  ALL_FORMATS, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget,
  Input, MkvOutputFormat, Mp4OutputFormat, Output, Quality,
  VideoSampleSink, VideoSampleSource, WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo
} from 'mediabunny';
import { clampQuantizer, defaultBitrateKbps, type EncodeSettings } from './settings';

interface Job { id: string; file: Blob; settings: EncodeSettings; srcMeta: { width: number; height: number; fps: number } }
const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
const fail = (id: string, e: unknown) => post({ type: 'error', id, code: (e as { code?: string })?.code ?? 'encode_failed', message: e instanceof Error ? e.message : String(e) });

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
  // 要求(b): ハードウェア優先、不可ならソフトウェアへ落とす（quantizer可否判定も同様）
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
  const audioTracks = await input.getAudioTracks();
  const outW = settings.width ?? msg.srcMeta.width;
  const outH = settings.height ?? msg.srcMeta.height;
  const fps = settings.framerate ?? msg.srcMeta.fps ?? 30;
  if (videoTrack && (!outW || !outH)) throw Object.assign(new Error('出力解像度を取得できませんでした'), { code: 'invalid_resolution' });
  if (!videoTrack && audioTracks.length === 0) throw Object.assign(new Error('映像も音声も見つかりませんでした'), { code: 'no_media_track' });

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

  // 137.A: AAC がエンコードできない環境では Opus に切り替える
  let audioCodec = settings.audioCodec;
  if (audioTracks.length) {
    const want = settings.audioCodec;
    let ok = false;
    try {
      ok = await canEncodeAudio(want, { numberOfChannels: 2, sampleRate: 48000, quality: new Quality({ bitrate: settings.audioBitrateKbps * 1000 }) });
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

  let videoSource: VideoSampleSource | null = null;
  if (videoTrack) {
    videoSource = new VideoSampleSource({
      codec: settings.videoCodec,
      quality,
      latencyMode: 'quality',
      hardwareAcceleration: selectedAcceleration,
      keyFrameInterval: 60 * 60 * 24, // 141.B
      // (a) fit は必須。常に指定する
      transform: { width: outW, height: outH, fit: 'fill', ...(settings.framerate ? { frameRate: settings.framerate } : {}) }
    });
    output.addVideoTrack(videoSource);
  }
  const audioSources = audioTracks.map(() => {
    const src = new AudioSampleSource({
      codec: audioCodec,
      quality: new Quality({ bitrate: settings.audioBitrateKbps * 1000 }),
      transform: { sampleRate: 48000 } // 160.B
    });
    output.addAudioTrack(src);
    return src;
  });
  await output.start();
  post({ type: 'progress', id, progress: 0, notices });

  if (videoSource && videoTrack) {
    const sink = new VideoSampleSink(videoTrack);
    let lastPct = -1;
    for await (const sample of sink.samples()) { // 147.A
      await videoSource.add(sample);
      sample.close();
      const p = duration > 0 ? Math.min(1, sample.timestamp / duration) : 0;
      if (Math.round(p * 100) !== lastPct) {
        lastPct = Math.round(p * 100);
        post({ type: 'progress', id, progress: p });
      }
    }
    videoSource.close();
  }
  for (let i = 0; i < audioTracks.length; i++) {
    const sink = new AudioSampleSink(audioTracks[i]);
    for await (const sample of sink.samples()) {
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

self.onmessage = async (ev: MessageEvent<Job | { type: 'cancel' }>) => {
  const msg = ev.data as Job;
  if ((msg as { type?: string }).type === 'cancel') return;
  const { id } = msg;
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
