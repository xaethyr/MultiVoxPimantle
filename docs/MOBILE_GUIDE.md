# 📱 Mobile Architecture & Setup Guide (Android & iOS)

Running a voice-dictation browser plugin on mobile browsers requires navigating two distinct platform constraints:
1. **Extension support** (which mobile browsers allow extensions at all), and
2. **Speech-to-Text API support** (which mobile browsers expose the Web Speech API `SpeechRecognition` vs. only microphone capture `getUserMedia`).

---

## 1. Platform Capability Matrix

| Browser | Supports Extensions? | Web Speech API (`SpeechRecognition`)? | Mic Capture (`getUserMedia` + `MediaRecorder`)? | Best Working Solution |
|---|---|---|---|---|
| **Chrome for Android** | ❌ **No** (Standard mobile Chrome does not support Chrome Web Store or unpacked extensions) | ✅ **Yes** (Google STT) | ✅ Yes | **Bookmarklet** (`dist/bookmarklet/bookmarklet.html`) — runs natively on `semantle.pimanrul.es` with zero install |
| **Firefox for Android** | ✅ **Yes** (AMO / signed XPI / custom collection / debug) | ❌ **No** (Mozilla does not ship `SpeechRecognition` on Android) | ✅ **Yes** | **Firefox WebExtension (`dist/firefox`)** using our **Mic VAD + Whisper API** engine |
| **Edge for Android** | ✅ **Yes** (Chromium engine + mobile extension support) | ✅ **Yes** | ✅ Yes | **Chromium Extension (`dist/chrome`)** or Bookmarklet |
| **Safari for iOS / iPadOS** | ✅ **Yes** (Safari Web Extensions via App Store / TestFlight / Xcode) | ✅ **Yes** (`webkitSpeechRecognition`, iOS 14.5+) | ✅ Yes (`audio/mp4`) | **Option A (Fastest, no Mac):** Userscript (`dist/userscript/multivox-pimantle.user.js`) via free **Userscripts** app<br>**Option B (Native Extension):** `scripts/convert-safari.sh` → Xcode iOS Safari Extension |
| **Chrome / Firefox on iOS** | ❌ **No** (All iOS browsers use WebKit and only Safari hosts extensions) | ⚠️ Limited | ✅ Yes | Use **Safari for iOS** instead |

---

## 2. Detailed Solutions by Platform

### A. Safari for iOS / iPadOS (✅ YES — Two Great Paths!)

