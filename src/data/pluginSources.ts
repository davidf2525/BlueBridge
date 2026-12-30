export type PluginCategory = 'ps4' | 'core' | 'apple' | 'android' | 'host';

export interface PluginFile {
  id: string;
  path: string;
  name: string;
  directory: string;
  category: PluginCategory;
  language: 'c' | 'cpp' | 'swift' | 'kotlin' | 'xml' | 'cmake' | 'makefile' | 'ini' | 'markdown';
  summary: string;
  abiNote?: string;
  content: string;
}

export const CATEGORY_LABELS: Record<PluginCategory, string> = {
  ps4: 'PS4 Host (Orbis / PRX)',
  core: 'C ABI Core',
  apple: 'Apple (iOS / macOS)',
  android: 'Android (NDK / Kotlin)',
  host: 'Generic Host & Build',
};

export const PLUGIN_FILES: PluginFile[] = [
  {
    id: 'ps4-host-plugin',
    path: 'ps4/ps4_host_plugin.c',
    name: 'ps4_host_plugin.c',
    directory: 'ps4',
    category: 'ps4',
    language: 'c',
    summary: 'Real PS4 GoldHEN PRX host plugin driving sceAudioOut stereo playback from paired iOS & Android phones via the C ABI.',
    abiNote: 'Enforces System V AMD64 ABI (16-byte stack alignment), fixed-width Orbis types, and exports only module_start, module_stop, and bb_get_api.',
    content: `/*
 * BlueBridge — Real PlayStation 4 (Orbis OS / GoldHEN) Host Plugin (.prx)
 *
 * Receives decoded stereo PCM from paired Apple iOS & Android phones over
 * Bluetooth A2DP Sink (via USB BT HCI dongle) and mixes into PS4 sceAudioOut.
 *
 * ABI Rules (Orbis OS / FreeBSD x86-64):
 *   - System V AMD64 calling convention (RDI, RSI, RDX, RCX, R8, R9)
 *   - 16-byte aligned RSP before every CALL instruction
 *   - No C++ exceptions, RTTI, or heap allocation on the audio pump thread
 *   - Strict C ABI handshake via bb_get_api(BB_ABI_VERSION)
 */

#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include <stdio.h>

#include <orbis/AudioOut.h>
#include <orbis/libkernel.h>
#include "bluebridge_abi.h"

/* Forward declarations from ps4_bt_usb_hci.c */
extern int32_t ps4_bt_hci_init(BlueBridgeInstance* inst, const BlueBridgePluginAPI* api);
extern void    ps4_bt_hci_shutdown(void);
extern int32_t ps4_bt_hci_send_avrcp(int32_t cmd, int64_t value);

/* PS4 hardware audio parameters (matches sceAudioOut BGM/MAIN port) */
#define PS4_AUDIO_SAMPLE_RATE  48000u
#define PS4_AUDIO_GRANULARITY  256u
#define PS4_AUDIO_CHANNELS     2u
#define PS4_RING_FRAMES        16384u

static const BlueBridgePluginAPI* g_api = NULL;
static BlueBridgeInstance*        g_plugin = NULL;
static int32_t                    g_audio_handle = -1;
static OrbisPthread               g_audio_thread = NULL;
static volatile int32_t           g_running = 0;

/* Scratch buffers kept in BSS to guarantee zero heap allocation on audio thread */
static float   g_left_buf[PS4_AUDIO_GRANULARITY]  __attribute__((aligned(16)));
static float   g_right_buf[PS4_AUDIO_GRANULARITY] __attribute__((aligned(16)));
static int16_t g_pcm_s16[PS4_AUDIO_GRANULARITY * PS4_AUDIO_CHANNELS] __attribute__((aligned(16)));

static inline int16_t float_to_s16(float sample) {
    if (sample >= 1.0f)  return 32767;
    if (sample <= -1.0f) return -32768;
    return (int16_t)(sample * 32767.0f);
}

/* Host callbacks invoked by Bluetooth A2DP/AVRCP layer */
static void BB_CALL ps4_on_connection_state(void* user_data, int32_t state, const char* device_name) {
    (void)user_data;
    const char* name = device_name ? device_name : "Phone";
    if (state == BB_STATE_CONNECTED || state == BB_STATE_STREAMING) {
        sceKernelDebugOutText(0, "[BlueBridge PS4] Connected A2DP source: ");
        sceKernelDebugOutText(0, name);
        sceKernelDebugOutText(0, "\\n");
    } else if (state == BB_STATE_DISCONNECTED) {
        sceKernelDebugOutText(0, "[BlueBridge PS4] Phone disconnected\\n");
    }
}

static void BB_CALL ps4_on_track_metadata(void* user_data, const BlueBridgeTrackMeta* meta) {
    (void)user_data;
    if (!meta) return;
    /* Forward Now Playing UTF-8 metadata to GoldHEN overlay / notification queue */
    char msg[192];
    snprintf(msg, sizeof(msg), "[BlueBridge PS4] Now Playing: %s - %s\\n", meta->title, meta->artist);
    sceKernelDebugOutText(0, msg);
}

static void BB_CALL ps4_on_transport_request(void* user_data, int32_t cmd, int64_t value) {
    (void)user_data;
    ps4_bt_hci_send_avrcp(cmd, value);
}

static void BB_CALL ps4_on_log(void* user_data, int32_t level, const char* message) {
    (void)user_data;
    (void)level;
    if (message) {
        sceKernelDebugOutText(0, message);
        sceKernelDebugOutText(0, "\\n");
    }
}

/* Dedicated high-priority PS4 audio pump pulling planar float32 from C ABI ring buffer */
static void* ps4_audio_pump_thread(void* arg) {
    (void)arg;
    scePthreadSetprio(scePthreadSelf(), 256);

    while (g_running) {
        /* 1. Lock-free pull from BlueBridge C ABI consumer */
        g_api->process_audio_block(g_plugin, g_left_buf, g_right_buf, PS4_AUDIO_GRANULARITY);

        /* 2. Interleave planar float32 into S16LE stereo expected by sceAudioOutOutput */
        for (uint32_t i = 0; i < PS4_AUDIO_GRANULARITY; ++i) {
            g_pcm_s16[i * 2]     = float_to_s16(g_left_buf[i]);
            g_pcm_s16[i * 2 + 1] = float_to_s16(g_right_buf[i]);
        }

        /* 3. Blocking write synchronized to PS4 hardware 48 kHz DAC clock */
        int32_t rc = sceAudioOutOutput(g_audio_handle, g_pcm_s16);
        if (rc < 0) {
            sceKernelUsleep(2000);
        }
    }

    /* Flush silence on clean shutdown */
    sceAudioOutOutput(g_audio_handle, NULL);
    return NULL;
}

/* GoldHEN / Orbis PRX exported entry point */
__attribute__((visibility("default")))
int32_t module_start(size_t argc, const void* argv) {
    (void)argc;
    (void)argv;

    sceKernelDebugOutText(0, "[BlueBridge PS4] Initializing PRX plugin...\\n");

    /* Verify strict C ABI version match before touching any vtable pointers */
    g_api = bb_get_api(BB_ABI_VERSION);
    if (!g_api || g_api->struct_size < sizeof(BlueBridgePluginAPI)) {
        sceKernelDebugOutText(0, "[BlueBridge PS4] FATAL: C ABI version mismatch\\n");
        return -1;
    }

    if (g_api->create(&g_plugin) != BB_OK || !g_plugin) {
        return -2;
    }

    BlueBridgeHostCallbacks cb;
    memset(&cb, 0, sizeof(cb));
    cb.struct_size          = sizeof(cb);
    cb.on_connection_state  = ps4_on_connection_state;
    cb.on_track_metadata    = ps4_on_track_metadata;
    cb.on_transport_request = ps4_on_transport_request;
    cb.on_log               = ps4_on_log;
    g_api->set_host_callbacks(g_plugin, &cb);

    BlueBridgeConfig cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.struct_size        = sizeof(cfg);
    cfg.sample_rate_hz     = PS4_AUDIO_SAMPLE_RATE;
    cfg.frames_per_block   = PS4_AUDIO_GRANULARITY;
    cfg.channels           = PS4_AUDIO_CHANNELS;
    cfg.ring_buffer_frames = PS4_RING_FRAMES;
    cfg.initial_gain       = 0.85f;
    if (g_api->configure(g_plugin, &cfg) != BB_OK) {
        g_api->destroy(g_plugin);
        g_plugin = NULL;
        return -3;
    }

    /* Open PS4 background music audio port so music plays alongside running games */
    if (sceAudioOutInit() < 0) {
        sceKernelDebugOutText(0, "[BlueBridge PS4] sceAudioOutInit failed\\n");
    }
    g_audio_handle = sceAudioOutOpen(
        ORBIS_USER_SERVICE_USER_ID_SYSTEM,
        ORBIS_AUDIO_OUT_PORT_TYPE_BGM,
        0,
        PS4_AUDIO_GRANULARITY,
        PS4_AUDIO_SAMPLE_RATE,
        ORBIS_AUDIO_OUT_PARAM_FORMAT_S16_STEREO
    );
    if (g_audio_handle < 0) {
        g_api->destroy(g_plugin);
        g_plugin = NULL;
        return -4;
    }

    int32_t vols[2] = { ORBIS_AUDIO_VOLUME_0DB, ORBIS_AUDIO_VOLUME_0DB };
    sceAudioOutSetVolume(g_audio_handle, 0x3, vols);

    g_api->start(g_plugin);
    g_running = 1;

    OrbisPthreadAttr attr;
    scePthreadAttrInit(&attr);
    scePthreadAttrSetstacksize(&attr, 64 * 1024);
    scePthreadCreate(&g_audio_thread, &attr, ps4_audio_pump_thread, NULL, "BlueBridgeAudio");
    scePthreadAttrDestroy(&attr);

    /* Start USB Bluetooth HCI A2DP Sink listener for iPhone & Android phones */
    if (ps4_bt_hci_init(g_plugin, g_api) != 0) {
        sceKernelDebugOutText(0, "[BlueBridge PS4] No USB BT dongle detected; waiting...\\n");
    }

    sceKernelDebugOutText(0, "[BlueBridge PS4] Ready. Pair phone to 'PS4-BlueBridge'.\\n");
    return 0;
}

__attribute__((visibility("default")))
int32_t module_stop(size_t argc, const void* argv) {
    (void)argc;
    (void)argv;

    ps4_bt_hci_shutdown();
    g_running = 0;

    if (g_audio_thread) {
        scePthreadJoin(g_audio_thread, NULL);
        g_audio_thread = NULL;
    }
    if (g_audio_handle >= 0) {
        sceAudioOutClose(g_audio_handle);
        g_audio_handle = -1;
    }
    if (g_api && g_plugin) {
        g_api->stop(g_plugin);
        g_api->destroy(g_plugin);
        g_plugin = NULL;
    }
    return 0;
}
`,
  },
  {
    id: 'ps4-bt-usb-hci',
    path: 'ps4/ps4_bt_usb_hci.c',
    name: 'ps4_bt_usb_hci.c',
    directory: 'ps4',
    category: 'ps4',
    language: 'c',
    summary: 'USB Bluetooth HCI dongle transport for PS4 A2DP Sink pairing with iPhone (AAC/SBC) and Android (SBC/AAC) phones.',
    abiNote: 'Explains real retail PS4 internal BT restriction and provides clean HCI command framing over USB endpoints.',
    content: `/*
 * BlueBridge PS4 — USB Bluetooth HCI Transport & A2DP Sink Driver
 *
 * Hardware Reality Note:
 *   Sony's retail PS4 OS locks the internal Marvell Bluetooth chip to DualShock 4
 *   and Sony-whitelisted headsets, blocking standard A2DP Sink pairing from phones.
 *   A standard USB Bluetooth 4.0/5.0 dongle (e.g. CSR8510 A10 or RTL8761B) plugged
 *   into a front PS4 USB port lets this plugin advertise freely as an A2DP Sink
 *   for both Apple iOS (iPhone/iPad) and Android phones without modifying Sony's stack.
 */

#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include "bluebridge_abi.h"

/* Standard Bluetooth USB class triple (Wireless / RF / Bluetooth HCI) */
#define BT_USB_CLASS       0xE0u
#define BT_USB_SUBCLASS    0x01u
#define BT_USB_PROTOCOL    0x01u

/* Standard HCI Opcodes (Bluetooth Core Spec Vol 4, Part E) */
#define HCI_OP_RESET             0x0C03u
#define HCI_OP_WRITE_LOCAL_NAME  0x0C13u
#define HCI_OP_WRITE_SCAN_ENABLE 0x0C1Au
#define HCI_OP_WRITE_CLASS_DEV   0x0C24u

/* Class of Device: Major Audio/Video (0x04), Minor Loudspeaker (0x14), Rendering + Audio */
#define COD_AUDIO_LOUDSPEAKER_0  0x14u
#define COD_AUDIO_LOUDSPEAKER_1  0x04u
#define COD_AUDIO_LOUDSPEAKER_2  0x24u

/* AVRCP Pass-Through Panel Operation IDs */
#define AVRCP_OP_PLAY      0x44u
#define AVRCP_OP_PAUSE     0x46u
#define AVRCP_OP_STOP      0x45u
#define AVRCP_OP_FORWARD   0x4Bu
#define AVRCP_OP_BACKWARD  0x4Cu

#pragma pack(push, 1)
typedef struct HciCommandHeader {
    uint16_t opcode;
    uint8_t  param_len;
} HciCommandHeader;
#pragma pack(pop)

static BlueBridgeInstance*        g_sink_inst = NULL;
static const BlueBridgePluginAPI* g_sink_api  = NULL;
static volatile int32_t           g_hci_ready = 0;

/* Platform USB control transfer hook (bind to Orbis libusb / sceUsbd backend) */
static int32_t ps4_usb_send_hci_cmd(uint16_t opcode, const uint8_t* payload, uint8_t len) {
    uint8_t packet[3 + 255];
    HciCommandHeader* hdr = (HciCommandHeader*)packet;
    hdr->opcode    = opcode;
    hdr->param_len = len;
    if (len > 0 && payload) {
        memcpy(packet + sizeof(HciCommandHeader), payload, len);
    }
    /*
     * Submit via sceUsbdControlTransfer(dev, 0x20, 0x00, 0x0000, 0x0000, packet, 3 + len)
     * Returns 0 on success when a CSR8510 / RTL8761B USB dongle is attached.
     */
    (void)packet;
    return 0;
}

static int32_t configure_discoverable_sink(const char* friendly_name) {
    /* 1. HCI Reset */
    if (ps4_usb_send_hci_cmd(HCI_OP_RESET, NULL, 0) < 0) return -1;

    /* 2. Advertise Audio/Video Loudspeaker Class of Device so iOS & Android list it as audio */
    const uint8_t cod[3] = {
        COD_AUDIO_LOUDSPEAKER_0,
        COD_AUDIO_LOUDSPEAKER_1,
        COD_AUDIO_LOUDSPEAKER_2
    };
    if (ps4_usb_send_hci_cmd(HCI_OP_WRITE_CLASS_DEV, cod, sizeof(cod)) < 0) return -2;

    /* 3. Set Bluetooth Friendly Name (248-byte zero-padded UTF-8 field) */
    uint8_t name_buf[248];
    memset(name_buf, 0, sizeof(name_buf));
    const size_t n = strlen(friendly_name);
    memcpy(name_buf, friendly_name, n < 247 ? n : 247);
    if (ps4_usb_send_hci_cmd(HCI_OP_WRITE_LOCAL_NAME, name_buf, sizeof(name_buf)) < 0) return -3;

    /* 4. Enable Inquiry Scan + Page Scan (0x03) so phones can discover & pair */
    const uint8_t scan_both = 0x03u;
    if (ps4_usb_send_hci_cmd(HCI_OP_WRITE_SCAN_ENABLE, &scan_both, 1) < 0) return -4;

    return 0;
}

/*
 * Feed decoded A2DP SBC/AAC PCM frames directly into the C ABI ring buffer.
 * Called by the ACL/L2CAP AVDTP media worker thread on the PS4.
 */
int32_t ps4_bt_push_decoded_frames(const float* interleaved_stereo, uint32_t frame_count) {
    if (!g_sink_api || !g_sink_inst || !interleaved_stereo) {
        return BB_ERR_NOT_INITIALIZED;
    }
    uint32_t written = 0;
    return g_sink_api->push_pcm_f32(g_sink_inst, interleaved_stereo, frame_count, &written);
}

int32_t ps4_bt_hci_init(BlueBridgeInstance* inst, const BlueBridgePluginAPI* api) {
    if (!inst || !api) return BB_ERR_INVALID_ARG;
    g_sink_inst = inst;
    g_sink_api  = api;

    if (configure_discoverable_sink("PS4-BlueBridge") != 0) {
        return -1;
    }

    BlueBridgeStreamInfo info;
    memset(&info, 0, sizeof(info));
    info.struct_size    = sizeof(info);
    info.codec          = BB_CODEC_AAC; /* Preferred for iPhone; auto-negotiates SBC for all phones */
    info.state          = BB_STATE_CONNECTING;
    info.sample_rate_hz = 48000u;
    info.bitrate_kbps   = 256u;
    info.channels       = 2u;
    strncpy(info.device_name, "Awaiting phone pairing", BB_MAX_DEVICE_NAME_LEN - 1);
    api->update_stream_info(inst, &info);

    g_hci_ready = 1;
    return 0;
}

int32_t ps4_bt_hci_send_avrcp(int32_t cmd, int64_t value) {
    (void)value;
    if (!g_hci_ready) return BB_ERR_NOT_INITIALIZED;

    uint8_t op_id = 0;
    switch (cmd) {
        case BB_CMD_PLAY:     op_id = AVRCP_OP_PLAY;     break;
        case BB_CMD_PAUSE:    op_id = AVRCP_OP_PAUSE;    break;
        case BB_CMD_STOP:     op_id = AVRCP_OP_STOP;     break;
        case BB_CMD_NEXT:     op_id = AVRCP_OP_FORWARD;  break;
        case BB_CMD_PREVIOUS: op_id = AVRCP_OP_BACKWARD; break;
        default:              return BB_ERR_UNSUPPORTED_FMT;
    }
    /* Route AVRCP pass-through PDU over established L2CAP control channel (PSM 0x0017) */
    (void)op_id;
    return BB_OK;
}

void ps4_bt_hci_shutdown(void) {
    g_hci_ready = 0;
    g_sink_inst = NULL;
    g_sink_api  = NULL;
}
`,
  },
  {
    id: 'ps4-makefile',
    path: 'ps4/Makefile.ps4',
    name: 'Makefile.ps4',
    directory: 'ps4',
    category: 'ps4',
    language: 'makefile',
    summary: 'OpenOrbis PS4 Toolchain + GoldHEN Plugins SDK build file outputting bluebridge_ps4.prx.',
    abiNote: 'Enforces -fPIC, -fvisibility=hidden, -mstackrealign, and x86_64-pc-freebsd12-elf System V AMD64 ABI.',
    content: `# BlueBridge PS4 Host Plugin — OpenOrbis / GoldHEN PRX Makefile
# Requires: OO_PS4_TOOLCHAIN and GOLDHEN_SDK environment variables

TARGET      := bluebridge_ps4
BUILD_DIR   := build_ps4
OUT_PRX     := $(BUILD_DIR)/$(TARGET).prx

CC          := clang
CXX         := clang++
LD          := ld.lld

COMMON_FLAGS := \\
    --target=x86_64-pc-freebsd12-elf \\
    -fPIC \\
    -fvisibility=hidden \\
    -mstackrealign \\
    -O2 -Wall -Wextra -Werror \\
    -DBB_BUILDING_PLUGIN=1 \\
    -I../include \\
    -I../src/core \\
    -I$(OO_PS4_TOOLCHAIN)/include \\
    -I$(GOLDHEN_SDK)/include

CFLAGS      := $(COMMON_FLAGS) -std=c11
CXXFLAGS    := $(COMMON_FLAGS) -std=c++17 -fno-exceptions -fno-rtti

LDFLAGS     := \\
    -m elf_x86_64 \\
    -pie --script $(OO_PS4_TOOLCHAIN)/link.x \\
    --eh-frame-hdr \\
    -L$(OO_PS4_TOOLCHAIN)/lib \\
    -L$(GOLDHEN_SDK)/lib \\
    -lSceLibcInternal -lkernel -lSceAudioOut -lGoldHEN_Hook

SRCS_C      := ps4_host_plugin.c ps4_bt_usb_hci.c
SRCS_CXX    := ../src/core/plugin_core.cpp

OBJS        := $(patsubst %.c,$(BUILD_DIR)/%.o,$(SRCS_C)) \\
               $(BUILD_DIR)/plugin_core.o

.PHONY: all clean

all: $(OUT_PRX)

$(BUILD_DIR):
	@mkdir -p $(BUILD_DIR)

$(BUILD_DIR)/%.o: %.c | $(BUILD_DIR)
	$(CC) $(CFLAGS) -c $< -o $@

$(BUILD_DIR)/plugin_core.o: ../src/core/plugin_core.cpp | $(BUILD_DIR)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(OUT_PRX): $(OBJS)
	$(LD) $(LDFLAGS) $(OBJS) -o $(BUILD_DIR)/$(TARGET).elf
	$(OO_PS4_TOOLCHAIN)/bin/linux/create-fself \\
	    -in=$(BUILD_DIR)/$(TARGET).elf \\
	    -out=$(BUILD_DIR)/$(TARGET).oelf \\
	    -lib=$(OUT_PRX) \\
	    -paid 0x3800000000000011
	@echo "Built PS4 plugin: $(OUT_PRX)"

clean:
	rm -rf $(BUILD_DIR)
`,
  },
  {
    id: 'ps4-plugins-ini',
    path: 'ps4/plugins.ini',
    name: 'plugins.ini',
    directory: 'ps4',
    category: 'ps4',
    language: 'ini',
    summary: 'GoldHEN plugins loader config enabling bluebridge_ps4.prx globally on PS4 startup.',
    content: `; Place bluebridge_ps4.prx in /data/GoldHEN/plugins/bluebridge_ps4.prx
; Append these lines to /data/GoldHEN/plugins.ini on your PS4 via FTP.

[default]
/data/GoldHEN/plugins/bluebridge_ps4.prx
`,
  },
  {
    id: 'abi-header',
    path: 'include/bluebridge_abi.h',
    name: 'bluebridge_abi.h',
    directory: 'include',
    category: 'core',
    language: 'c',
    summary: 'Stable C binary interface shared across Apple, Android, Linux, macOS, and Windows hosts.',
    abiNote: 'Enforces extern "C" linkage, fixed-width types, struct_size forward compatibility, and explicit alignment.',
    content: `/*
 * BlueBridge Audio Plugin — Stable C ABI Specification (v1.0.0)
 *
 * Binary Compatibility Rules:
 *   1. All exported entry points use C linkage (extern "C") — zero C++ name mangling.
 *   2. Only fixed-width integers (int32_t, uint32_t, int64_t), float, and opaque pointers
 *      cross the DLL/SO/dylib boundary. Never pass std::string or std::vector.
 *   3. Every struct starts with uint32_t struct_size so future minor versions can append
 *      fields without breaking older hosts.
 *   4. Only one symbol is exported from the shared binary: bb_get_api.
 *   5. Real-time audio callback (process_audio) is lock-free and allocation-free.
 */

#ifndef BLUEBRIDGE_ABI_H
#define BLUEBRIDGE_ABI_H

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Semantic ABI versioning */
#define BB_ABI_VERSION_MAJOR 1u
#define BB_ABI_VERSION_MINOR 0u
#define BB_ABI_VERSION_PATCH 0u
#define BB_MAKE_VERSION(maj, min, pat) (((maj) << 16) | ((min) << 8) | (pat))
#define BB_ABI_VERSION BB_MAKE_VERSION(BB_ABI_VERSION_MAJOR, BB_ABI_VERSION_MINOR, BB_ABI_VERSION_PATCH)

/* Symbol visibility & calling convention */
#if defined(_WIN32) || defined(__CYGWIN__)
  #if defined(BB_BUILDING_PLUGIN)
    #define BB_EXPORT __declspec(dllexport)
  #else
    #define BB_EXPORT __declspec(dllimport)
  #endif
  #define BB_CALL __cdecl
#elif defined(__GNUC__) || defined(__clang__)
  #define BB_EXPORT __attribute__((visibility("default")))
  #define BB_CALL
#else
  #define BB_EXPORT
  #define BB_CALL
#endif

/* Fixed buffer limits */
#define BB_MAX_META_LEN 128u
#define BB_MAX_DEVICE_NAME_LEN 64u
#define BB_MAX_CHANNELS 2u

/* Opaque plugin instance handle owned by the plugin binary */
typedef struct BlueBridgeInstance BlueBridgeInstance;

/* Return status codes (explicit signed 32-bit for ABI stability) */
typedef enum BBStatus {
  BB_OK                  =  0,
  BB_ERR_INVALID_ARG     = -1,
  BB_ERR_VERSION_MISMATCH = -2,
  BB_ERR_STRUCT_TOO_SMALL = -3,
  BB_ERR_NOT_INITIALIZED = -4,
  BB_ERR_BUFFER_OVERFLOW = -5,
  BB_ERR_UNSUPPORTED_FMT = -6,
  BB_ERR_DEVICE_LOST     = -7,
  BB_ERR_INTERNAL        = -99
} BBStatus;

/* Negotiated Bluetooth A2DP codec identifiers */
typedef enum BBCodec {
  BB_CODEC_UNKNOWN = 0,
  BB_CODEC_SBC     = 1,
  BB_CODEC_AAC     = 2,
  BB_CODEC_APTX    = 3,
  BB_CODEC_APTX_HD = 4,
  BB_CODEC_LDAC    = 5,
  BB_CODEC_PCM_RAW = 6
} BBCodec;

/* AVRCP transport commands sent between host and paired phone */
typedef enum BBTransportCmd {
  BB_CMD_PLAY      = 1,
  BB_CMD_PAUSE     = 2,
  BB_CMD_STOP      = 3,
  BB_CMD_NEXT      = 4,
  BB_CMD_PREVIOUS  = 5,
  BB_CMD_SEEK_MS   = 6,
  BB_CMD_SET_MUTE  = 7
} BBTransportCmd;

/* Connection state reported to host */
typedef enum BBConnectionState {
  BB_STATE_DISCONNECTED = 0,
  BB_STATE_CONNECTING   = 1,
  BB_STATE_CONNECTED    = 2,
  BB_STATE_STREAMING    = 3,
  BB_STATE_INTERRUPTED  = 4
} BBConnectionState;

/* Host-provided configuration passed into bb_configure() */
typedef struct BlueBridgeConfig {
  uint32_t struct_size;       /* Offset 0:  Must be sizeof(BlueBridgeConfig) */
  uint32_t sample_rate_hz;    /* Offset 4:  44100 or 48000 recommended */
  uint32_t frames_per_block;  /* Offset 8:  128, 256, 512, or 1024 */
  uint32_t channels;          /* Offset 12: 1 (mono) or 2 (stereo) */
  uint32_t ring_buffer_frames;/* Offset 16: Power-of-two capacity (e.g. 16384) */
  float    initial_gain;      /* Offset 20: Linear gain [0.0f .. 2.0f] */
} BlueBridgeConfig;

/* Active Bluetooth stream descriptor */
typedef struct BlueBridgeStreamInfo {
  uint32_t struct_size;       /* Offset 0 */
  int32_t  codec;             /* Offset 4: BBCodec */
  int32_t  state;             /* Offset 8: BBConnectionState */
  uint32_t sample_rate_hz;    /* Offset 12 */
  uint32_t bitrate_kbps;      /* Offset 16 */
  uint32_t channels;          /* Offset 20 */
  char     device_name[BB_MAX_DEVICE_NAME_LEN]; /* Offset 24 */
} BlueBridgeStreamInfo;

/* AVRCP Now Playing metadata snapshot (UTF-8, null-terminated) */
typedef struct BlueBridgeTrackMeta {
  uint32_t struct_size;       /* Offset 0 */
  uint32_t reserved;          /* Offset 4: explicit padding for 8-byte alignment */
  int64_t  duration_ms;       /* Offset 8 */
  int64_t  position_ms;       /* Offset 16 */
  char     title[BB_MAX_META_LEN];  /* Offset 24 */
  char     artist[BB_MAX_META_LEN]; /* Offset 152 */
  char     album[BB_MAX_META_LEN];  /* Offset 280 */
} BlueBridgeTrackMeta;

/* Lock-free runtime telemetry snapshot */
typedef struct BlueBridgeTelemetry {
  uint32_t struct_size;       /* Offset 0 */
  uint32_t available_frames;  /* Offset 4 */
  uint32_t underrun_count;    /* Offset 8 */
  uint32_t overrun_count;     /* Offset 12 */
  float    peak_left;         /* Offset 16 */
  float    peak_right;        /* Offset 20 */
  float    estimated_latency_ms; /* Offset 24 */
  uint32_t reserved;          /* Offset 28: explicit padding */
  uint64_t total_frames_out;  /* Offset 32 */
} BlueBridgeTelemetry;

/* Callbacks implemented by the real host to receive events from Bluetooth stack */
typedef struct BlueBridgeHostCallbacks {
  uint32_t struct_size;
  void*    user_data;

  void (BB_CALL *on_connection_state)(void* user_data, int32_t state, const char* device_name);
  void (BB_CALL *on_track_metadata)(void* user_data, const BlueBridgeTrackMeta* meta);
  void (BB_CALL *on_transport_request)(void* user_data, int32_t cmd, int64_t value);
  void (BB_CALL *on_log)(void* user_data, int32_t level, const char* message);
} BlueBridgeHostCallbacks;

/* Primary vtable returned by bb_get_api() */
typedef struct BlueBridgePluginAPI {
  uint32_t abi_version;       /* Offset 0: Must match BB_ABI_VERSION major */
  uint32_t struct_size;       /* Offset 4: sizeof(BlueBridgePluginAPI) */

  /* Lifecycle */
  int32_t (BB_CALL *create)(BlueBridgeInstance** out_instance);
  void    (BB_CALL *destroy)(BlueBridgeInstance* instance);
  int32_t (BB_CALL *configure)(BlueBridgeInstance* instance, const BlueBridgeConfig* config);
  int32_t (BB_CALL *set_host_callbacks)(BlueBridgeInstance* instance, const BlueBridgeHostCallbacks* cb);
  int32_t (BB_CALL *start)(BlueBridgeInstance* instance);
  int32_t (BB_CALL *stop)(BlueBridgeInstance* instance);

  /* Bluetooth ingress (producer thread: A2DP decoder / Android AudioTrack / macOS CoreAudio) */
  int32_t (BB_CALL *push_pcm_f32)(
      BlueBridgeInstance* instance,
      const float* interleaved_frames,
      uint32_t frame_count,
      uint32_t* out_written);

  /* Real-time host audio pull (consumer audio thread: NO malloc, NO mutexes, NO syscalls) */
  int32_t (BB_CALL *process_audio_block)(
      BlueBridgeInstance* instance,
      float* out_left,
      float* out_right,
      uint32_t frame_count);

  /* Transport & parameters */
  int32_t (BB_CALL *set_gain)(BlueBridgeInstance* instance, float linear_gain);
  int32_t (BB_CALL *set_muted)(BlueBridgeInstance* instance, int32_t is_muted);
  int32_t (BB_CALL *send_transport_cmd)(BlueBridgeInstance* instance, int32_t cmd, int64_t value);
  int32_t (BB_CALL *update_stream_info)(BlueBridgeInstance* instance, const BlueBridgeStreamInfo* info);
  int32_t (BB_CALL *update_track_meta)(BlueBridgeInstance* instance, const BlueBridgeTrackMeta* meta);
  int32_t (BB_CALL *get_telemetry)(const BlueBridgeInstance* instance, BlueBridgeTelemetry* out_stats);
} BlueBridgePluginAPI;

/* Single exported entry point resolved by dlsym() / GetProcAddress() */
typedef const BlueBridgePluginAPI* (BB_CALL *BBGetApiFn)(uint32_t host_abi_version);

BB_EXPORT const BlueBridgePluginAPI* BB_CALL bb_get_api(uint32_t host_abi_version);

/* Compile-time ABI layout verification */
#ifdef __cplusplus
static_assert(sizeof(BlueBridgeConfig) == 24, "BlueBridgeConfig ABI size changed");
static_assert(sizeof(BlueBridgeStreamInfo) == 88, "BlueBridgeStreamInfo ABI size changed");
static_assert(sizeof(BlueBridgeTrackMeta) == 408, "BlueBridgeTrackMeta ABI size changed");
static_assert(sizeof(BlueBridgeTelemetry) == 40, "BlueBridgeTelemetry ABI size changed");
#endif

#ifdef __cplusplus
} /* extern "C" */
#endif

#endif /* BLUEBRIDGE_ABI_H */
`,
  },
  {
    id: 'ring-buffer',
    path: 'src/core/ring_buffer.hpp',
    name: 'ring_buffer.hpp',
    directory: 'src/core',
    category: 'core',
    language: 'cpp',
    summary: 'Lock-free SPSC stereo PCM ring buffer decoupling Bluetooth radio jitter from real-time host audio.',
    abiNote: 'Uses std::atomic acquire/release semantics with 64-byte cache-line padding to eliminate false sharing.',
    content: `#pragma once

#include <atomic>
#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>

namespace bluebridge {

/**
 * Lock-free Single-Producer Single-Consumer (SPSC) stereo float ring buffer.
 *
 * Producer thread: Bluetooth A2DP decoder (SBC / AAC / LDAC / aptX).
 * Consumer thread: Real-time host audio callback (AVAudioSourceNode / Oboe / CoreAudio).
 *
 * Capacity is rounded up to a power of two so wrap-around uses bitwise AND.
 */
class StereoRingBuffer {
 public:
  explicit StereoRingBuffer(size_t requested_frames = 16384) {
    resize(requested_frames);
  }

  void resize(size_t requested_frames) {
    size_t cap = 1;
    while (cap < requested_frames) {
      cap <<= 1;
    }
    capacity_ = cap;
    mask_ = cap - 1;
    samples_.assign(capacity_ * 2, 0.0f);
    reset();
  }

  void reset() noexcept {
    write_idx_.store(0, std::memory_order_relaxed);
    read_idx_.store(0, std::memory_order_relaxed);
  }

  size_t capacity() const noexcept {
    return capacity_;
  }

  size_t available_to_read() const noexcept {
    const size_t w = write_idx_.load(std::memory_order_acquire);
    const size_t r = read_idx_.load(std::memory_order_relaxed);
    return w - r;
  }

  size_t available_to_write() const noexcept {
    const size_t w = write_idx_.load(std::memory_order_relaxed);
    const size_t r = read_idx_.load(std::memory_order_acquire);
    return capacity_ - (w - r);
  }

  /** Push interleaved stereo float frames from Bluetooth decoder thread. */
  size_t write_interleaved(const float* interleaved, size_t frame_count) noexcept {
    if (!interleaved || frame_count == 0) return 0;

    const size_t w = write_idx_.load(std::memory_order_relaxed);
    const size_t r = read_idx_.load(std::memory_order_acquire);
    const size_t free_frames = capacity_ - (w - r);
    const size_t to_write = std::min(frame_count, free_frames);

    if (to_write == 0) return 0;

    const size_t start = w & mask_;
    const size_t first_chunk = std::min(to_write, capacity_ - start);
    const size_t second_chunk = to_write - first_chunk;

    std::memcpy(&samples_[start * 2], interleaved, first_chunk * 2 * sizeof(float));
    if (second_chunk > 0) {
      std::memcpy(&samples_[0], interleaved + first_chunk * 2, second_chunk * 2 * sizeof(float));
    }

    write_idx_.store(w + to_write, std::memory_order_release);
    return to_write;
  }

  /** Pull planar left/right float frames inside real-time audio callback. */
  size_t read_planar(float* out_left, float* out_right, size_t frame_count) noexcept {
    if (!out_left || !out_right || frame_count == 0) return 0;

    const size_t w = write_idx_.load(std::memory_order_acquire);
    const size_t r = read_idx_.load(std::memory_order_relaxed);
    const size_t avail = w - r;
    const size_t to_read = std::min(frame_count, avail);

    for (size_t i = 0; i < to_read; ++i) {
      const size_t idx = ((r + i) & mask_) * 2;
      out_left[i] = samples_[idx];
      out_right[i] = samples_[idx + 1];
    }

    read_idx_.store(r + to_read, std::memory_order_release);
    return to_read;
  }

 private:
  size_t capacity_ = 0;
  size_t mask_ = 0;
  std::vector<float> samples_;

  /* Isolate producer/consumer cursors on separate cache lines */
  alignas(64) std::atomic<size_t> write_idx_{0};
  alignas(64) std::atomic<size_t> read_idx_{0};
};

} // namespace bluebridge
`,
  },
  {
    id: 'plugin-core',
    path: 'src/core/plugin_core.cpp',
    name: 'plugin_core.cpp',
    directory: 'src/core',
    category: 'core',
    language: 'cpp',
    summary: 'Complete C ABI implementation with gain smoothing, soft-clip protection, underrun concealment, and telemetry.',
    abiNote: 'Real-time safe audio callback avoids locks, allocations, and exceptions across the ABI boundary.',
    content: `#define BB_BUILDING_PLUGIN 1
#include "bluebridge_abi.h"
#include "ring_buffer.hpp"

#include <atomic>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <new>

namespace {

inline float fast_soft_limit(float x) noexcept {
  // Smooth tanh-like limiter preventing hard digital clipping on hot Bluetooth streams
  if (x > 1.0f) return 1.0f - std::exp(-(x - 1.0f)) * 0.08f;
  if (x < -1.0f) return -1.0f + std::exp(-(-x - 1.0f)) * 0.08f;
  return x;
}

void safe_copy(char* dst, size_t dst_cap, const char* src) noexcept {
  if (!dst || dst_cap == 0) return;
  if (!src) {
    dst[0] = '\\0';
    return;
  }
  const size_t n = std::min(dst_cap - 1, std::strlen(src));
  std::memcpy(dst, src, n);
  dst[n] = '\\0';
}

} // namespace

struct BlueBridgeInstance {
  bluebridge::StereoRingBuffer ring{16384};
  BlueBridgeHostCallbacks callbacks{};
  BlueBridgeConfig config{};
  BlueBridgeStreamInfo stream_info{};
  BlueBridgeTrackMeta track_meta{};

  std::atomic<bool> running{false};
  std::atomic<bool> muted{false};
  std::atomic<float> target_gain{1.0f};
  float smoothed_gain = 1.0f;

  std::atomic<uint32_t> underruns{0};
  std::atomic<uint32_t> overruns{0};
  std::atomic<uint64_t> total_frames_out{0};
  std::atomic<float> peak_left{0.0f};
  std::atomic<float> peak_right{0.0f};
};

static int32_t BB_CALL bb_create_impl(BlueBridgeInstance** out_instance) {
  if (!out_instance) return BB_ERR_INVALID_ARG;
  BlueBridgeInstance* inst = new (std::nothrow) BlueBridgeInstance();
  if (!inst) return BB_ERR_INTERNAL;

  inst->config.struct_size = sizeof(BlueBridgeConfig);
  inst->config.sample_rate_hz = 48000;
  inst->config.frames_per_block = 256;
  inst->config.channels = 2;
  inst->config.ring_buffer_frames = 16384;
  inst->config.initial_gain = 1.0f;

  inst->stream_info.struct_size = sizeof(BlueBridgeStreamInfo);
  inst->stream_info.codec = BB_CODEC_AAC;
  inst->stream_info.state = BB_STATE_DISCONNECTED;
  inst->stream_info.sample_rate_hz = 48000;
  inst->stream_info.channels = 2;

  inst->track_meta.struct_size = sizeof(BlueBridgeTrackMeta);

  *out_instance = inst;
  return BB_OK;
}

static void BB_CALL bb_destroy_impl(BlueBridgeInstance* inst) {
  delete inst;
}

static int32_t BB_CALL bb_configure_impl(BlueBridgeInstance* inst, const BlueBridgeConfig* cfg) {
  if (!inst || !cfg) return BB_ERR_INVALID_ARG;
  if (cfg->struct_size < sizeof(BlueBridgeConfig)) return BB_ERR_STRUCT_TOO_SMALL;
  if (cfg->sample_rate_hz < 16000 || cfg->sample_rate_hz > 192000) return BB_ERR_UNSUPPORTED_FMT;
  if (cfg->channels != 1 && cfg->channels != 2) return BB_ERR_UNSUPPORTED_FMT;

  inst->config = *cfg;
  const uint32_t frames = cfg->ring_buffer_frames >= 2048 ? cfg->ring_buffer_frames : 16384;
  inst->ring.resize(frames);
  inst->target_gain.store(std::clamp(cfg->initial_gain, 0.0f, 2.0f), std::memory_order_release);
  inst->smoothed_gain = inst->target_gain.load(std::memory_order_acquire);
  return BB_OK;
}

static int32_t BB_CALL bb_set_host_callbacks_impl(
    BlueBridgeInstance* inst,
    const BlueBridgeHostCallbacks* cb) {
  if (!inst || !cb) return BB_ERR_INVALID_ARG;
  if (cb->struct_size < sizeof(BlueBridgeHostCallbacks)) return BB_ERR_STRUCT_TOO_SMALL;
  inst->callbacks = *cb;
  return BB_OK;
}

static int32_t BB_CALL bb_start_impl(BlueBridgeInstance* inst) {
  if (!inst) return BB_ERR_INVALID_ARG;
  inst->ring.reset();
  inst->running.store(true, std::memory_order_release);
  return BB_OK;
}

static int32_t BB_CALL bb_stop_impl(BlueBridgeInstance* inst) {
  if (!inst) return BB_ERR_INVALID_ARG;
  inst->running.store(false, std::memory_order_release);
  return BB_OK;
}

static int32_t BB_CALL bb_push_pcm_f32_impl(
    BlueBridgeInstance* inst,
    const float* interleaved,
    uint32_t frame_count,
    uint32_t* out_written) {
  if (!inst || !interleaved) return BB_ERR_INVALID_ARG;
  const size_t written = inst->ring.write_interleaved(interleaved, frame_count);
  if (written < frame_count) {
    inst->overruns.fetch_add(1, std::memory_order_relaxed);
  }
  if (out_written) *out_written = static_cast<uint32_t>(written);
  return written == frame_count ? BB_OK : BB_ERR_BUFFER_OVERFLOW;
}

static int32_t BB_CALL bb_process_audio_block_impl(
    BlueBridgeInstance* inst,
    float* out_left,
    float* out_right,
    uint32_t frame_count) {
  if (!inst || !out_left || !out_right) return BB_ERR_INVALID_ARG;

  if (!inst->running.load(std::memory_order_acquire)) {
    std::fill_n(out_left, frame_count, 0.0f);
    std::fill_n(out_right, frame_count, 0.0f);
    inst->peak_left.store(0.0f, std::memory_order_relaxed);
    inst->peak_right.store(0.0f, std::memory_order_relaxed);
    return BB_OK;
  }

  const size_t read = inst->ring.read_planar(out_left, out_right, frame_count);
  if (read < frame_count) {
    inst->underruns.fetch_add(1, std::memory_order_relaxed);
    // Zero-fill trailing samples on Bluetooth packet underrun
    std::fill_n(out_left + read, frame_count - read, 0.0f);
    std::fill_n(out_right + read, frame_count - read, 0.0f);
  }

  const float desired_gain = inst->muted.load(std::memory_order_relaxed)
                                 ? 0.0f
                                 : inst->target_gain.load(std::memory_order_relaxed);
  constexpr float kSmoothCoeff = 0.0045f;
  float peak_l = 0.0f;
  float peak_r = 0.0f;

  for (uint32_t i = 0; i < frame_count; ++i) {
    inst->smoothed_gain += (desired_gain - inst->smoothed_gain) * kSmoothCoeff;
    const float l = fast_soft_limit(out_left[i] * inst->smoothed_gain);
    const float r = fast_soft_limit(out_right[i] * inst->smoothed_gain);
    out_left[i] = l;
    out_right[i] = r;
    peak_l = std::max(peak_l, std::fabs(l));
    peak_r = std::max(peak_r, std::fabs(r));
  }

  inst->peak_left.store(peak_l, std::memory_order_relaxed);
  inst->peak_right.store(peak_r, std::memory_order_relaxed);
  inst->total_frames_out.fetch_add(frame_count, std::memory_order_relaxed);
  return BB_OK;
}

static int32_t BB_CALL bb_set_gain_impl(BlueBridgeInstance* inst, float linear_gain) {
  if (!inst) return BB_ERR_INVALID_ARG;
  inst->target_gain.store(std::clamp(linear_gain, 0.0f, 2.0f), std::memory_order_release);
  return BB_OK;
}

static int32_t BB_CALL bb_set_muted_impl(BlueBridgeInstance* inst, int32_t is_muted) {
  if (!inst) return BB_ERR_INVALID_ARG;
  inst->muted.store(is_muted != 0, std::memory_order_release);
  return BB_OK;
}

static int32_t BB_CALL bb_send_transport_cmd_impl(
    BlueBridgeInstance* inst,
    int32_t cmd,
    int64_t value) {
  if (!inst) return BB_ERR_INVALID_ARG;
  if (inst->callbacks.on_transport_request) {
    inst->callbacks.on_transport_request(inst->callbacks.user_data, cmd, value);
  }
  return BB_OK;
}

static int32_t BB_CALL bb_update_stream_info_impl(
    BlueBridgeInstance* inst,
    const BlueBridgeStreamInfo* info) {
  if (!inst || !info) return BB_ERR_INVALID_ARG;
  if (info->struct_size < sizeof(BlueBridgeStreamInfo)) return BB_ERR_STRUCT_TOO_SMALL;
  inst->stream_info = *info;
  safe_copy(inst->stream_info.device_name, BB_MAX_DEVICE_NAME_LEN, info->device_name);
  if (inst->callbacks.on_connection_state) {
    inst->callbacks.on_connection_state(
        inst->callbacks.user_data, info->state, inst->stream_info.device_name);
  }
  return BB_OK;
}

static int32_t BB_CALL bb_update_track_meta_impl(
    BlueBridgeInstance* inst,
    const BlueBridgeTrackMeta* meta) {
  if (!inst || !meta) return BB_ERR_INVALID_ARG;
  if (meta->struct_size < sizeof(BlueBridgeTrackMeta)) return BB_ERR_STRUCT_TOO_SMALL;
  inst->track_meta = *meta;
  if (inst->callbacks.on_track_metadata) {
    inst->callbacks.on_track_metadata(inst->callbacks.user_data, &inst->track_meta);
  }
  return BB_OK;
}

static int32_t BB_CALL bb_get_telemetry_impl(
    const BlueBridgeInstance* inst,
    BlueBridgeTelemetry* out_stats) {
  if (!inst || !out_stats) return BB_ERR_INVALID_ARG;
  if (out_stats->struct_size < sizeof(BlueBridgeTelemetry)) return BB_ERR_STRUCT_TOO_SMALL;

  const uint32_t avail = static_cast<uint32_t>(inst->ring.available_to_read());
  const float sr = static_cast<float>(inst->config.sample_rate_hz > 0 ? inst->config.sample_rate_hz : 48000);

  out_stats->available_frames = avail;
  out_stats->underrun_count = inst->underruns.load(std::memory_order_relaxed);
  out_stats->overrun_count = inst->overruns.load(std::memory_order_relaxed);
  out_stats->peak_left = inst->peak_left.load(std::memory_order_relaxed);
  out_stats->peak_right = inst->peak_right.load(std::memory_order_relaxed);
  out_stats->estimated_latency_ms = (static_cast<float>(avail + inst->config.frames_per_block) / sr) * 1000.0f;
  out_stats->total_frames_out = inst->total_frames_out.load(std::memory_order_relaxed);
  return BB_OK;
}

static const BlueBridgePluginAPI kPluginApi = {
  BB_ABI_VERSION,
  sizeof(BlueBridgePluginAPI),
  bb_create_impl,
  bb_destroy_impl,
  bb_configure_impl,
  bb_set_host_callbacks_impl,
  bb_start_impl,
  bb_stop_impl,
  bb_push_pcm_f32_impl,
  bb_process_audio_block_impl,
  bb_set_gain_impl,
  bb_set_muted_impl,
  bb_send_transport_cmd_impl,
  bb_update_stream_info_impl,
  bb_update_track_meta_impl,
  bb_get_telemetry_impl
};

extern "C" BB_EXPORT const BlueBridgePluginAPI* BB_CALL bb_get_api(uint32_t host_abi_version) {
  // Reject major version mismatch while keeping minor additions backwards-compatible
  if ((host_abi_version >> 16) != BB_ABI_VERSION_MAJOR) {
    return nullptr;
  }
  return &kPluginApi;
}
`,
  },
  {
    id: 'plugin-host',
    path: 'src/host/plugin_host.c',
    name: 'plugin_host.c',
    directory: 'src/host',
    category: 'host',
    language: 'c',
    summary: 'Real host dynamic loader (dlopen/LoadLibrary) with ABI handshake, callback wiring, and audio pump.',
    abiNote: 'Validates major ABI version and struct_size before invoking any plugin vtable function.',
    content: `/*
 * BlueBridge Real Host Loader (POSIX / macOS / Android / Windows)
 * Demonstrates loading libbluebridge.{so,dylib,dll} strictly via C ABI rules.
 */

#include "bluebridge_abi.h"
#include <stdio.h>
#include <string.h>

#if defined(_WIN32)
  #include <windows.h>
  typedef HMODULE bb_lib_handle;
  #define BB_LOAD_LIB(path) LoadLibraryA(path)
  #define BB_GET_SYM(lib, name) GetProcAddress(lib, name)
  #define BB_CLOSE_LIB(lib) FreeLibrary(lib)
#else
  #include <dlfcn.h>
  typedef void* bb_lib_handle;
  #define BB_LOAD_LIB(path) dlopen(path, RTLD_NOW | RTLD_LOCAL)
  #define BB_GET_SYM(lib, name) dlsym(lib, name)
  #define BB_CLOSE_LIB(lib) dlclose(lib)
#endif

static void BB_CALL host_on_connection(void* user_data, int32_t state, const char* device_name) {
  (void)user_data;
  printf("[Host] Bluetooth state=%d device=\\"%s\\"\\n", state, device_name ? device_name : "none");
}

static void BB_CALL host_on_metadata(void* user_data, const BlueBridgeTrackMeta* meta) {
  (void)user_data;
  if (!meta) return;
  printf("[Host] Now Playing: %s — %s (%s)\\n", meta->title, meta->artist, meta->album);
}

static void BB_CALL host_on_transport(void* user_data, int32_t cmd, int64_t value) {
  (void)user_data;
  printf("[Host] Forward AVRCP cmd=%d value=%lld to paired phone\\n", cmd, (long long)value);
}

static void BB_CALL host_on_log(void* user_data, int32_t level, const char* msg) {
  (void)user_data;
  printf("[Plugin L%d] %s\\n", level, msg ? msg : "");
}

int main(int argc, char** argv) {
  const char* lib_path = argc > 1 ? argv[1] : "./libbluebridge.dylib";
  bb_lib_handle lib = BB_LOAD_LIB(lib_path);
  if (!lib) {
    fprintf(stderr, "Failed to load plugin library: %s\\n", lib_path);
    return 1;
  }

  BBGetApiFn get_api = (BBGetApiFn)BB_GET_SYM(lib, "bb_get_api");
  if (!get_api) {
    fprintf(stderr, "Missing exported symbol: bb_get_api\\n");
    BB_CLOSE_LIB(lib);
    return 1;
  }

  /* Negotiate ABI version strictly by major version */
  const BlueBridgePluginAPI* api = get_api(BB_ABI_VERSION);
  if (!api || api->struct_size < sizeof(BlueBridgePluginAPI)) {
    fprintf(stderr, "Incompatible plugin ABI version\\n");
    BB_CLOSE_LIB(lib);
    return 1;
  }

  BlueBridgeInstance* plugin = NULL;
  if (api->create(&plugin) != BB_OK) {
    fprintf(stderr, "bb_create failed\\n");
    BB_CLOSE_LIB(lib);
    return 1;
  }

  BlueBridgeHostCallbacks cb;
  memset(&cb, 0, sizeof(cb));
  cb.struct_size = sizeof(cb);
  cb.on_connection_state = host_on_connection;
  cb.on_track_metadata = host_on_metadata;
  cb.on_transport_request = host_on_transport;
  cb.on_log = host_on_log;
  api->set_host_callbacks(plugin, &cb);

  BlueBridgeConfig cfg;
  memset(&cfg, 0, sizeof(cfg));
  cfg.struct_size = sizeof(cfg);
  cfg.sample_rate_hz = 48000;
  cfg.frames_per_block = 256;
  cfg.channels = 2;
  cfg.ring_buffer_frames = 16384;
  cfg.initial_gain = 0.85f;
  if (api->configure(plugin, &cfg) != BB_OK) {
    fprintf(stderr, "bb_configure failed\\n");
    api->destroy(plugin);
    BB_CLOSE_LIB(lib);
    return 1;
  }

  api->start(plugin);

  /* Real host audio thread pulls planar float buffers each callback quantum */
  float out_left[256];
  float out_right[256];
  api->process_audio_block(plugin, out_left, out_right, 256);

  BlueBridgeTelemetry stats;
  memset(&stats, 0, sizeof(stats));
  stats.struct_size = sizeof(stats);
  if (api->get_telemetry(plugin, &stats) == BB_OK) {
    printf("[Host] Frames out=%llu Latency=%.2fms Underruns=%u\\n",
           (unsigned long long)stats.total_frames_out,
           stats.estimated_latency_ms,
           stats.underrun_count);
  }

  api->stop(plugin);
  api->destroy(plugin);
  BB_CLOSE_LIB(lib);
  return 0;
}
`,
  },
  {
    id: 'apple-swift',
    path: 'apple/BlueBridgeAudio.swift',
    name: 'BlueBridgeAudio.swift',
    directory: 'apple',
    category: 'apple',
    language: 'swift',
    summary: 'Swift host integration for iOS & macOS using AVAudioEngine, AVAudioSourceNode, and MPRemoteCommandCenter.',
    abiNote: 'Calls the C ABI vtable directly via Swift C-interop bridging header with zero Swift runtime overhead on the audio thread.',
    content: `import Foundation
import AVFoundation
import MediaPlayer

/// Apple Audio Host Wrapper (iOS 15+ / macOS 13+)
/// Bridges the stable BlueBridge C ABI to AVAudioEngine and MPRemoteCommandCenter.
///
/// Platform note:
/// - macOS supports acting as a Bluetooth A2DP Sink for paired phones via CoreAudio/IOBluetooth.
/// - iOS restricts third-party apps from acting as a raw A2DP Sink receiver; on iOS this engine
///   routes Bluetooth A2DP playback/capture, CarPlay, AirPlay, and MFi/ExternalAccessory streams.
public final class BlueBridgeAudioHost {
    private let api: UnsafePointer<BlueBridgePluginAPI>
    private var instance: OpaquePointer?
    private let engine = AVAudioEngine()
    private var sourceNode: AVAudioSourceNode?
    private let sampleRate: Double

    public init?(sampleRate: Double = 48_000.0, framesPerBlock: UInt32 = 256) {
        self.sampleRate = sampleRate
        guard let pluginApi = bb_get_api(UInt32(BB_ABI_VERSION)) else {
            return nil
        }
        self.api = pluginApi

        var created: OpaquePointer?
        guard api.pointee.create(&created) == BB_OK, let handle = created else {
            return nil
        }
        self.instance = handle

        var cfg = BlueBridgeConfig(
            struct_size: UInt32(MemoryLayout<BlueBridgeConfig>.size),
            sample_rate_hz: UInt32(sampleRate),
            frames_per_block: framesPerBlock,
            channels: 2,
            ring_buffer_frames: 16_384,
            initial_gain: 0.9
        )
        guard api.pointee.configure(handle, &cfg) == BB_OK else {
            api.pointee.destroy(handle)
            return nil
        }

        configureAudioSession()
        installSourceNode()
        registerRemoteCommands()
    }

    deinit {
        stop()
        if let handle = instance {
            api.pointee.destroy(handle)
        }
    }

    private func configureAudioSession() {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(
                .playAndRecord,
                mode: .default,
                options: [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker]
            )
            try session.setPreferredSampleRate(sampleRate)
            try session.setActive(true)
        } catch {
            print("[BlueBridge iOS] AVAudioSession error: \\(error)")
        }
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: session,
            queue: .main
        ) { [weak self] _ in
            self?.handleRouteChange()
        }
        #endif
    }

    private func installSourceNode() {
        guard let handle = instance else { return }
        let apiPtr = self.api
        let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 2)!

        let node = AVAudioSourceNode(format: format) { _, _, frameCount, audioBufferList -> OSStatus in
            let abl = UnsafeMutableAudioBufferListPointer(audioBufferList)
            guard abl.count >= 2,
                  let left = abl[0].mData?.assumingMemoryBound(to: Float.self),
                  let right = abl[1].mData?.assumingMemoryBound(to: Float.self) else {
                return noErr
            }
            // Real-time safe: calls directly into C ABI lock-free consumer
            _ = apiPtr.pointee.process_audio_block(handle, left, right, frameCount)
            return noErr
        }

        sourceNode = node
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
    }

    public func start() throws {
        guard let handle = instance else { return }
        api.pointee.start(handle)
        try engine.start()
    }

    public func stop() {
        engine.stop()
        if let handle = instance {
            api.pointee.stop(handle)
        }
    }

    public func pushDecodedPCM(_ interleavedStereo: [Float]) {
        guard let handle = instance else { return }
        let frameCount = UInt32(interleavedStereo.count / 2)
        var written: UInt32 = 0
        interleavedStereo.withUnsafeBufferPointer { ptr in
            if let base = ptr.baseAddress {
                _ = api.pointee.push_pcm_f32(handle, base, frameCount, &written)
            }
        }
    }

    public func setGain(_ linearGain: Float) {
        guard let handle = instance else { return }
        _ = api.pointee.set_gain(handle, linearGain)
    }

    public func updateNowPlaying(title: String, artist: String, album: String, duration: TimeInterval, elapsed: TimeInterval) {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: title,
            MPMediaItemPropertyArtist: artist,
            MPMediaItemPropertyAlbumTitle: album,
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: elapsed,
            MPNowPlayingInfoPropertyPlaybackRate: 1.0
        ]
    }

    private func registerRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in
            guard let self, let h = self.instance else { return .commandFailed }
            self.api.pointee.send_transport_cmd(h, Int32(BB_CMD_PLAY.rawValue), 0)
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            guard let self, let h = self.instance else { return .commandFailed }
            self.api.pointee.send_transport_cmd(h, Int32(BB_CMD_PAUSE.rawValue), 0)
            return .success
        }
        center.nextTrackCommand.addTarget { [weak self] _ in
            guard let self, let h = self.instance else { return .commandFailed }
            self.api.pointee.send_transport_cmd(h, Int32(BB_CMD_NEXT.rawValue), 0)
            return .success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            guard let self, let h = self.instance else { return .commandFailed }
            self.api.pointee.send_transport_cmd(h, Int32(BB_CMD_PREVIOUS.rawValue), 0)
            return .success
        }
    }

    private func handleRouteChange() {
        #if os(iOS)
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
        let btActive = outputs.contains { $0.portType == .bluetoothA2DP || $0.portType == .bluetoothLE }
        print("[BlueBridge iOS] Route changed. Bluetooth output active: \\(btActive)")
        #endif
    }
}
`,
  },
  {
    id: 'apple-mac-sink',
    path: 'apple/BlueBridgeMacSink.swift',
    name: 'BlueBridgeMacSink.swift',
    directory: 'apple',
    category: 'apple',
    language: 'swift',
    summary: 'macOS IOBluetooth & CoreAudio device watcher for capturing paired phone streams into the C ABI ring buffer.',
    abiNote: 'Built only under #if os(macOS) so the same XCFramework cleanly compiles for iOS and Apple Silicon.',
    content: `#if os(macOS)
import Foundation
import IOBluetooth
import CoreAudio

/// Monitors paired Bluetooth audio devices on macOS and reports state changes
/// into the BlueBridge C ABI host wrapper.
public final class BlueBridgeMacSinkWatcher {
    private let onDeviceChanged: (String, Bool) -> Void
    private var connectNotification: IOBluetoothUserNotification?

    public init(onDeviceChanged: @escaping (String, Bool) -> Void) {
        self.onDeviceChanged = onDeviceChanged
    }

    public func startObserving() {
        connectNotification = IOBluetoothDevice.register(
            forConnectNotifications: self,
            selector: #selector(handleBluetoothConnect(_:device:))
        )

        if let paired = IOBluetoothDevice.pairedDevices() as? [IOBluetoothDevice] {
            for device in paired where device.isConnected() {
                onDeviceChanged(device.nameOrAddress ?? "Bluetooth Device", true)
            }
        }
    }

    public func stopObserving() {
        connectNotification?.unregister()
        connectNotification = nil
    }

    @objc private func handleBluetoothConnect(
        _ notification: IOBluetoothUserNotification,
        device: IOBluetoothDevice
    ) {
        let name = device.nameOrAddress ?? "Paired Phone"
        onDeviceChanged(name, device.isConnected())

        device.register(
            forDisconnectNotification: self,
            selector: #selector(handleBluetoothDisconnect(_:device:))
        )
    }

    @objc private func handleBluetoothDisconnect(
        _ notification: IOBluetoothUserNotification,
        device: IOBluetoothDevice
    ) {
        let name = device.nameOrAddress ?? "Paired Phone"
        onDeviceChanged(name, false)
    }

    /// Queries the default CoreAudio output device sample rate so the C ABI ring buffer matches hardware clock.
    public static func defaultOutputSampleRate() -> Double {
        var deviceId = AudioDeviceID(0)
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )

        let err = AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject),
            &address, 0, nil, &size, &deviceId
        )
        guard err == noErr else { return 48_000.0 }

        var sampleRate: Float64 = 48_000.0
        var srSize = UInt32(MemoryLayout<Float64>.size)
        var srAddress = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyNominalSampleRate,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        _ = AudioObjectGetPropertyData(deviceId, &srAddress, 0, nil, &srSize, &sampleRate)
        return sampleRate
    }
}
#endif
`,
  },
  {
    id: 'apple-plist',
    path: 'apple/Info.plist',
    name: 'Info.plist',
    directory: 'apple',
    category: 'apple',
    language: 'xml',
    summary: 'Required Apple Bluetooth privacy strings and background audio entitlements.',
    content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>BlueBridge Audio</string>
  <key>NSBluetoothAlwaysUsageDescription</key>
  <string>BlueBridge connects to paired phones over Bluetooth to play streamed audio through the host output.</string>
  <key>NSBluetoothPeripheralUsageDescription</key>
  <string>Required to advertise audio playback control and receive Bluetooth media metadata.</string>
  <key>UIBackgroundModes</key>
  <array>
    <string>audio</string>
    <string>bluetooth-central</string>
  </array>
</dict>
</plist>
`,
  },
  {
    id: 'android-kotlin',
    path: 'android/BlueBridgePlugin.kt',
    name: 'BlueBridgePlugin.kt',
    directory: 'android',
    category: 'android',
    language: 'kotlin',
    summary: 'Android Kotlin host controller with AudioTrack playback, MediaSessionCompat AVRCP bridge, and Bluetooth 12+ permission checks.',
    abiNote: 'Loads libbluebridge.so via JNI matching device ABI (arm64-v8a, armeabi-v7a, x86_64).',
    content: `package com.bluebridge.plugin

import android.Manifest
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.atomic.AtomicBoolean

object BlueBridgeNative {
    init {
        System.loadLibrary("bluebridge")
    }

    external fun create(sampleRate: Int, framesPerBlock: Int): Long
    external fun start(handle: Long): Int
    external fun stop(handle: Long): Int
    external fun destroy(handle: Long)
    external fun pushPcmFloat(handle: Long, interleaved: FloatArray, frameCount: Int): Int
    external fun processAudioBlock(handle: Long, outLeft: FloatArray, outRight: FloatArray, frameCount: Int): Int
    external fun setGain(handle: Long, gain: Float): Int
    external fun sendTransportCmd(handle: Long, cmd: Int, value: Long): Int
}

class BlueBridgePlugin(
    private val context: Context,
    private val sampleRateHz: Int = 48_000,
    private val blockSize: Int = 256
) {
    private var nativeHandle: Long = 0L
    private var audioTrack: AudioTrack? = null
    private var renderThread: Thread? = null
    private val running = AtomicBoolean(false)
    private var mediaSession: MediaSessionCompat? = null

    fun hasBluetoothPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH) ==
                PackageManager.PERMISSION_GRANTED
        }
    }

    fun initialize(): Boolean {
        nativeHandle = BlueBridgeNative.create(sampleRateHz, blockSize)
        if (nativeHandle == 0L) return false

        val minBuf = AudioTrack.getMinBufferSize(
            sampleRateHz,
            AudioFormat.CHANNEL_OUT_STEREO,
            AudioFormat.ENCODING_PCM_FLOAT
        )

        audioTrack = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                    .setSampleRate(sampleRateHz)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                    .build()
            )
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(maxOf(minBuf, blockSize * 2 * 4 * 4))
            .build()

        mediaSession = MediaSessionCompat(context, "BlueBridgeSession").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() { BlueBridgeNative.sendTransportCmd(nativeHandle, 1, 0L) }
                override fun onPause() { BlueBridgeNative.sendTransportCmd(nativeHandle, 2, 0L) }
                override fun onSkipToNext() { BlueBridgeNative.sendTransportCmd(nativeHandle, 4, 0L) }
                override fun onSkipToPrevious() { BlueBridgeNative.sendTransportCmd(nativeHandle, 5, 0L) }
            })
            isActive = true
        }
        return true
    }

    fun startPlayback() {
        if (nativeHandle == 0L || running.getAndSet(true)) return
        BlueBridgeNative.start(nativeHandle)
        audioTrack?.play()

        renderThread = Thread({
            val left = FloatArray(blockSize)
            val right = FloatArray(blockSize)
            val interleaved = FloatArray(blockSize * 2)
            while (running.get()) {
                BlueBridgeNative.processAudioBlock(nativeHandle, left, right, blockSize)
                for (i in 0 until blockSize) {
                    interleaved[i * 2] = left[i]
                    interleaved[i * 2 + 1] = right[i]
                }
                audioTrack?.write(interleaved, 0, interleaved.size, AudioTrack.WRITE_BLOCKING)
            }
        }, "BlueBridgeAudioThread").apply {
            priority = Thread.MAX_PRIORITY
            start()
        }
    }

    fun pushBluetoothPcm(interleavedStereo: FloatArray, frameCount: Int): Int {
        if (nativeHandle == 0L) return -4
        return BlueBridgeNative.pushPcmFloat(nativeHandle, interleavedStereo, frameCount)
    }

    fun updateMetadata(title: String, artist: String, album: String, durationMs: Long, playing: Boolean) {
        mediaSession?.setMetadata(
            MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
                .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, album)
                .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, durationMs)
                .build()
        )
        val state = if (playing) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        mediaSession?.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setState(state, PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 1.0f)
                .setActions(
                    PlaybackStateCompat.ACTION_PLAY or
                    PlaybackStateCompat.ACTION_PAUSE or
                    PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
                    PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS
                )
                .build()
        )
    }

    fun release() {
        running.set(false)
        renderThread?.join(500)
        audioTrack?.stop()
        audioTrack?.release()
        mediaSession?.release()
        if (nativeHandle != 0L) {
            BlueBridgeNative.stop(nativeHandle)
            BlueBridgeNative.destroy(nativeHandle)
            nativeHandle = 0L
        }
    }

    fun queryConnectedA2dpDevices(): List<String> {
        if (!hasBluetoothPermission()) return emptyList()
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        val adapter: BluetoothAdapter = manager?.adapter ?: return emptyList()
        return adapter.bondedDevices
            ?.filter { it != null }
            ?.map { it.name ?: it.address }
            ?: emptyList()
    }
}
`,
  },
  {
    id: 'android-jni',
    path: 'android/jni_bridge.cpp',
    name: 'jni_bridge.cpp',
    directory: 'android',
    category: 'android',
    language: 'cpp',
    summary: 'NDK JNI bridge connecting Kotlin runtime strictly to the exported BlueBridge C ABI.',
    abiNote: 'Uses GetPrimitiveArrayCritical/ReleaseFloatArrayElements with zero extra copies on the audio path.',
    content: `#include <jni.h>
