export interface AbiFieldSpec {
  name: string;
  cType: string;
  offset: number;
  size: number;
  purpose: string;
}

export interface AbiStructSpec {
  name: string;
  totalBytes: number;
  alignment: number;
  description: string;
  fields: AbiFieldSpec[];
}

export interface AbiTargetSpec {
  platform: string;
  abi: string;
  pointerWidth: string;
  callingConv: string;
  binaryExt: string;
  pageSize: string;
  bluetoothStack: string;
  status: 'Full A2DP Sink' | 'Host / Capture Bridge';
}

export const ABI_STRUCTS: AbiStructSpec[] = [
  {
    name: 'BlueBridgeConfig',
    totalBytes: 24,
    alignment: 4,
    description: 'Passed by the real host into bb_configure() before starting the audio stream.',
    fields: [
      { name: 'struct_size', cType: 'uint32_t', offset: 0, size: 4, purpose: 'Caller sizeof(BlueBridgeConfig) for forward compatibility' },
      { name: 'sample_rate_hz', cType: 'uint32_t', offset: 4, size: 4, purpose: 'Hardware output sample rate (44100 or 48000 Hz)' },
      { name: 'frames_per_block', cType: 'uint32_t', offset: 8, size: 4, purpose: 'Real-time callback quantum (128, 256, 512, or 1024)' },
      { name: 'channels', cType: 'uint32_t', offset: 12, size: 4, purpose: 'Output channel count (1 mono or 2 stereo)' },
      { name: 'ring_buffer_frames', cType: 'uint32_t', offset: 16, size: 4, purpose: 'Power-of-two jitter buffer capacity' },
      { name: 'initial_gain', cType: 'float', offset: 20, size: 4, purpose: 'Linear playback gain clamped to [0.0, 2.0]' },
    ],
  },
  {
    name: 'BlueBridgeStreamInfo',
    totalBytes: 88,
    alignment: 4,
    description: 'Describes the active Bluetooth A2DP link negotiated between phone and host.',
    fields: [
      { name: 'struct_size', cType: 'uint32_t', offset: 0, size: 4, purpose: 'Caller sizeof(BlueBridgeStreamInfo)' },
      { name: 'codec', cType: 'int32_t', offset: 4, size: 4, purpose: 'BBCodec enum (SBC, AAC, aptX, aptX HD, LDAC)' },
      { name: 'state', cType: 'int32_t', offset: 8, size: 4, purpose: 'BBConnectionState enum' },
      { name: 'sample_rate_hz', cType: 'uint32_t', offset: 12, size: 4, purpose: 'Decoded stream sample rate' },
      { name: 'bitrate_kbps', cType: 'uint32_t', offset: 16, size: 4, purpose: 'Active encoded Bluetooth bitrate' },
      { name: 'channels', cType: 'uint32_t', offset: 20, size: 4, purpose: 'Encoded channel count' },
      { name: 'device_name[64]', cType: 'char[64]', offset: 24, size: 64, purpose: 'Null-terminated UTF-8 phone name' },
    ],
  },
  {
    name: 'BlueBridgeTrackMeta',
    totalBytes: 408,
    alignment: 8,
    description: 'AVRCP Now Playing track metadata snapshot exchanged across the ABI boundary.',
    fields: [
      { name: 'struct_size', cType: 'uint32_t', offset: 0, size: 4, purpose: 'Caller sizeof(BlueBridgeTrackMeta)' },
      { name: 'reserved', cType: 'uint32_t', offset: 4, size: 4, purpose: 'Explicit padding for deterministic 8-byte alignment' },
      { name: 'duration_ms', cType: 'int64_t', offset: 8, size: 8, purpose: 'Track duration in milliseconds' },
      { name: 'position_ms', cType: 'int64_t', offset: 16, size: 8, purpose: 'Elapsed playback position in milliseconds' },
      { name: 'title[128]', cType: 'char[128]', offset: 24, size: 128, purpose: 'Null-terminated UTF-8 track title' },
      { name: 'artist[128]', cType: 'char[128]', offset: 152, size: 128, purpose: 'Null-terminated UTF-8 artist name' },
      { name: 'album[128]', cType: 'char[128]', offset: 280, size: 128, purpose: 'Null-terminated UTF-8 album name' },
    ],
  },
  {
    name: 'BlueBridgeTelemetry',
    totalBytes: 40,
    alignment: 8,
    description: 'Lock-free snapshot read by the host UI thread without locking the audio thread.',
    fields: [
      { name: 'struct_size', cType: 'uint32_t', offset: 0, size: 4, purpose: 'Caller sizeof(BlueBridgeTelemetry)' },
      { name: 'available_frames', cType: 'uint32_t', offset: 4, size: 4, purpose: 'Buffered stereo frames ready for playback' },
      { name: 'underrun_count', cType: 'uint32_t', offset: 8, size: 4, purpose: 'Buffer empty events since start' },
      { name: 'overrun_count', cType: 'uint32_t', offset: 12, size: 4, purpose: 'Dropped frames due to full ring buffer' },
      { name: 'peak_left', cType: 'float', offset: 16, size: 4, purpose: 'Latest left-channel peak amplitude [0..1]' },
      { name: 'peak_right', cType: 'float', offset: 20, size: 4, purpose: 'Latest right-channel peak amplitude [0..1]' },
      { name: 'estimated_latency_ms', cType: 'float', offset: 24, size: 4, purpose: 'Buffered + block delay in milliseconds' },
      { name: 'reserved', cType: 'uint32_t', offset: 28, size: 4, purpose: 'Explicit padding before 64-bit counter' },
      { name: 'total_frames_out', cType: 'uint64_t', offset: 32, size: 8, purpose: 'Cumulative frames rendered by audio thread' },
    ],
  },
];

