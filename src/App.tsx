import React, { useEffect, useState } from 'react';
import { Download, Check } from 'lucide-react';
import { PLUGIN_FILES } from './data/pluginSources';
import {
  DEFAULT_OVERRIDES,
  downloadProjectBundle,
  type BuildOverrides,
} from './utils/exportBundle';
import { SourceExplorer } from './components/SourceExplorer';
import { AbiInspector } from './components/AbiInspector';
import { HostSandbox } from './components/HostSandbox';
import { BuildGuide } from './components/BuildGuide';

type ViewId = 'source' | 'abi' | 'sandbox' | 'build';

const NAV_ITEMS: { id: ViewId; label: string }[] = [
  { id: 'source', label: 'Source Code' },
  { id: 'abi', label: 'ABI Rules' },
  { id: 'sandbox', label: 'Host Sandbox' },
  { id: 'build', label: 'Build Guide' },
];

const STORAGE_KEY = 'bluebridge_ps4_overrides_v1';

function loadInitialOverrides(): BuildOverrides {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_OVERRIDES;
    const parsed = JSON.parse(raw) as Partial<BuildOverrides>;
    return {
      sampleRate: parsed.sampleRate === 44100 ? 44100 : 48000,
      ringFrames:
        parsed.ringFrames === 8192 || parsed.ringFrames === 32768
          ? parsed.ringFrames
          : 16384,
      btDeviceName:
        typeof parsed.btDeviceName === 'string' && parsed.btDeviceName.trim().length > 0
          ? parsed.btDeviceName.slice(0, 32)
          : DEFAULT_OVERRIDES.btDeviceName,
      preferredCodec:
        parsed.preferredCodec === 'BB_CODEC_SBC' ? 'BB_CODEC_SBC' : 'BB_CODEC_AAC',
    };
  } catch {
    return DEFAULT_OVERRIDES;
  }
}

export default function App() {
  const [activeView, setActiveView] = useState<ViewId>('source');
  const [overrides, setOverrides] = useState<BuildOverrides>(loadInitialOverrides);
  const [exportState, setExportState] = useState<'idle' | 'working' | 'done'>('idle');

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
    } catch {
      // Ignore storage quota errors
    }
  }, [overrides]);

  const handleExportBundle = async () => {
    if (exportState === 'working') return;
    setExportState('working');
    try {
      await downloadProjectBundle(PLUGIN_FILES, overrides);
      setExportState('done');
      setTimeout(() => setExportState('idle'), 2000);
    } catch {
      setExportState('idle');
    }
  };

  return (
    <div className="min-h-screen bg-[#0A0E14] text-[#E2E8F0]">
      {/* Strict 3-zone single-row Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#1E2736] bg-[#0A0E14]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-[1400px] items-center justify-between gap-8 px-6">
          {/* Zone 1: Single text wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveView('source');
            }}
            className="text-lg font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap shrink-0"
          >
            BlueBridge
          </a>

          {/* Zone 2: 4 concise single-line nav links */}
          <nav aria-label="Primary" className="hidden md:flex items-center gap-7">
            {NAV_ITEMS.map((item) => {
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveView(item.id)}
                  className={`relative py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'text-[#FFFFFF]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 -bottom-[19px] h-[2px] bg-[#2E8BFF]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary action */}
          <button
            type="button"
            onClick={handleExportBundle}
            disabled={exportState === 'working'}
            className="flex h-9 items-center gap-2 rounded-md bg-[#2E8BFF] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#4A9BFF] disabled:opacity-70 whitespace-nowrap shrink-0"
          >
            {exportState === 'done' ? (
              <>
                <Check aria-hidden="true" className="h-3.5 w-3.5" />
                Saved ZIP
              </>
            ) : (
              <>
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                {exportState === 'working' ? 'Packaging...' : 'Download ZIP'}
              </>
            )}
          </button>
        </div>
      </header>

      {/* Main content container */}
      <main id="top" className="mx-auto max-w-[1400px] px-6 py-8 md:py-10">
        {/* Compact page lead */}
        <section className="mb-8 flex flex-col gap-3">
          <p className="text-xs font-medium text-[#7AB8FF]">
            PlayStation 4 (Orbis OS / GoldHEN) · Apple iOS &amp; macOS · Android NDK · C ABI
          </p>
          <h1
            className="max-w-3xl text-2xl font-bold tracking-tight text-[#F8FAFC] sm:text-3xl text-balance"
          >
            Bluetooth audio receiver plugin for PS4, Apple, and Android
          </h1>
          <p className="max-w-3xl text-sm leading-relaxed text-[#94A3B8]">
            Complete source code to pair an iPhone or Android phone over Bluetooth A2DP and stream music into a real PS4 <span className="font-mono text-[#D6DEEB]">sceAudioOut</span> host using strict System V AMD64 C ABI rules.
          </p>

          {/* Mobile section tabs */}
          <div className="mt-2 flex md:hidden items-center gap-1 overflow-x-auto rounded-md border border-[#1E2736] bg-[#11161F] p-1">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`rounded px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                  activeView === item.id
                    ? 'bg-[#2E8BFF] text-white'
                    : 'text-[#94A3B8]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </section>

        {/* Active view */}
        {activeView === 'source' && (
          <SourceExplorer
            files={PLUGIN_FILES}
            overrides={overrides}
            onChangeOverrides={setOverrides}
          />
        )}
        {activeView === 'abi' && <AbiInspector />}
        {activeView === 'sandbox' && <HostSandbox overrides={overrides} />}
        {activeView === 'build' && <BuildGuide overrides={overrides} />}
      </main>

      {/* Quiet footer */}
      <footer className="mt-14 border-t border-[#1E2736]">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-4 px-6 py-6 text-xs text-[#64748B]">
          <span>BlueBridge Audio Plugin · MIT-friendly C11 / C++17 / Swift / Kotlin source</span>
          <button
            type="button"
            onClick={handleExportBundle}
            className="font-medium text-[#94A3B8] hover:text-[#F1F5F9] whitespace-nowrap shrink-0"
          >
            Download full repository (.zip)
          </button>
        </div>
      </footer>
    </div>
  );
}