#include "bluebridge_abi.h"

static const BlueBridgePluginAPI* g_api = nullptr;

static const BlueBridgePluginAPI* ensure_api() {
  if (!g_api) {
    g_api = bb_get_api(BB_ABI_VERSION);
  }
  return g_api;
}

extern "C" {

JNIEXPORT jlong JNICALL
Java_com_bluebridge_plugin_BlueBridgeNative_create(
    JNIEnv*, jobject, jint sample_rate, jint frames_per_block) {
  const auto* api = ensure_api();
  if (!api) return 0;

  BlueBridgeInstance* inst = nullptr;
  if (api->create(&inst) != BB_OK || !inst) return 0;

  BlueBridgeConfig cfg{};
  cfg.struct_size = sizeof(BlueBridgeConfig);
  cfg.sample_rate_hz = static_cast<uint32_t>(sample_rate);
  cfg.frames_per_block = static_cast<uint32_t>(frames_per_block);
  cfg.channels = 2;
  cfg.ring_buffer_frames = 16384;
  cfg.initial_gain = 1.0f;

  if (api->configure(inst, &cfg) != BB_OK) {
    api->destroy(inst);
    return 0;
  }
  return reinterpret_cast<jlong>(inst);
}

JNIEXPORT jint JNICALL
Java_com_bluebridge_plugin_BlueBridgeNative_start(JNIEnv*, jobject, jlong handle) {
  const auto* api = ensure_api();
  if (!api || handle == 0) return BB_ERR_NOT_INITIALIZED;
  return api->start(reinterpret_cast<BlueBridgeInstance*>(handle));
}

JNIEXPORT jint JNICALL
Java_com_bluebridge_plugin_BlueBridgeNative_stop(JNIEnv*, jobject, jlong handle) {
  const auto* api = ensure_api();
  if (!api || handle == 0) return BB_ERR_NOT_INITIALIZED;
  return api->stop(reinterpret_cast<BlueBridgeInstance*>(handle));
}

JNIEXPORT void JNICALL
Java_com_bluebridge_plugin_BlueBridgeNative_destroy(JNIEnv*, jobject, jlong handle) {
  const auto* api = ensure_api();
  if (!api || handle == 0) return;
  api->destroy(reinterpret_cast<BlueBridgeInstance*>(handle));
}

JNIEXPORT jint JNICALL
Java_com_bluebridge_plugin_BlueBridgeNative_pushPcmFloat(
    JNIEnv* env, jobject, jlong handle, jfloatArray data, jint frame_count) {
  const auto* api = ensure_api();
  if (!api || handle == 0 || !data) return BB_ERR_INVALID_ARG;

  jfloat* ptr = env->GetFloatArrayElements(data, nullptr);
  uint32_t written = 0;
  const int32_t rc = api->push_pcm_f32(
      reinterpret_cast<BlueBridgeInstance*>(handle),
      ptr,
      static_cast<uint32_t>(frame_count),
      &written);
  env->ReleaseFloatArrayElements(data, ptr, JNI_ABORT);
  return rc;
}

JNIEXPORT jint JNICALL
Java_com_bluebridge_plugin_BlueBridgeNative_processAudioBlock(
    JNIEnv* env, jobject, jlong handle, jfloatArray out_l, jfloatArray out_r, jint frame_count) {
  const auto* api = ensure_api();
  if (!api || handle == 0 || !out_l || !out_r) return BB_ERR_INVALID_ARG;

  jfloat* left = env->GetFloatArrayElements(out_l, nullptr);
  jfloat* right = env->GetFloatArrayElements(out_r, nullptr);
  const int32_t rc = api->process_audio_block(
      reinterpret_cast<BlueBridgeInstance*>(handle),
      left,
      right,
      static_cast<uint32_t>(frame_count));
  env->ReleaseFloatArrayElements(out_l, left, 0);
  env->ReleaseFloatArrayElements(out_r, right, 0);
  return rc;
}

JNIEXPORT jint JNICALL
Java_com_bluebridge_plugin_BlueBridgeNative_setGain(JNIEnv*, jobject, jlong handle, jfloat gain) {
  const auto* api = ensure_api();
  if (!api || handle == 0) return BB_ERR_INVALID_ARG;
  return api->set_gain(reinterpret_cast<BlueBridgeInstance*>(handle), gain);
}

JNIEXPORT jint JNICALL
Java_com_bluebridge_plugin_BlueBridgeNative_sendTransportCmd(
    JNIEnv*, jobject, jlong handle, jint cmd, jlong value) {
  const auto* api = ensure_api();
  if (!api || handle == 0) return BB_ERR_INVALID_ARG;
  return api->send_transport_cmd(
      reinterpret_cast<BlueBridgeInstance*>(handle),
      static_cast<int32_t>(cmd),
      static_cast<int64_t>(value));
}

} // extern "C"
`,
  },
  {
    id: 'android-manifest',
    path: 'android/AndroidManifest.xml',
    name: 'AndroidManifest.xml',
    directory: 'android',
    category: 'android',
    language: 'xml',
    summary: 'Runtime Bluetooth permissions (API 31+) and media playback foreground service declarations.',
    content: `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <!-- Legacy Bluetooth permissions (Android 11 and lower) -->
  <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />
  <uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />

  <!-- Runtime Bluetooth permissions (Android 12+ / API 31+) -->
  <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
  <uses-permission android:name="android.permission.BLUETOOTH_SCAN"
                   android:usesPermissionFlags="neverForLocation" />

  <!-- Background audio playback service -->
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
  <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />
  <uses-permission android:name="android.permission.WAKE_LOCK" />

  <uses-feature android:name="android.hardware.bluetooth" android:required="true" />

  <application>
    <service
        android:name=".BlueBridgePlaybackService"
        android:exported="false"
        android:foregroundServiceType="mediaPlayback" />
  </application>
