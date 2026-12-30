import JSZip from 'jszip';
import type { PluginFile } from '../data/pluginSources';

export interface BuildOverrides {
  sampleRate: 44100 | 48000;
  ringFrames: 8192 | 16384 | 32768;
  btDeviceName: string;
  preferredCodec: 'BB_CODEC_AAC' | 'BB_CODEC_SBC';
}

export const DEFAULT_OVERRIDES: BuildOverrides = {
  sampleRate: 48000,
  ringFrames: 16384,
  btDeviceName: 'PS4-BlueBridge',
  preferredCodec: 'BB_CODEC_AAC',
};

/**
 * Applies the user's live configuration overrides to source template content
 * so both the editor view and exported ZIP stay perfectly consistent.
 */
export function applyOverrides(file: PluginFile, overrides: BuildOverrides): string {
  let code = file.content;
  const safeName = (overrides.btDeviceName.trim() || 'PS4-BlueBridge').replace(/["\\]/g, '');

  if (file.id === 'ps4-host-plugin') {
    code = code
      .replace('#define PS4_AUDIO_SAMPLE_RATE  48000u', `#define PS4_AUDIO_SAMPLE_RATE  ${overrides.sampleRate}u`)
      .replace('#define PS4_RING_FRAMES        16384u', `#define PS4_RING_FRAMES        ${overrides.ringFrames}u`)
      .replace(/PS4-BlueBridge/g, safeName);
  } else if (file.id === 'ps4-bt-usb-hci') {
    code = code
      .replace(/PS4-BlueBridge/g, safeName)
      .replace('info.codec          = BB_CODEC_AAC;', `info.codec          = ${overrides.preferredCodec};`)
      .replace('info.sample_rate_hz = 48000u;', `info.sample_rate_hz = ${overrides.sampleRate}u;`)
      .replace(
        'info.bitrate_kbps   = 256u;',
        `info.bitrate_kbps   = ${overrides.preferredCodec === 'BB_CODEC_AAC' ? '256' : '328'}u;`
      );
  } else if (file.id === 'plugin-core') {
    code = code
      .replace('inst->config.sample_rate_hz = 48000;', `inst->config.sample_rate_hz = ${overrides.sampleRate};`)
      .replace('inst->config.ring_buffer_frames = 16384;', `inst->config.ring_buffer_frames = ${overrides.ringFrames};`)
      .replace('inst->stream_info.codec = BB_CODEC_AAC;', `inst->stream_info.codec = ${overrides.preferredCodec};`)
      .replace('inst->stream_info.sample_rate_hz = 48000;', `inst->stream_info.sample_rate_hz = ${overrides.sampleRate};`);
  } else if (file.id === 'plugin-host') {
    code = code
      .replace('cfg.sample_rate_hz = 48000;', `cfg.sample_rate_hz = ${overrides.sampleRate};`)
      .replace('cfg.ring_buffer_frames = 16384;', `cfg.ring_buffer_frames = ${overrides.ringFrames};`);
  } else if (file.id === 'apple-swift') {
    code = code
      .replace('sampleRate: Double = 48_000.0', `sampleRate: Double = ${overrides.sampleRate === 48000 ? '48_000.0' : '44_100.0'}`)
      .replace('ring_buffer_frames: 16_384', `ring_buffer_frames: ${overrides.ringFrames.toLocaleString('en-US').replace(',', '_')}`);
  } else if (file.id === 'android-kotlin') {
    code = code.replace(
      'sampleRateHz: Int = 48_000',
      `sampleRateHz: Int = ${overrides.sampleRate === 48000 ? '48_000' : '44_100'}`
    );
  } else if (file.id === 'android-jni') {
    code = code.replace('cfg.ring_buffer_frames = 16384;', `cfg.ring_buffer_frames = ${overrides.ringFrames};`);
  }

  return code;
}

export async function downloadProjectBundle(
  files: PluginFile[],
  overrides: BuildOverrides
): Promise<void> {
  const zip = new JSZip();
  const root = zip.folder('bluebridge-ps4-plugin');
  if (!root) return;

  for (const file of files) {
    root.file(file.path, applyOverrides(file, overrides));
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'bluebridge-ps4-plugin.zip';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadSingleFile(file: PluginFile, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
