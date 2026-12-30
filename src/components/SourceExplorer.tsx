import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, Search, FileCode2, Folder } from 'lucide-react';
import {
  CATEGORY_LABELS,
  type PluginCategory,
  type PluginFile,
} from '../data/pluginSources';
import {
  applyOverrides,
  downloadSingleFile,
  type BuildOverrides,
} from '../utils/exportBundle';
import { SyntaxHighlighter } from './SyntaxHighlighter';

interface SourceExplorerProps {
  files: PluginFile[];
  overrides: BuildOverrides;
  onChangeOverrides: (next: BuildOverrides) => void;
}

const CATEGORY_ORDER: PluginCategory[] = ['ps4', 'core', 'apple', 'android', 'host'];

export const SourceExplorer: React.FC<SourceExplorerProps> = ({
  files,
  overrides,
  onChangeOverrides,
}) => {
  const [selectedId, setSelectedId] = useState<string>(files[0]?.id ?? 'ps4-host-plugin');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<PluginCategory | 'all'>('all');
  const [copied, setCopied] = useState(false);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return files.filter((file) => {
      if (categoryFilter !== 'all' && file.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      const content = applyOverrides(file, overrides).toLowerCase();
      return (
        file.name.toLowerCase().includes(q) ||
        file.path.toLowerCase().includes(q) ||
        file.summary.toLowerCase().includes(q) ||
        content.includes(q)
      );
    });
  }, [files, categoryFilter, searchQuery, overrides]);

  const activeFile = useMemo(() => {
    return (
      filteredFiles.find((f) => f.id === selectedId) ??
      filteredFiles[0] ??
      files[0]
    );
  }, [filteredFiles, selectedId, files]);

  const activeContent = useMemo(() => {
    return applyOverrides(activeFile, overrides);
  }, [activeFile, overrides]);

  const lineCount = useMemo(() => activeContent.split('\n').length, [activeContent]);

  const grouped = useMemo(() => {
    return CATEGORY_ORDER.map((cat) => ({
      category: cat,
      label: CATEGORY_LABELS[cat],
      items: filteredFiles.filter((f) => f.category === cat),
    })).filter((g) => g.items.length > 0);
  }, [filteredFiles]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Live build parameter bar */}
      <section
        aria-label="Plugin configuration"
        className="flex flex-wrap items-end justify-between gap-4 border-b border-[#1E2736] pb-5"
      >
        <div className="flex flex-wrap items-end gap-5">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="bt-name-input"
              className="text-xs font-medium text-[#94A3B8]"
            >
              Bluetooth name
            </label>
            <input
              id="bt-name-input"
              type="text"
              maxLength={32}
              value={overrides.btDeviceName}
              onChange={(e) =>
                onChangeOverrides({ ...overrides, btDeviceName: e.target.value })
              }
              placeholder="PS4-BlueBridge"
              className="h-9 w-44 rounded-md border border-[#232D3F] bg-[#11161F] px-3 font-mono text-xs text-[#E2E8F0] placeholder:text-[#64748B] focus:border-[#2E8BFF] focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-[#94A3B8]">Sample rate</span>
            <div className="flex items-center gap-1 rounded-md border border-[#232D3F] bg-[#11161F] p-0.5">
              {([48000, 44100] as const).map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => onChangeOverrides({ ...overrides, sampleRate: rate })}
                  className={`h-8 rounded px-3 font-mono text-xs tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                    overrides.sampleRate === rate
                      ? 'bg-[#2E8BFF] text-white font-medium'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {rate === 48000 ? '48 kHz' : '44.1 kHz'}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-[#94A3B8]">Preferred codec</span>
            <div className="flex items-center gap-1 rounded-md border border-[#232D3F] bg-[#11161F] p-0.5">
              {(
                [
                  { id: 'BB_CODEC_AAC', label: 'AAC-LC' },
                  { id: 'BB_CODEC_SBC', label: 'SBC' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    onChangeOverrides({ ...overrides, preferredCodec: opt.id })
                  }
                  className={`h-8 rounded px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    overrides.preferredCodec === opt.id
                      ? 'bg-[#2E8BFF] text-white'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-[#94A3B8]">Ring buffer</span>
            <div className="flex items-center gap-1 rounded-md border border-[#232D3F] bg-[#11161F] p-0.5">
              {([8192, 16384, 32768] as const).map((frames) => (
                <button
                  key={frames}
                  type="button"
                  onClick={() => onChangeOverrides({ ...overrides, ringFrames: frames })}
                  className={`h-8 rounded px-2.5 font-mono text-xs tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                    overrides.ringFrames === frames
                      ? 'bg-[#2E8BFF] text-white font-medium'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {frames}
                </button>
              ))}
            </div>
          </div>
        </div>

        <p className="text-xs text-[#64748B] tabular-nums">
          {files.length} source files · Updates code &amp; ZIP export live
        </p>
      </section>

      {/* Main two-pane workbench */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[290px_minmax(0,1fr)] items-stretch">
        {/* Left sidebar: search, category filter, file tree */}
        <aside className="flex flex-col rounded-lg border border-[#1E2736] bg-[#11161F]">
          <div className="border-b border-[#1E2736] p-3">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search files or symbols..."
                aria-label="Search files or symbols"
                className="h-9 w-full rounded-md border border-[#232D3F] bg-[#0B0F16] pl-8 pr-3 text-xs text-[#E2E8F0] placeholder:text-[#64748B] focus:border-[#2E8BFF] focus:outline-none"
              />
            </div>

            <div className="mt-2.5 flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => setCategoryFilter('all')}
                className={`rounded px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  categoryFilter === 'all'
                    ? 'bg-[#1D2738] text-[#E2E8F0]'
                    : 'text-[#64748B] hover:text-[#94A3B8]'
                }`}
              >
                All
              </button>
              {CATEGORY_ORDER.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`rounded px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    categoryFilter === cat
                      ? 'bg-[#1D2738] text-[#E2E8F0]'
                      : 'text-[#64748B] hover:text-[#94A3B8]'
                  }`}
                >
                  {cat === 'ps4'
                    ? 'PS4'
                    : cat === 'core'
                    ? 'Core'
                    : cat === 'apple'
                    ? 'Apple'
                    : cat === 'android'
                    ? 'Android'
                    : 'Build'}
                </button>
              ))}
            </div>
          </div>

          <nav aria-label="Source files" className="flex-1 overflow-y-auto p-2 max-h-[640px]">
            {grouped.length === 0 ? (
              <div className="px-3 py-8 text-center">
                <p className="text-xs text-[#94A3B8]">No files match "{searchQuery}"</p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setCategoryFilter('all');
                  }}
                  className="mt-3 text-xs font-medium text-[#2E8BFF] hover:underline"
                >
                  Reset filters
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {grouped.map((group) => (
                  <div key={group.category} className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#64748B]">
                      <Folder aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{group.label}</span>
                    </div>
                    {group.items.map((item) => {
                      const isActive = activeFile?.id === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setSelectedId(item.id)}
                          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                            isActive
                              ? 'bg-[#2E8BFF]/15 text-[#FFFFFF] font-medium'
                              : 'text-[#94A3B8] hover:bg-[#161D29] hover:text-[#E2E8F0]'
                          }`}
                        >
                          <FileCode2
                            aria-hidden="true"
                            className={`h-3.5 w-3.5 shrink-0 ${
                              isActive ? 'text-[#2E8BFF]' : 'text-[#475569]'
                            }`}
                          />
                          <span className="truncate font-mono">{item.name}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </nav>
        </aside>

        {/* Right code viewport */}
        <div className="flex min-w-0 flex-col rounded-lg border border-[#1E2736] bg-[#11161F]">
          {/* File header */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E2736] px-5 py-3.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-mono text-sm font-semibold text-[#F1F5F9] truncate">
                  {activeFile.path}
                </h2>
                <span className="text-xs text-[#64748B] tabular-nums">
                  · {lineCount} lines · {CATEGORY_LABELS[activeFile.category]}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[#94A3B8]">
                {activeFile.summary}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopy}
                className="flex h-9 items-center gap-1.5 rounded-md border border-[#2A364B] bg-[#161D29] px-3 text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-[#1E2736] whitespace-nowrap shrink-0"
              >
                {copied ? (
                  <>
                    <Check aria-hidden="true" className="h-3.5 w-3.5 text-[#34D399]" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" className="h-3.5 w-3.5 text-[#94A3B8]" />
                    Copy file
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => downloadSingleFile(activeFile, activeContent)}
                className="flex h-9 items-center gap-1.5 rounded-md border border-[#2A364B] bg-[#161D29] px-3 text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-[#1E2736] whitespace-nowrap shrink-0"
              >
                <Download aria-hidden="true" className="h-3.5 w-3.5 text-[#94A3B8]" />
                Save file
              </button>
            </div>
          </div>

          {activeFile.abiNote && (
            <div className="border-b border-[#1E2736] bg-[#0F141D] px-5 py-2.5 text-xs text-[#94A3B8]">
              <span className="font-semibold text-[#7AB8FF]">ABI note:</span>{' '}
              {activeFile.abiNote}
            </div>
          )}

          {/* Code view */}
          <div className="max-h-[600px] overflow-auto rounded-b-lg">
            <SyntaxHighlighter
              code={activeContent}
              language={activeFile.language}
              searchTerm={searchQuery}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
