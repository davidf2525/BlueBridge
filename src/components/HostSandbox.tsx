import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Upload,
  Bluetooth,
} from 'lucide-react';
import type { BuildOverrides } from '../utils/exportBundle';

interface HostSandboxProps {
  overrides: BuildOverrides;
}

type PhoneProfile = 'iphone' | 'android' | 'local';

interface SynthTrack {
  title: string;
  artist: string;
  album: string;
  bpm: number;
  notes: number[];
  bass: number[];
}

const DEMO_TRACKS: SynthTrack[] = [
  {
    title: 'Midnight Drift',
    artist: 'BlueBridge Synth',
    album: 'A2DP Test Signals',
    bpm: 98,
    notes: [261.63, 329.63, 392.0, 493.88, 220.0, 261.63, 329.63, 392.0],
    bass: [65.41, 65.41, 55.0, 55.0],
  },
  {
    title: 'Orbital Pulse',
    artist: 'BlueBridge Synth',
    album: 'Orbis Audio Calibration',
    bpm: 112,
    notes: [293.66, 349.23, 440.0, 523.25, 246.94, 293.66, 392.0, 440.0],
    bass: [73.42, 73.42, 61.74, 61.74],
  },
  {
    title: 'Harbor Echo',
    artist: 'BlueBridge Synth',
    album: '48 kHz Reference',
    bpm: 84,
    notes: [196.0, 246.94, 293.66, 369.99, 220.0, 261.63, 329.63, 392.0],
    bass: [49.0, 49.0, 55.0, 55.0],
  },
];

interface EventEntry {
  id: number;
  time: string;
  source: string;
  message: string;
}