export const ABI_TARGETS: AbiTargetSpec[] = [
  {
    platform: 'PlayStation 4 (Orbis OS / GoldHEN PRX)',
    abi: 'x86_64-freebsd12-elf',
    pointerWidth: '64-bit',
    callingConv: 'System V AMD64',
    binaryExt: 'bluebridge_ps4.prx',
    pageSize: '16 KB',
    bluetoothStack: 'USB BT HCI Dongle (A2DP) / sceAudioOut',
    status: 'Full A2DP Sink',
  },
  {
    platform: 'Android (Modern Phones & Automotive)',
    abi: 'arm64-v8a',
    pointerWidth: '64-bit',
    callingConv: 'AAPCS64',
    binaryExt: 'libbluebridge.so',
    pageSize: '16 KB',
    bluetoothStack: 'Android BluetoothA2dpSink / AudioTrack',
    status: 'Full A2DP Sink',
  },
  {
    platform: 'Android (Legacy 32-bit)',
    abi: 'armeabi-v7a',
    pointerWidth: '32-bit',
    callingConv: 'AAPCS-VFP',
    binaryExt: 'libbluebridge.so',
    pageSize: '4 KB',
    bluetoothStack: 'Android Bluetooth / AudioTrack',
    status: 'Full A2DP Sink',
  },
  {
    platform: 'Android Emulator / x86 Hosts',
    abi: 'x86_64',
    pointerWidth: '64-bit',
    callingConv: 'System V AMD64',
    binaryExt: 'libbluebridge.so',
    pageSize: '16 KB',
    bluetoothStack: 'Host Loopback / AudioTrack',
    status: 'Host / Capture Bridge',
  },
  {
    platform: 'Apple iOS (iPhone & iPad)',
    abi: 'ios-arm64',
    pointerWidth: '64-bit',
    callingConv: 'AAPCS64',
    binaryExt: 'BlueBridge.xcframework',
    pageSize: '16 KB',
    bluetoothStack: 'AVAudioSession / CarPlay / AirPlay',
    status: 'Host / Capture Bridge',
  },
  {
    platform: 'Apple macOS (Universal)',
    abi: 'arm64 + x86_64',
    pointerWidth: '64-bit',
    callingConv: 'AAPCS64 / SysV',
    binaryExt: 'libbluebridge.dylib',
    pageSize: '16 KB / 4 KB',
    bluetoothStack: 'IOBluetooth + CoreAudio',
    status: 'Full A2DP Sink',
  },
  {
    platform: 'Embedded Linux / Windows Host',
    abi: 'x86_64 / aarch64',
    pointerWidth: '64-bit',
    callingConv: 'SysV / MS x64 (__cdecl)',
    binaryExt: '.so / .dll',
    pageSize: '4 KB',
    bluetoothStack: 'BlueZ PipeWire / WASAPI',
    status: 'Full A2DP Sink',
  },
];

