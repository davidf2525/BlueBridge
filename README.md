## Architecture & Workbench
The web workbench is built with TypeScript and React (bundled with Vite) so contributors can inspect and configure receiver parameters without modifying native code for every tweak.

- **Parameter tuning**: Adjust Bluetooth device names, sample rates, codecs, and ring buffer sizes.
- **ABI guardrails**: Keep exported symbols and structs aligned with strict C ABI boundaries so mobile and console targets stay compatible.
- **Rapid prototyping**: Started from a Google AI Studio rapid prototyping template; replace or expand sections as the native layers stabilize.

## Platform Notes
- **PS4 (Orbis OS / GoldHEN)**: Intended for `.prx` plugin workflows using `sceAudioOut` and USB Bluetooth HCI dongle assumptions.
- **iOS & macOS**: CoreAudio / Bluetooth routing integration (document entitlements and background audio modes as implemented).
- **Android**: NDK/Kotlin bridge targeting the shared C ABI surface.

## Roadmap & Contributing
- Document build toolchains and exact prerequisites per target OS.
- Add sample payloads, latency benchmarks, and troubleshooting steps for pairing/buffer underruns.
- Open issues or PRs with hardware revisions, firmware versions, and reproducible logs.

## License
Add your preferred license (for example, MIT or Apache-2.0) before accepting external contributions.