function nowTimestamp(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

export const HostSandbox: React.FC<HostSandboxProps> = ({ overrides }) => {
  const [phoneProfile, setPhoneProfile] = useState<PhoneProfile>('iphone');
  const [trackIndex, setTrackIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [gain, setGain] = useState(0.75);
  const [muted, setMuted] = useState(false);
  const [gameDucking, setGameDucking] = useState(false);
  const [localFileName, setLocalFileName] = useState<string | null>(null);
  const [localAudioUrl, setLocalAudioUrl] = useState<string | null>(null);
  const [btScanMessage, setBtScanMessage] = useState<string | null>(null);
  const [vuLevel, setVuLevel] = useState({ left: 0, right: 0 });
  const [events, setEvents] = useState<EventEntry[]>([
    {
      id: 1,
      time: nowTimestamp(),
      source: 'PS4 Host',
      message: `sceAudioOutOpen(PORT_TYPE_BGM, ${overrides.sampleRate} Hz, 256 frames, S16_STEREO)`,
    },
    {
      id: 2,
      time: nowTimestamp(),
      source: 'USB HCI',
      message: `Advertising '${overrides.btDeviceName || 'PS4-BlueBridge'}' as Audio/Video Loudspeaker`,
    },
  ]);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const stepTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const mediaSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const stepCounterRef = useRef(0);
  const eventIdRef = useRef(3);

  const pushEvent = useCallback((source: string, message: string) => {
    setEvents((prev) => [
      { id: eventIdRef.current++, time: nowTimestamp(), source, message },
      ...prev.slice(0, 11),
    ]);
  }, []);

  const ensureAudioGraph = useCallback(() => {
    if (!audioCtxRef.current) {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtor();
      const master = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.78;
      master.connect(analyser);
      analyser.connect(ctx.destination);
      audioCtxRef.current = ctx;
      masterGainRef.current = master;
      analyserRef.current = analyser;
    }
    if (audioCtxRef.current.state === 'suspended') {
      void audioCtxRef.current.resume();
    }
    return audioCtxRef.current;
  }, []);

  // Update master gain live
  useEffect(() => {
    if (masterGainRef.current && audioCtxRef.current) {
      const effectiveGain = muted ? 0 : gameDucking ? gain * 0.35 : gain;
      masterGainRef.current.gain.setTargetAtTime(
        effectiveGain,
        audioCtxRef.current.currentTime,
        0.04
      );
    }
  }, [gain, muted, gameDucking]);

  // Clean up audio object URL & timers on unmount
  useEffect(() => {
    return () => {
      if (stepTimerRef.current) window.clearInterval(stepTimerRef.current);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (localAudioUrl) URL.revokeObjectURL(localAudioUrl);
      if (audioCtxRef.current) void audioCtxRef.current.close();
    };
  }, [localAudioUrl]);

  // Draw live waveform & VU meters
  useEffect(() => {
    const draw = () => {
      const canvas = canvasRef.current;
      const analyser = analyserRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const width = canvas.width;
          const height = canvas.height;
          ctx.fillStyle = '#0B0F16';
          ctx.fillRect(0, 0, width, height);

          // Center guide line
          ctx.strokeStyle = '#1E2736';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(0, height / 2);
          ctx.lineTo(width, height / 2);
          ctx.stroke();

          if (analyser && isPlaying) {
            const data = new Uint8Array(analyser.fftSize);
            analyser.getByteTimeDomainData(data);

            ctx.strokeStyle = '#2E8BFF';
            ctx.lineWidth = 2;
            ctx.beginPath();
            const sliceWidth = width / data.length;
            let sumSq = 0;
            for (let i = 0; i < data.length; i++) {
              const v = (data[i] - 128) / 128;
              sumSq += v * v;
              const y = height / 2 + v * (height * 0.42);
              const x = i * sliceWidth;
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.stroke();

            const rms = Math.min(1, Math.sqrt(sumSq / data.length) * 3.1);
            setVuLevel({
              left: Math.min(1, rms * 1.04),
              right: Math.min(1, rms * 0.96),
            });
          } else {
            ctx.strokeStyle = '#243044';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(0, height / 2);
            ctx.lineTo(width, height / 2);
            ctx.stroke();
            setVuLevel({ left: 0, right: 0 });
          }
        }
      }
      if (isPlaying) {
        rafRef.current = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying]);

  const stopPlayback = useCallback(() => {
    if (stepTimerRef.current) {
      window.clearInterval(stepTimerRef.current);
      stepTimerRef.current = null;
    }
    if (audioElRef.current) {
      audioElRef.current.pause();
    }
    setIsPlaying(false);
  }, []);

  const triggerSynthNote = useCallback(
    (track: SynthTrack) => {
      const ctx = ensureAudioGraph();
      const master = masterGainRef.current;
      if (!master) return;

      const step = stepCounterRef.current++;
      const now = ctx.currentTime;

      // Soft warm pad/pluck note
      const freq = track.notes[step % track.notes.length];
      const osc = ctx.createOscillator();
      const noteGain = ctx.createGain();
      osc.type = phoneProfile === 'iphone' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now);

      noteGain.gain.setValueAtTime(0.001, now);
      noteGain.gain.exponentialRampToValueAtTime(0.22, now + 0.03);
      noteGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

      osc.connect(noteGain);
      noteGain.connect(master);
      osc.start(now);
      osc.stop(now + 0.5);

      // Gentle bass pulse every 2 steps
      if (step % 2 === 0) {
        const bassFreq = track.bass[Math.floor(step / 2) % track.bass.length];
        const sub = ctx.createOscillator();
        const subGain = ctx.createGain();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(bassFreq, now);
        subGain.gain.setValueAtTime(0.001, now);
        subGain.gain.exponentialRampToValueAtTime(0.26, now + 0.02);
        subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
        sub.connect(subGain);
        subGain.connect(master);
        sub.start(now);
        sub.stop(now + 0.6);
      }
    },
    [ensureAudioGraph, phoneProfile]
  );

  const startPlayback = useCallback(
    (indexOverride?: number) => {
      const ctx = ensureAudioGraph();
      const activeIdx = indexOverride ?? trackIndex;
      const track = DEMO_TRACKS[activeIdx];

      if (stepTimerRef.current) {
        window.clearInterval(stepTimerRef.current);
        stepTimerRef.current = null;
      }

      if (masterGainRef.current) {
        const effectiveGain = muted ? 0 : gameDucking ? gain * 0.35 : gain;
        masterGainRef.current.gain.setValueAtTime(effectiveGain, ctx.currentTime);
      }

      if (phoneProfile === 'local' && localAudioUrl && audioElRef.current) {
        if (!mediaSourceRef.current && masterGainRef.current) {
          mediaSourceRef.current = ctx.createMediaElementSource(audioElRef.current);
          mediaSourceRef.current.connect(masterGainRef.current);
        }
        void audioElRef.current.play();
        pushEvent('AVRCP', `PLAY · local stream "${localFileName ?? 'audio file'}"`);
      } else {
        if (audioElRef.current) audioElRef.current.pause();
        const intervalMs = Math.round((60 / track.bpm / 2) * 1000);
        triggerSynthNote(track);
        stepTimerRef.current = window.setInterval(() => triggerSynthNote(track), intervalMs);
        pushEvent(
          'AVRCP',
          `PLAY · "${track.title}" via ${phoneProfile === 'iphone' ? 'AAC-LC 256 kbps' : 'SBC 328 kbps'}`
        );
      }
      setIsPlaying(true);
    },
    [
      ensureAudioGraph,
      trackIndex,
      muted,
      gameDucking,
      gain,
      phoneProfile,
      localAudioUrl,
      localFileName,
      triggerSynthNote,
      pushEvent,
    ]
  );

  const handleTogglePlay = () => {
    if (isPlaying) {
      stopPlayback();
      pushEvent('AVRCP', 'PAUSE · sent panel opcode 0x46 over L2CAP PSM 0x0017');
    } else {
      startPlayback();
    }
  };

  const handleSwitchTrack = (delta: number) => {
    const next = (trackIndex + delta + DEMO_TRACKS.length) % DEMO_TRACKS.length;
    setTrackIndex(next);
    pushEvent(
      'AVRCP',
      `${delta > 0 ? 'NEXT' : 'PREV'} · "${DEMO_TRACKS[next].title}"`
    );
    if (isPlaying && phoneProfile !== 'local') {
      startPlayback(next);
    }
  };

  const handleUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localAudioUrl) URL.revokeObjectURL(localAudioUrl);
    const url = URL.createObjectURL(file);
    setLocalAudioUrl(url);
    setLocalFileName(file.name);
    setPhoneProfile('local');
    stopPlayback();
    pushEvent('A2DP', `Loaded local source "${file.name}" for playback test`);
  };

  const handleBluetoothScan = async () => {
    const nav = navigator as Navigator & {
      bluetooth?: { requestDevice: (opts: { acceptAllDevices: boolean }) => Promise<{ name?: string }> };
    };
    if (!nav.bluetooth) {
      setBtScanMessage(
        'Web Bluetooth is unavailable in this browser (e.g. iOS Safari or restricted iframe). Use the built-in synth or upload an audio file to test playback.'
      );
      return;
    }
    try {
      const device = await nav.bluetooth.requestDevice({ acceptAllDevices: true });
      const devName = device.name || 'Unnamed Bluetooth Device';
      setBtScanMessage(`Selected device: ${devName}`);
      pushEvent('USB HCI', `Browser selected Bluetooth device "${devName}"`);
    } catch {
      setBtScanMessage('Bluetooth scan cancelled or blocked by browser permissions.');
    }
  };

  const activeTrack = DEMO_TRACKS[trackIndex];
  const codecLabel =
    phoneProfile === 'iphone'
      ? 'AAC-LC · 256 kbps'
      : phoneProfile === 'android'
      ? 'SBC · 328 kbps'
      : 'PCM · Local file';
  const estLatencyMs = ((overrides.ringFrames + 256) / overrides.sampleRate) * 1000;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1E2736] pb-5">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[#F1F5F9]">
            PS4 Audio Host &amp; A2DP Playback Sandbox
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Preview how the C ABI ring buffer mixes paired iPhone or Android audio into PS4 sceAudioOut using real Web Audio output.
          </p>
        </div>

        <button
          type="button"
          onClick={handleBluetoothScan}
          className="flex h-9 items-center gap-2 rounded-md border border-[#2A364B] bg-[#161D29] px-3.5 text-xs font-medium text-[#E2E8F0] hover:bg-[#1E2736] whitespace-nowrap shrink-0"
        >
          <Bluetooth aria-hidden="true" className="h-3.5 w-3.5 text-[#2E8BFF]" />
          Try Web Bluetooth scan
        </button>
      </div>

      {btScanMessage && (
        <div className="rounded-md border border-[#2A364B] bg-[#11161F] px-4 py-3 text-xs text-[#94A3B8]">
          {btScanMessage}
        </div>
      )}

      {/* Hidden HTML5 audio element for uploaded tracks */}
      <audio
        ref={audioElRef}
        src={localAudioUrl ?? undefined}
        loop
        onEnded={() => setIsPlaying(false)}
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px] items-start">
        {/* Main playback & waveform console */}
        <section className="flex flex-col gap-6 rounded-lg border border-[#1E2736] bg-[#11161F] p-6">
          {/* Source profile selector */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-1 rounded-md border border-[#232D3F] bg-[#0B0F16] p-1">
              {(
                [
                  { id: 'iphone', label: 'iPhone (AAC-LC)' },
                  { id: 'android', label: 'Android (SBC)' },
                  { id: 'local', label: 'Local audio file' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setPhoneProfile(tab.id);
                    pushEvent('A2DP', `Switched source profile to ${tab.label}`);
                    if (isPlaying && tab.id === 'local' && !localAudioUrl) {
                      stopPlayback();
                    }
                  }}
                  className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    phoneProfile === tab.id
                      ? 'bg-[#2E8BFF] text-white'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <label className="flex h-9 cursor-pointer items-center gap-2 rounded-md border border-[#2A364B] bg-[#161D29] px-3 text-xs font-medium text-[#E2E8F0] hover:bg-[#1E2736] whitespace-nowrap shrink-0">
              <Upload aria-hidden="true" className="h-3.5 w-3.5 text-[#94A3B8]" />
              Load MP3/WAV
              <input
                type="file"
                accept="audio/*"
                onChange={handleUploadFile}
                className="sr-only"
              />
            </label>
          </div>

          {/* Now Playing readout */}
          <div className="flex flex-wrap items-baseline justify-between gap-3 border-t border-[#1E2736] pt-5">
            <div>
              <h3 className="text-lg font-semibold text-[#F1F5F9]">
                {phoneProfile === 'local'
                  ? localFileName ?? 'No audio file loaded'
                  : activeTrack.title}
              </h3>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                {phoneProfile === 'local'
                  ? 'Upload an MP3, WAV, M4A, or OGG file above to stream through the sandbox.'
                  : `${activeTrack.artist} · ${activeTrack.album}`}
              </p>
            </div>
            <span className="font-mono text-xs text-[#94A3B8] tabular-nums whitespace-nowrap shrink-0">
              {isPlaying ? 'Playing' : 'Stopped'} · {codecLabel} · {overrides.sampleRate / 1000} kHz
            </span>
          </div>

          {/* Live waveform canvas */}
          <div className="overflow-hidden rounded-md border border-[#1E2736] bg-[#0B0F16]">
            <canvas
              ref={canvasRef}
              width={720}
              height={160}
              aria-label="Live stereo audio waveform"
              className="block h-[160px] w-full"
            />
          </div>

          {/* Stereo VU bars */}
          <div className="grid grid-cols-2 gap-4">
            {[
              { label: 'L', level: vuLevel.left },
              { label: 'R', level: vuLevel.right },
            ].map((ch) => (
              <div key={ch.label} className="flex items-center gap-3">
                <span className="w-4 font-mono text-xs text-[#64748B]">{ch.label}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-sm bg-[#0B0F16]">
                  <div
                    className="h-full origin-left bg-[#2E8BFF] transition-transform duration-75"
                    style={{ transform: `scaleX(${Math.max(0.02, ch.level)})` }}
                  />
                </div>
                <span className="w-10 text-right font-mono text-xs text-[#94A3B8] tabular-nums">
                  {Math.round(ch.level * 100)}%
                </span>
              </div>
            ))}
          </div>

          {/* Transport & mixer controls */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[#1E2736] pt-5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Previous track"
                onClick={() => handleSwitchTrack(-1)}
                className="flex h-10 w-10 items-center justify-center rounded-md border border-[#2A364B] bg-[#161D29] text-[#E2E8F0] hover:bg-[#1E2736]"
              >
                <SkipBack className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleTogglePlay}
                disabled={phoneProfile === 'local' && !localAudioUrl}
                className="flex h-10 items-center gap-2 rounded-md bg-[#2E8BFF] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#4A9BFF] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {isPlaying ? (
                  <>
                    <Pause className="h-4 w-4" />
                    Pause
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4" />
                    Play audio
                  </>
                )}
              </button>
              <button
                type="button"
                aria-label="Next track"
                onClick={() => handleSwitchTrack(1)}
                className="flex h-10 w-10 items-center justify-center rounded-md border border-[#2A364B] bg-[#161D29] text-[#E2E8F0] hover:bg-[#1E2736]"
              >
                <SkipForward className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                aria-label={muted ? 'Unmute output' : 'Mute output'}
                onClick={() => {
                  const next = !muted;
                  setMuted(next);
                  pushEvent('Mixer', next ? 'Output muted' : 'Output unmuted');
                }}
                className="flex h-9 w-9 items-center justify-center rounded-md border border-[#2A364B] bg-[#161D29] text-[#E2E8F0] hover:bg-[#1E2736]"
              >
                {muted ? <VolumeX className="h-4 w-4 text-[#F87171]" /> : <Volume2 className="h-4 w-4" />}
              </button>

              <label className="flex items-center gap-2.5 text-xs text-[#94A3B8]">
                <span className="whitespace-nowrap">Host gain</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={gain}
                  onChange={(e) => setGain(Number(e.target.value))}
                  className="w-28 accent-[#2E8BFF]"
                />
                <span className="w-9 text-right font-mono text-[#E2E8F0] tabular-nums">
                  {Math.round(gain * 100)}%
                </span>
              </label>

              <button
                type="button"
                onClick={() => {
                  const next = !gameDucking;
                  setGameDucking(next);
                  pushEvent('PS4 BGM', next ? 'Game audio ducking enabled (-9 dB)' : 'Game audio ducking disabled');
                }}
                className={`h-9 rounded-md border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  gameDucking
                    ? 'border-[#2E8BFF] bg-[#2E8BFF]/15 text-[#7AB8FF]'
                    : 'border-[#2A364B] bg-[#161D29] text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                Game ducking: {gameDucking ? 'On' : 'Off'}
              </button>
            </div>
          </div>

          {/* Configured C ABI ring stats */}
          <div className="grid grid-cols-2 gap-4 border-t border-[#1E2736] pt-4 sm:grid-cols-4">
            <div>
              <div className="text-xs text-[#64748B]">Output port</div>
              <div className="mt-1 font-mono text-xs font-medium text-[#E2E8F0]">BGM S16LE</div>
            </div>
            <div>
              <div className="text-xs text-[#64748B]">Ring capacity</div>
              <div className="mt-1 font-mono text-xs font-medium text-[#E2E8F0] tabular-nums">
                {overrides.ringFrames} frames
              </div>
            </div>
            <div>
              <div className="text-xs text-[#64748B]">Max buffer delay</div>
              <div className="mt-1 font-mono text-xs font-medium text-[#E2E8F0] tabular-nums">
                {estLatencyMs.toFixed(1)} ms
              </div>
            </div>
            <div>
              <div className="text-xs text-[#64748B]">BT target name</div>
              <div className="mt-1 truncate font-mono text-xs font-medium text-[#E2E8F0]">
                {overrides.btDeviceName || 'PS4-BlueBridge'}
              </div>
            </div>
          </div>
        </section>

        {/* Right column: AVRCP & Host Event Log */}
        <aside className="flex flex-col rounded-lg border border-[#1E2736] bg-[#11161F]">
          <div className="flex items-center justify-between border-b border-[#1E2736] px-4 py-3">
            <h3 className="text-xs font-semibold text-[#E2E8F0]">
              AVRCP &amp; host event log
            </h3>
            <button
              type="button"
              onClick={() => setEvents([])}
              className="text-xs text-[#64748B] hover:text-[#E2E8F0]"
            >
              Clear
            </button>
          </div>
          <div className="max-h-[430px] divide-y divide-[#1E2736] overflow-y-auto">
            {events.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-[#64748B]">
                Operate playback controls to record AVRCP and host events.
              </p>
            ) : (
              events.map((ev) => (
                <div key={ev.id} className="px-4 py-3 text-xs">
                  <div className="flex items-center gap-2 font-mono text-[11px] text-[#64748B] tabular-nums">
                    <span>{ev.time}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#7AB8FF]">{ev.source}</span>
                  </div>
                  <p className="mt-1 font-mono text-[11.5px] leading-relaxed text-[#D6DEEB]">
                    {ev.message}
                  </p>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
