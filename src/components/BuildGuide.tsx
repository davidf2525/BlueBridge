import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { BuildOverrides } from '../utils/exportBundle';

interface BuildGuideProps {
  overrides: BuildOverrides;
}

interface CommandBlockProps {
  label: string;
  command: string;
}

const CommandBlock: React.FC<CommandBlockProps> = ({ label, command }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border border-[#1E2736] bg-[#11161F]">
      <div className="flex items-center justify-between border-b border-[#1E2736] px-4 py-2.5">
        <span className="text-xs font-medium text-[#94A3B8]">{label}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex h-7 items-center gap-1.5 rounded border border-[#2A364B] bg-[#161D29] px-2.5 text-xs font-medium text-[#E2E8F0] hover:bg-[#1E2736] whitespace-nowrap shrink-0"
        >
          {copied ? (
            <>
              <Check aria-hidden="true" className="h-3 w-3 text-[#34D399]" />
              Copied
            </>
          ) : (
            <>
              <Copy aria-hidden="true" className="h-3 w-3 text-[#94A3B8]" />
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto bg-[#0B0F16] px-4 py-3.5 font-mono text-xs leading-relaxed text-[#D6DEEB]">
        {command}
      </pre>
    </div>
  );
};

export const BuildGuide: React.FC<BuildGuideProps> = ({ overrides }) => {
  const btName = overrides.btDeviceName || 'PS4-BlueBridge';

  return (
    <div className="flex flex-col gap-10 max-w-4xl">
      {/* Real-world PS4 Bluetooth Hardware Note */}
      <section className="rounded-lg border border-[#2A364B] bg-[#11161F] p-6">
        <h2 className="text-lg font-semibold text-[#F1F5F9]">
          Real PS4 Hardware Reality
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[#94A3B8]">
          On a stock retail PS4, Sony restricts the built-in Marvell Bluetooth chip so arbitrary phones cannot pair as an A2DP music source. To run this plugin as a real host on PS4, use a jailbroken console with <strong className="text-[#E2E8F0]">GoldHEN</strong> and plug in a standard USB Bluetooth 4.0/5.0 HCI dongle (such as a CSR8510 A10 or RTL8761B). The dongle advertises <span className="font-mono text-[#7AB8FF]">{btName}</span> cleanly to both iPhone and Android while <span className="font-mono text-[#D6DEEB]">ps4_host_plugin.c</span> mixes the audio directly into <span className="font-mono text-[#D6DEEB]">sceAudioOut</span>.
        </p>
      </section>

      {/* Step 1: PS4 Build */}
      <section className="flex flex-col gap-4">
        <div>
          <h3 className="text-base font-semibold text-[#F1F5F9]">
            01. Build the PS4 GoldHEN PRX Host Plugin
          </h3>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Extract the downloaded ZIP, install the OpenOrbis PS4 Toolchain and GoldHEN Plugins SDK, and compile with strict System V AMD64 flags (<span className="font-mono text-[#D6DEEB]">-mstackrealign -fPIC -fvisibility=hidden</span>).
          </p>
        </div>

        <CommandBlock
          label="Linux / WSL / macOS shell"
          command={`export OO_PS4_TOOLCHAIN=/opt/OpenOrbis/PS4Toolchain
export GOLDHEN_SDK=/opt/GoldHEN_Plugins_SDK

cd bluebridge-ps4-plugin/ps4
make -f Makefile.ps4 clean all
# Output: build_ps4/bluebridge_ps4.prx`}
        />
      </section>

      {/* Step 2: Deploy to PS4 */}
      <section className="flex flex-col gap-4">
        <div>
          <h3 className="text-base font-semibold text-[#F1F5F9]">
            02. Deploy to PS4 via GoldHEN FTP
          </h3>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Copy the compiled <span className="font-mono text-[#D6DEEB]">.prx</span> module and register it in <span className="font-mono text-[#D6DEEB]">plugins.ini</span> so it launches automatically with your PS4 session.
          </p>
        </div>

        <CommandBlock
          label="FTP upload & /data/GoldHEN/plugins.ini"
          command={`# Upload bluebridge_ps4.prx to:
/data/GoldHEN/plugins/bluebridge_ps4.prx

# Append to /data/GoldHEN/plugins.ini:
[default]
/data/GoldHEN/plugins/bluebridge_ps4.prx`}
        />
      </section>

      {/* Step 3: Android & Apple Companion Builds */}
      <section className="flex flex-col gap-4">
        <div>
          <h3 className="text-base font-semibold text-[#F1F5F9]">
            03. Build Android NDK &amp; Apple Targets (Same C ABI)
          </h3>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Both mobile platforms link directly against <span className="font-mono text-[#D6DEEB]">include/bluebridge_abi.h</span> and <span className="font-mono text-[#D6DEEB]">src/core/plugin_core.cpp</span> without changing a single line of audio core code.
          </p>
        </div>

        <CommandBlock
          label="Android NDK (arm64-v8a with 16 KB page alignment)"
          command={`cmake -B build-android \\
  -DCMAKE_TOOLCHAIN_FILE=$ANDROID_NDK/build/cmake/android.toolchain.cmake \\
  -DANDROID_ABI=arm64-v8a \\
  -DANDROID_PLATFORM=android-24 \\
  -DBB_BUILD_ANDROID_JNI=ON
cmake --build build-android -j`}
        />

        <CommandBlock
          label="macOS / Linux Real Host Verification"
          command={`cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
./build/bluebridge_host ./build/libbluebridge.dylib`}
        />
      </section>

      {/* Step 4: Pairing */}
      <section className="flex flex-col gap-4 border-t border-[#1E2736] pt-8">
        <h3 className="text-base font-semibold text-[#F1F5F9]">
          04. Pair Your iPhone or Android Phone
        </h3>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-lg border border-[#1E2736] bg-[#11161F] p-5">
            <h4 className="text-sm font-semibold text-[#F1F5F9]">Apple iPhone / iPad (iOS)</h4>
            <p className="mt-2 text-xs leading-relaxed text-[#94A3B8]">
              Open <strong className="text-[#E2E8F0]">Settings → Bluetooth</strong> and select <span className="font-mono text-[#7AB8FF]">{btName}</span>. iOS automatically negotiates {overrides.preferredCodec === 'BB_CODEC_AAC' ? 'AAC-LC (256 kbps)' : 'SBC (328 kbps)'} at {overrides.sampleRate / 1000} kHz. Play any music app and Control Center routes audio to the PS4 BGM output.
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2736] bg-[#11161F] p-5">
            <h4 className="text-sm font-semibold text-[#F1F5F9]">Android Phones &amp; Tablets</h4>
            <p className="mt-2 text-xs leading-relaxed text-[#94A3B8]">
              Open <strong className="text-[#E2E8F0]">Settings → Connected devices → Pair new device</strong> and tap <span className="font-mono text-[#7AB8FF]">{btName}</span>. Confirm Media Audio is toggled on. AVRCP play/pause/skip events sync seamlessly via L2CAP control channel <span className="font-mono text-[#D6DEEB]">0x0017</span>.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