export interface CodecSpec {
  id: string;
  label: string;
  bitrateKbps: number;
  maxSampleRate: number;
  latencyFloorMs: number;
  appleSupport: string;
  androidSupport: string;
}

export const CODEC_SPECS: CodecSpec[] = [
  {
    id: 'SBC',
    label: 'SBC',
    bitrateKbps: 328,
    maxSampleRate: 48000,
    latencyFloorMs: 38,
    appleSupport: 'Mandatory baseline',
    androidSupport: 'Mandatory baseline',
  },
  {
    id: 'AAC',
    label: 'AAC-LC',
    bitrateKbps: 256,
    maxSampleRate: 48000,
    latencyFloorMs: 32,
    appleSupport: 'Native preferred codec',
    androidSupport: 'Widely supported',
  },
  {
    id: 'APTX_HD',
    label: 'aptX HD',
    bitrateKbps: 576,
    maxSampleRate: 48000,
    latencyFloorMs: 24,
    appleSupport: 'Fallback to AAC/SBC',
    androidSupport: 'Supported on Qualcomm devices',
  },
  {
    id: 'LDAC',
    label: 'LDAC',
    bitrateKbps: 990,
    maxSampleRate: 96000,
    latencyFloorMs: 28,
    appleSupport: 'Fallback to AAC/SBC',
    androidSupport: 'Android 8+ system encoder',
  },
];

export const ABI_RULES = [
  {
    title: 'Single exported symbol (bb_get_api)',
    detail: 'Both CMake and platform build files compile with -fvisibility=hidden so internal C++ symbols never leak or collide with host libraries.',
  },
  {
    title: 'Zero C++ types across the boundary',
    detail: 'No std::string, std::vector, exceptions, or RTTI cross the shared library boundary. Strings are fixed UTF-8 char arrays with explicit lengths.',
  },
  {
    title: 'Explicit struct_size versioning',
    detail: 'Every public struct begins with uint32_t struct_size. Hosts set sizeof(Struct) so minor ABI upgrades can append new fields safely.',
  },
  {
    title: 'Deterministic 4- and 8-byte alignment',
    detail: 'Manual reserved padding prevents hidden compiler gaps between MSVC, Clang (Apple), and NDK Clang (Android). Verified by static_assert.',
  },
  {
    title: 'Real-time lock-free audio thread',
    detail: 'process_audio_block() never allocates memory, never takes a mutex, and never executes OS calls—using an SPSC atomic ring buffer exclusively.',
  },
  {
    title: 'PS4 Orbis OS 16-byte stack & PRX exports',
    detail: 'PS4 modules follow System V AMD64 ABI (RDI, RSI, RDX, RCX, R8, R9) with 16-byte aligned RSP at call sites. Export only module_start, module_stop, and bb_get_api.',
  },
  {
    title: 'Android 15 16KB ELF page alignment',
    detail: 'CMake applies -Wl,-z,max-page-size=16384 for Android builds so libbluebridge.so runs on both legacy 4KB and new 16KB memory-page kernels.',
  },
];
