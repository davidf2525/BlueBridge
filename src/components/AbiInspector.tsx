import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  ABI_RULES,
  ABI_STRUCTS,
  ABI_TARGETS,
  CODEC_SPECS,
} from '../data/abiSpec';

export const AbiInspector: React.FC = () => {
  const [selectedStructIdx, setSelectedStructIdx] = useState(0);
  const [copiedAssert, setCopiedAssert] = useState(false);

  const activeStruct = ABI_STRUCTS[selectedStructIdx] ?? ABI_STRUCTS[0];

  const assertSnippet = [
    `/* Static ABI layout guards for ${activeStruct.name} */`,
    `static_assert(sizeof(${activeStruct.name}) == ${activeStruct.totalBytes}, "${activeStruct.name} size mismatch");`,
    `static_assert(alignof(${activeStruct.name}) == ${activeStruct.alignment}, "${activeStruct.name} alignment mismatch");`,
    ...activeStruct.fields.map((f) => {
      const cleanName = f.name.replace(/\[\d+\]$/, '');
      return `static_assert(offsetof(${activeStruct.name}, ${cleanName}) == ${f.offset}, "${activeStruct.name}.${cleanName} offset mismatch");`;
    }),
  ].join('\n');

  const handleCopyAssert = async () => {
    try {
      await navigator.clipboard.writeText(assertSnippet);
      setCopiedAssert(true);
      setTimeout(() => setCopiedAssert(false), 1800);
    } catch {
      setCopiedAssert(false);
    }
  };

  return (
    <div className="flex flex-col gap-10">
      {/* Intro & ABI Rules Grid */}
      <section className="flex flex-col gap-5">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[#F1F5F9]">
            C ABI Rules &amp; Binary Compatibility
          </h2>
          <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-[#94A3B8]">
            A single C binary interface guarantees the PS4 Orbis OS host (.prx), Apple iOS/macOS Swift wrappers, and Android NDK Kotlin bridges call the exact same audio core with zero C++ name mangling or memory layout drift.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-[#1E2736] bg-[#1E2736] md:grid-cols-2 lg:grid-cols-3">
          {ABI_RULES.map((rule, i) => (
            <div key={rule.title} className="bg-[#11161F] p-5">
              <div className="font-mono text-xs text-[#64748B] tabular-nums">
                {String(i + 1).padStart(2, '0')}
              </div>
              <h3 className="mt-2 text-sm font-semibold text-[#F1F5F9]">
                {rule.title}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#94A3B8]">
                {rule.detail}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Interactive Struct Memory Layout */}
      <section className="flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-[#F1F5F9]">
              Struct Memory Layout Inspector
            </h2>
            <p className="mt-1 text-sm text-[#94A3B8]">
              Select any public ABI struct to verify exact byte offsets, explicit padding, and static assertions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-md border border-[#232D3F] bg-[#11161F] p-1">
            {ABI_STRUCTS.map((st, idx) => (
              <button
                key={st.name}
                type="button"
                onClick={() => setSelectedStructIdx(idx)}
                className={`rounded px-3 py-1.5 font-mono text-xs transition-colors whitespace-nowrap shrink-0 ${
                  selectedStructIdx === idx
                    ? 'bg-[#2E8BFF] text-white font-medium'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                {st.name}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px] items-start">
          {/* Field Offset Table */}
          <div className="overflow-hidden rounded-lg border border-[#1E2736] bg-[#11161F]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2736] px-5 py-3.5">
              <div>
                <h3 className="font-mono text-sm font-semibold text-[#F1F5F9]">
                  {activeStruct.name}
                </h3>
                <p className="mt-0.5 text-xs text-[#94A3B8]">
                  {activeStruct.description}
                </p>
              </div>
              <div className="font-mono text-xs text-[#94A3B8] tabular-nums whitespace-nowrap shrink-0">
                {activeStruct.totalBytes} bytes · align {activeStruct.alignment}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#1E2736] bg-[#0D1219] text-xs font-medium text-[#64748B]">
                    <th className="py-2.5 pl-5 pr-3">Offset</th>
                    <th className="py-2.5 px-3">Size</th>
                    <th className="py-2.5 px-3">Type</th>
                    <th className="py-2.5 px-3">Field</th>
                    <th className="py-2.5 pl-3 pr-5">Purpose</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2736] text-xs">
                  {activeStruct.fields.map((field) => {
                    const isPadding = field.name.includes('reserved');
                    return (
                      <tr
                        key={field.name}
                        className={isPadding ? 'bg-[#161D29]/50' : 'hover:bg-[#161D29]/40'}
                      >
                        <td className="py-3 pl-5 pr-3 font-mono text-[#7AB8FF] tabular-nums whitespace-nowrap">
                          +{field.offset}
                        </td>
                        <td className="py-3 px-3 font-mono text-[#94A3B8] tabular-nums whitespace-nowrap">
                          {field.size} B
                        </td>
                        <td className="py-3 px-3 font-mono text-[#E5B567] whitespace-nowrap">
                          {field.cType}
                        </td>
                        <td className="py-3 px-3 font-mono font-medium text-[#F1F5F9] whitespace-nowrap">
                          {field.name}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-[#94A3B8]">
                          {field.purpose}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Static Assert Generator */}
          <div className="overflow-hidden rounded-lg border border-[#1E2736] bg-[#11161F]">
            <div className="flex items-center justify-between border-b border-[#1E2736] px-4 py-3">
              <span className="text-xs font-semibold text-[#E2E8F0]">
                Compile-time static checks
              </span>
              <button
                type="button"
                onClick={handleCopyAssert}
                className="flex h-8 items-center gap-1.5 rounded border border-[#2A364B] bg-[#161D29] px-2.5 text-xs font-medium text-[#E2E8F0] hover:bg-[#1E2736] whitespace-nowrap shrink-0"
              >
                {copiedAssert ? (
                  <>
                    <Check aria-hidden="true" className="h-3.5 w-3.5 text-[#34D399]" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" className="h-3.5 w-3.5 text-[#94A3B8]" />
                    Copy
                  </>
                )}
              </button>
            </div>
            <pre className="overflow-x-auto bg-[#0B0F16] p-4 font-mono text-[11.5px] leading-relaxed text-[#D6DEEB]">
              {assertSnippet}
            </pre>
            <div className="border-t border-[#1E2736] px-4 py-3 text-xs text-[#64748B]">
              Compile under Clang (PS4 / Apple) and NDK Clang (Android) to catch any padding divergence before linking.
            </div>
          </div>
        </div>
      </section>

      {/* Platform ABI Matrix */}
      <section className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold tracking-tight text-[#F1F5F9]">
          Target Host ABI Matrix
        </h2>
        <div className="overflow-hidden rounded-lg border border-[#1E2736] bg-[#11161F]">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#1E2736] bg-[#0D1219] text-xs font-medium text-[#64748B]">
                  <th className="py-3 pl-5 pr-3">Platform</th>
                  <th className="py-3 px-3">Target ABI</th>
                  <th className="py-3 px-3">Calling convention</th>
                  <th className="py-3 px-3">Binary</th>
                  <th className="py-3 px-3">Page size</th>
                  <th className="py-3 pl-3 pr-5">Bluetooth role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2736] text-xs">
                {ABI_TARGETS.map((row, idx) => (
                  <tr
                    key={row.platform}
                    className={idx === 0 ? 'bg-[#2E8BFF]/[0.06] hover:bg-[#2E8BFF]/[0.1]' : 'hover:bg-[#161D29]/50'}
                  >
                    <td className="py-3 pl-5 pr-3 font-medium text-[#F1F5F9] whitespace-nowrap">
                      {row.platform}
                    </td>
                    <td className="py-3 px-3 font-mono text-[#7AB8FF] whitespace-nowrap">
                      {row.abi}
                    </td>
                    <td className="py-3 px-3 text-[#94A3B8] whitespace-nowrap">
                      {row.callingConv}
                    </td>
                    <td className="py-3 px-3 font-mono text-[#D6DEEB] whitespace-nowrap">
                      {row.binaryExt}
                    </td>
                    <td className="py-3 px-3 font-mono text-[#94A3B8] tabular-nums whitespace-nowrap">
                      {row.pageSize}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-[#94A3B8] whitespace-nowrap">
                      {row.status} · {row.bluetoothStack}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Codec Matrix */}
      <section className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold tracking-tight text-[#F1F5F9]">
          A2DP Codec Negotiation
        </h2>
        <div className="overflow-hidden rounded-lg border border-[#1E2736] bg-[#11161F]">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#1E2736] bg-[#0D1219] text-xs font-medium text-[#64748B]">
                  <th className="py-3 pl-5 pr-3">Codec</th>
                  <th className="py-3 px-3 text-right">Bitrate</th>
                  <th className="py-3 px-3 text-right">Max rate</th>
                  <th className="py-3 px-3 text-right">Latency floor</th>
                  <th className="py-3 px-3">Apple iOS</th>
                  <th className="py-3 pl-3 pr-5">Android</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2736] text-xs">
                {CODEC_SPECS.map((codec) => (
                  <tr key={codec.id} className="hover:bg-[#161D29]/50">
                    <td className="py-3 pl-5 pr-3 font-semibold text-[#F1F5F9] whitespace-nowrap">
                      {codec.label}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-[#D6DEEB] tabular-nums whitespace-nowrap">
                      {codec.bitrateKbps} kbps
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-[#94A3B8] tabular-nums whitespace-nowrap">
                      {codec.maxSampleRate / 1000} kHz
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-[#94A3B8] tabular-nums whitespace-nowrap">
                      {codec.latencyFloorMs} ms
                    </td>
                    <td className="py-3 px-3 text-[#94A3B8] whitespace-nowrap">
                      {codec.appleSupport}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-[#94A3B8] whitespace-nowrap">
                      {codec.androidSupport}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
};