Safari on iOS is actually one of the **strongest** mobile platforms for this because it supports **both** Safari Web Extensions and the built-in `webkitSpeechRecognition` API (using Apple's on-device/cloud dictation).

#### Path 1 — Zero-Xcode / Zero-App-Store Setup (Recommended for Personal / Party Use)
Use a free open-source Safari userscript manager from the iOS App Store:
1. Install **[Userscripts](https://apps.apple.com/app/userscripts/id1463298887)** (free & open-source) or **Stay** on iOS.
2. Enable it in **iOS Settings → Safari → Extensions → Userscripts** and grant permission for `semantle.pimanrul.es`.
3. Copy `dist/userscript/multivox-pimantle.user.js` into your Userscripts folder (e.g., via iCloud Drive / Files app).
4. Open `https://semantle.pimanrul.es/` in Safari — the **MultiVox** HUD appears automatically!
5. Tap **Start Room Listening**, allow Safari microphone permission, and speak guesses.

> **iOS Safari note**: Apple's `webkitSpeechRecognition` automatically stops after a pause in speech. MultiVox's `SpeechEngine` includes an **auto-restart watchdog** to resume listening seamlessly, though iOS may occasionally require a fresh tap after long silence or switching apps.

#### Path 2 — True Native Safari Web Extension (Best for Sharing / Distribution)
If you have a Mac with Xcode:
1. Run `./scripts/convert-safari.sh` on macOS.
2. Open the generated `dist/safari-xcode/MultiVox Pimantle.xcodeproj` in Xcode.
3. Select your Apple Developer Team under Signing & Capabilities (free personal Apple ID works for sideloading to your own iPhone/iPad for 7 days; paid Apple Developer account enables TestFlight or App Store distribution).
4. Build & run on your iPhone/iPad, then enable it in **Settings → Safari → Extensions → MultiVox Pimantle**.

---

### B. Chrome for Android (❌ No Extensions → ✅ Bookmarklet Works!)

**Can you install a browser extension in Chrome for Android?**
**No.** Google Chrome for Android phones still does not support Chrome extensions (and Kiwi Browser was discontinued in early 2025).

**Two practical ways to run MultiVox on Android:**

#### Path 1 — Bookmarklet right inside Chrome for Android (Zero extra browser needed!)
Chrome for Android **does** support the Web Speech API (`webkitSpeechRecognition`) and allows running `javascript:` bookmarklets directly on the active page.
1. Open `dist/bookmarklet/bookmarklet.html` (or copy the ~472-byte URL from `dist/bookmarklet/bookmarklet-loader.txt` if the repo is public, or the self-contained zero-`eval` offline version from `dist/bookmarklet/bookmarklet.txt`).
2. Bookmark any page in Chrome for Android (e.g., `https://semantle.pimanrul.es/`).
3. Edit the bookmark: rename it to `MultiVox` and replace the URL with the copied `javascript:void(...)` bookmarklet.
4. **Important Chrome for Android rule**: Stay on `https://semantle.pimanrul.es/` — do **not** tap the bookmark from the Bookmarks Manager screen (Chrome ignores `javascript:` bookmarks opened there). Instead, tap the **Chrome address bar**, type `MultiVox`, and tap the **★ bookmark suggestion** in the dropdown!
5. The **MultiVox** Shadow DOM HUD injects directly into the Pimantle page and uses Chrome's built-in Google Speech Recognition!

#### Path 2 — Switch to a Mobile Browser with Extensions on Android
- **Firefox for Android** (see Section C below) — full WebExtension support, works with our **Mic VAD + Whisper** engine.
- **Microsoft Edge for Android** — Chromium-based, supports both extensions and Web Speech API.

---

### C. Firefox for Android (✅ Full Extension Support + Whisper VAD Engine)

**The Catch with Firefox for Android:**
Firefox for Android has first-class WebExtension support (`dist/firefox/manifest.json` includes `browser_specific_settings.gecko_android`), **but Mozilla does not support the Web Speech API (`SpeechRecognition`) on Android.**

**How MultiVox Solves This:**
MultiVox automatically detects that `SpeechRecognition` is absent and switches to its built-in **Mic VAD + Whisper API** engine, which relies only on standard `navigator.mediaDevices.getUserMedia` + `MediaRecorder` + Web Audio API (all fully supported on Firefox for Android!).

#### Setup on Firefox for Android
1. **Install the extension**:
   - Zip the contents of `dist/firefox/` and upload to [addons.mozilla.org (AMO)](https://addons.mozilla.org/developers/) as an **unlisted / self-distributed** signed `.xpi` (takes ~2 minutes, free), then install via Firefox for Android Settings → **Install Add-on from File** (enable Developer menu by tapping the Firefox logo 5 times in *About Firefox*), **OR**
   - Install **Tampermonkey** / **Violentmonkey** from Firefox for Android's built-in Add-ons menu and load `dist/userscript/multivox-pimantle.user.js`.
2. **Configure a Whisper-compatible STT endpoint** (in the HUD ⚙ Settings):
   - **Fastest cloud option (free tier available)**: [Groq](https://console.groq.com/) — Endpoint `https://api.groq.com/openai/v1/audio/transcriptions`, Model `whisper-large-v3-turbo`, paste your `gsk_...` API key. Latency is typically **< 400ms** and accuracy for multiple voices in a room is dramatically higher than browser Web Speech API.
   - **OpenAI**: Endpoint `https://api.openai.com/v1/audio/transcriptions`, Model `whisper-1` or `gpt-4o-mini-transcribe`.
   - **100% Local / Offline LAN option**: Run `whisper-server` (from `whisper.cpp`) on a laptop in the same room and point the Endpoint URL at `http://<laptop-lan-ip>:8080/inference` (or OpenAI-compatible wrapper).

---

## 3. Built-In V2 Mode: "Host Screen + Multi-Phone Companion Mics" (Zero Mobile Installs!)

If your group plays Pimantle on a **living-room TV or laptop**, you don't need extensions or bookmarklets on anyone's phone at all — MultiVox v2 includes a built-in **Companion Phone-Mic Relay (`relay/server.mjs`)**:

1. **Start the relay** on the host computer (or deploy `relay/Dockerfile` to Fly.io / Render / Cloud Run):
   ```bash
   npm run relay
   ```
2. **Optional HTTPS tunnel** (enables in-page Safari iOS & Chrome Android `SpeechRecognition` Hold-to-Talk & Hands-Free mic buttons):
   ```bash
   cloudflared tunnel --url http://localhost:8765
   ```
   *(Without HTTPS, phones on plain HTTP LAN still work smoothly using the companion app's quick bar + their native iOS/Android keyboard 🎙 microphone!)*
3. **Create a room in the Host HUD**: Click the **👥** button on `semantle.pimanrul.es`, paste your tunnel/LAN URL into **Public / LAN Join URL**, and click **Start Companion Room**.
4. **Scan & Play**: Players scan the on-screen **QR code** from any iPhone (Safari) or Android phone (Chrome), enter their name, and speak guesses straight to the shared screen. Every phone gets live SSE updates showing who guessed what, the closest hit, and a 🏆 celebration when solved!
