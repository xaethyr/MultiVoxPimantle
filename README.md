# 🎙 MultiVox Pimantle

A cross-browser extension (plus Userscript & Bookmarklet) that turns **[Pimantle](https://semantle.pimanrul.es/)** (and classic Semantle) into a hands-free **multi-person room party game** using live speech-to-text dictation.

Gather around a laptop, TV, tablet, or phone — everyone in the room can shout out guesses without passing a keyboard around.

---

## ✨ Features Designed for Multi-Person Rooms

- **Three Room-Friendly Dictation Modes**:
  - **Wake-Word Mode** *(recommended for chatty rooms)*: Only enters words preceded by a trigger word (default: `guess`, `try`, `word`, `enter`, `submit`). Supports multi-word lists like *"guess ocean, whale, and coral"* while ignoring casual conversation (*"wait I think it's warmer"*).
  - **Shout-Out Mode** *(free-for-all brainstorming)*: Everyone shouts words freely; a built-in English conversational filler / stop-word filter strips chatter (*"um", "like", "wait", "actually", "close"*) and submits meaningful single-word candidates automatically.
  - **Hold Mic (Push-to-Talk)**: Hold the mic button (or `Space` on desktop) to speak a guess.
- **Cancelable Submission Grace Window**: Queued words appear as clickable chips for a configurable delay (default `650ms`, or `0ms` for instant) so you can tap a misheard word before it hits the board.
- **Live DOM Deduplication & Feedback**: Reads already-guessed words straight from Pimantle's DOM (`.guess-entry .guess-word`), skips duplicates, submits words sequentially so React never drops state, and reports similarity/rank + optional room audio chimes (`🔥` chime for top-500 hits!).
- **Dual Speech-to-Text Engine**:
  1. **Browser Web Speech API** (`SpeechRecognition` / `webkitSpeechRecognition`) — free, zero setup, automatic silence-timeout restart for continuous room listening.
  2. **Microphone Energy VAD + Whisper-Compatible STT** (`getUserMedia` + `MediaRecorder`) — works on **Firefox for Android** (which lacks Web Speech API!) and handles noisy multi-speaker rooms much better via **Groq Whisper** (`whisper-large-v3-turbo`), **OpenAI Whisper**, or a local **`whisper.cpp` server** on your LAN.
- **Hands-Free Voice Commands**: Say *"pause listening"*, *"clear queue"*, *"switch to wake mode"*, or *"switch to shout mode"*.
- **Unobtrusive Shadow DOM HUD**: Matches Pimantle's dark glassmorphic UI, draggable on desktop, collapsible into a compact mic pill so it never obscures the 2D Plotly scatter map.

---

## 🚀 Quick Start (Desktop)

```bash
npm run build
```

This generates ready-to-load builds in `dist/`:

### Chrome / Edge / Brave / Arc
1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `dist/chrome`.
4. Open [https://semantle.pimanrul.es/](https://semantle.pimanrul.es/) and click **Start Room Listening** in the bottom-right HUD.

### Firefox (Desktop)
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `dist/firefox/manifest.json`.
3. Open [https://semantle.pimanrul.es/](https://semantle.pimanrul.es/).

> **Note for Firefox**: If your Firefox version does not have Web Speech API enabled, open the ⚙ settings icon in the HUD and switch **Speech Engine** to **Mic VAD + Whisper API**.

---

## 📱 Running on Android & iOS

See the full breakdown, compatibility matrix, and step-by-step setup in **[docs/MOBILE_GUIDE.md](docs/MOBILE_GUIDE.md)**.

### Quick Summary

| Platform & Browser | Native Extension? | Built-in Web Speech API? | Recommended Path in This Repo |
|---|---|---|---|
| **Chrome for Android** | ❌ No (Google does not support extensions on mobile Chrome) | ✅ Yes | **Bookmarklet** (`dist/bookmarklet/bookmarklet.html`) — runs inside Chrome for Android using its native Web Speech API! |
| **Microsoft Edge for Android** | ✅ Yes (Chromium + Extensions) | ✅ Yes | **`dist/chrome`** (Edge Add-ons / developer CRX) or Bookmarklet |
| **Firefox for Android** | ✅ Yes (Full WebExtensions via AMO) | ❌ No (`SpeechRecognition` unsupported) | **`dist/firefox`** with **Mic VAD + Whisper API** engine (`getUserMedia` works natively!) |
| **Safari for iOS / iPadOS** | ✅ Yes (Safari Web Extensions via Xcode/App Store) | ✅ Yes (`webkitSpeechRecognition` since iOS 14.5) | **Zero-Xcode**: Userscript (`dist/userscript/multivox-pimantle.user.js`) via free **Userscripts** Safari extension.<br>**Native App**: Run `./scripts/convert-safari.sh` on macOS to package `dist/safari` for iOS. |

---

## 👥 V2 Companion Phone-Mic Relay Mode (Zero Mobile Installs!)

Playing Pimantle on a TV or laptop with a group spread across the room? Instead of everyone shouting at one distant mic, let every player use **their own iPhone (Safari) or Android phone (Chrome)** as an individual push-to-talk / hands-free mic:

```bash
# 1. Start the zero-dependency relay server on the host machine
npm run relay
```

2. *(Recommended for Safari iOS & Chrome Android in-page Web Speech API)* Expose it over HTTPS with a 1-command tunnel:
   ```bash
   cloudflared tunnel --url http://localhost:8765
   ```
   *(Or deploy `relay/Dockerfile` to Fly.io / Render / Railway / Cloud Run. Even on plain HTTP LAN without a tunnel, phones still work using their native OS keyboard 🎙 microphone!)*
3. On `https://semantle.pimanrul.es/`, click the **👥** button in the MultiVox HUD, optionally paste your `https://...` tunnel/LAN URL into **Public / LAN Join URL**, and click **Start Companion Room**.
4. Everyone in the room scans the **QR code** rendered right inside the HUD, enters their name, and speaks guesses directly onto the shared Pimantle board — with speaker attribution badges and live rank/similarity updates pushed back to every phone!

---

## 🧪 Development & Testing

Zero external npm dependencies — requires only Node.js 18+ (tested on Node 22).

```bash
# Build all 5 distribution targets (chrome, firefox, safari, userscript, bookmarklet)
npm run build

# Start the V2 Companion Phone-Mic Relay Server (default port 8765)
npm run relay

# Run unit & integration tests (word parser, Pimantle DOM bridge, QR encoder, relay server, builds)
npm test

# Build and test together
npm run verify

# Run Chrome for Android bookmarklet E2E against a connected Android emulator/device
npm run test:android
```

> **CI / Android Emulator Validation**: [.github/workflows/ci.yml](.github/workflows/ci.yml) runs `npm run verify` on every push/PR, then boots a KVM-accelerated Android 14 (API 34 `google_apis`) emulator with real Chrome for Android and executes `tests/android-chrome-bookmarklet.mjs` via ADB + Chrome DevTools Protocol against both a clean local mock and live `https://semantle.pimanrul.es/`, uploading screenshots as build artifacts.

### Project Layout

```text
├── .github/workflows/
│   └── ci.yml                   # Unit tests + real Chrome for Android emulator bookmarklet E2E
├── src/
│   ├── core/
│   │   ├── word-parser.js       # Wake-word, shout-out stop-word filter, voice commands, deduplication
│   │   ├── pimantle-bridge.js   # Pimantle/Semantle DOM adapter & cancelable sequential guess queue
│   │   ├── speech-engine.js     # Dual-engine STT: Web Speech API + Energy-VAD Whisper client
│   │   ├── qr-code.js           # Zero-dependency ISO 18004 QR Code SVG generator
│   │   ├── room-client.js       # V2 Host-side relay client (long-poll + speaker result sync)
│   │   ├── audio-cues.js        # Subtle Web Audio chimes for accepted/hot/unknown/solved guesses
│   │   └── storage.js           # Unified WebExtension storage / localStorage persistence
│   ├── ui/
│   │   ├── overlay-styles.js    # Isolated Shadow DOM CSS matching Pimantle's dark theme
│   │   └── overlay.js           # Draggable floating HUD + V2 Room Mics QR panel
│   ├── popup/                   # Extension toolbar popup (HTML/CSS/JS)
│   ├── background.js            # MV3 service worker / event page (badge + Whisper & Relay proxies)
│   └── content.js               # Main controller injected into semantle.pimanrul.es
├── relay/
│   ├── server.mjs               # Zero-dependency Node.js HTTP/SSE/long-poll Room Relay Server
│   ├── Dockerfile               # Ready for 1-click deploy to Fly.io / Render / Cloud Run
│   └── public/                  # Mobile-first Companion Phone-Mic Web App (iOS Safari & Android Chrome)
├── scripts/
│   ├── build.mjs                # Multi-target builder (Chrome, Firefox, Safari, Userscript, Bookmarklet)
│   └── convert-safari.sh        # Wraps Apple's xcrun safari-web-extension-converter for iOS/macOS
├── docs/
│   └── MOBILE_GUIDE.md          # Complete Android & iOS architecture proposal and setup instructions
└── tests/
    ├── word-parser.test.js              # Parser & room-chatter filtering tests
    ├── pimantle-bridge.test.js          # Mock Pimantle DOM submission & queue tests
    ├── qr-code.test.js                  # ISO 18004 QR matrix, Reed-Solomon ECC & SVG tests
    ├── relay-server.test.js             # End-to-end HTTP + long-poll + SSE room relay tests
    ├── build.test.js                    # Verifies all 5 build targets & manifests
    ├── android-chrome-bookmarklet.mjs   # Real Chrome for Android CDP E2E bookmarklet validator
    └── mock-pimantle.html               # Local mock Pimantle page for manual HUD testing
```