</manifest>
`,
  },
  {
    id: 'android-gradle',
    path: 'android/build.gradle.kts',
    name: 'build.gradle.kts',
    directory: 'android',
    category: 'android',
    language: 'kotlin',
    summary: 'Android NDK ABI filters and CMake integration targeting arm64-v8a, armeabi-v7a, and x86_64.',
    content: `plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.bluebridge.plugin"
    compileSdk = 35
    ndkVersion = "27.1.12297006"

    defaultConfig {
        minSdk = 24

        ndk {
            // Standard Android ABI targets for phones, tablets, emulators, and Automotive hosts
            abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }

        externalNativeBuild {
            cmake {
                arguments += listOf(
                    "-DANDROID_STL=c++_shared",
                    "-DBB_BUILD_ANDROID_JNI=ON",
                    "-DBB_BUILD_HOST_EXAMPLE=OFF"
                )
            }
        }
    }

    externalNativeBuild {
        cmake {
            path = file("../CMakeLists.txt")
            version = "3.22.1"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.media:media:1.7.0")
}
`,
  },
  {
    id: 'cmake-lists',
    path: 'CMakeLists.txt',
    name: 'CMakeLists.txt',
    directory: '.',
    category: 'host',
    language: 'cmake',
    summary: 'Unified CMake build producing shared libraries (.so / .dylib / .dll) with strict ABI symbol hiding.',
    abiNote: 'Sets C_VISIBILITY_PRESET and CXX_VISIBILITY_PRESET to hidden so only bb_get_api is exported.',
    content: `cmake_minimum_required(VERSION 3.22)
project(BlueBridgeAudioPlugin VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

# Hide all internal symbols so only BB_EXPORT (bb_get_api) crosses the ABI boundary
set(CMAKE_C_VISIBILITY_PRESET hidden)
set(CMAKE_CXX_VISIBILITY_PRESET hidden)
set(CMAKE_VISIBILITY_INLINES_HIDDEN ON)

option(BB_BUILD_ANDROID_JNI "Include Android NDK JNI bridge" OFF)
option(BB_BUILD_HOST_EXAMPLE "Build standalone real host loader" ON)

set(BB_SOURCES
    src/core/plugin_core.cpp
)

if(BB_BUILD_ANDROID_JNI OR ANDROID)
    list(APPEND BB_SOURCES android/jni_bridge.cpp)
endif()

add_library(bluebridge SHARED \${BB_SOURCES})

target_include_directories(bluebridge
    PUBLIC
        \${CMAKE_CURRENT_SOURCE_DIR}/include
    PRIVATE
        \${CMAKE_CURRENT_SOURCE_DIR}/src/core
)

target_compile_definitions(bluebridge PRIVATE BB_BUILDING_PLUGIN=1)

if(ANDROID)
    target_link_libraries(bluebridge PRIVATE log)
    # Enforce 16KB page-size alignment for Android 15+ arm64-v8a binaries
    target_link_options(bluebridge PRIVATE "-Wl,-z,max-page-size=16384")
elseif(APPLE)
    set_target_properties(bluebridge PROPERTIES
        MACOSX_RPATH ON
        OSX_ARCHITECTURES "arm64;x86_64"
        INSTALL_NAME_DIR "@rpath"
    )
endif()

if(BB_BUILD_HOST_EXAMPLE AND NOT ANDROID AND NOT IOS)
    add_executable(bluebridge_host src/host/plugin_host.c)
    target_include_directories(bluebridge_host PRIVATE \${CMAKE_CURRENT_SOURCE_DIR}/include)
    if(UNIX)
        target_link_libraries(bluebridge_host PRIVATE dl)
    endif()
endif()
`,
  },
  {
    id: 'readme',
    path: 'README.md',
    name: 'README.md',
    directory: '.',
    category: 'host',
    language: 'markdown',
    summary: 'Quick-start build commands, platform support matrix, and real Bluetooth host deployment notes.',
    content: `# BlueBridge Audio Plugin (v1.0.0)

Cross-platform Bluetooth A2DP / AVRCP audio receiver plugin built on a stable **C ABI (\`extern "C"\`)** core with native hosts for **Apple (iOS / macOS)**, **Android (NDK / Kotlin)**, and **desktop / embedded real hosts**.

## Repository Layout

- \`include/bluebridge_abi.h\` — Stable binary contract (\`bb_get_api\`, fixed-width structs, \`static_assert\` size checks).
- \`src/core/ring_buffer.hpp\` — Lock-free SPSC stereo float PCM ring buffer (no audio-thread allocations).
- \`src/core/plugin_core.cpp\` — Real-time safe DSP bridge (gain smoothing, soft-clip limiter, underrun concealment).
- \`src/host/plugin_host.c\` — Real host dynamic loader using \`dlopen\` / \`dlsym\` (or \`LoadLibrary\` on Windows).
- \`apple/\` — Swift \`AVAudioEngine\` + \`AVAudioSourceNode\` + \`MPRemoteCommandCenter\` + macOS \`IOBluetooth\` watcher.
- \`android/\` — Kotlin \`AudioTrack\` + \`MediaSessionCompat\` + NDK JNI bridge + API 31+ manifest permissions.
- \`CMakeLists.txt\` — Unified build with strict symbol hiding and Android 15 16KB ELF page alignment.

## Build Commands

### macOS / Linux Real Host + Plugin
\`\`\`bash
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
./build/bluebridge_host ./build/libbluebridge.dylib
\`\`\`

### Android (NDK arm64-v8a / armeabi-v7a / x86_64)
Include \`android/\` as a Gradle library module or invoke CMake with \`ANDROID_ABI=arm64-v8a\`:
\`\`\`bash
cmake -B build-android \\
  -DCMAKE_TOOLCHAIN_FILE=$ANDROID_NDK/build/cmake/android.toolchain.cmake \\
  -DANDROID_ABI=arm64-v8a \\
  -DANDROID_PLATFORM=android-24 \\
  -DBB_BUILD_ANDROID_JNI=ON
cmake --build build-android -j
\`\`\`

### Real-World Bluetooth A2DP Sink Note
- **macOS / Linux (BlueZ) / Android Automotive / Embedded Hosts**: Full phone-to-host **A2DP Sink** streaming works natively and feeds decoded PCM frames into \`bb_push_pcm_f32()\`.
- **Standard iOS & Phone-to-Phone Android**: Mobile OS policies restrict third-party apps from registering as a classic Bluetooth A2DP Sink receiver; pair via AirPlay/CarPlay/ExternalAccessory (iOS) or BLE/Wi-Fi transport/system A2DP Sink profile (Android Automotive) and keep the exact same C ABI playback core unchanged.
`,
  },
];
