# ShareSave

ShareSave is an installable Progressive Web App (PWA) for saving HD videos and audio from **YouTube, Vimeo, Facebook, X (Twitter), Reddit, TikTok, Instagram, Twitch, Dailymotion, Streamable, direct video links**, and 1,000+ other video hosting sites directly to your device.

---

## Features

- **Browser Installable (PWA)** — Install directly from Chrome, Edge, or Safari onto your phone or desktop with no app store required.
- **System "Share via" Integration** — When installed as a PWA on Android Chrome, ShareSave registers as a Web Share Target so you can share links straight from X, Reddit, YouTube, Vimeo, Facebook, or your browser.
- **Multi-Site Extraction** — Fast native extractors for X, Reddit, Vimeo, Streamable, and direct `.mp4`/`.webm`/`.mov` links, backed by an on-demand universal `yt-dlp` engine and an OpenGraph/HTML5 `<video>` fallback.
- **Quality & Format Selector** — Pick from available video resolutions (up to 1080p/4K MP4) or Audio-Only tracks (`M4A`/`MP3`), with automatic server-side FFmpeg merging for split video+audio streams (such as Reddit `v.redd.it` and adaptive HD/HLS streams).
- **Recent Downloads History** — Keeps a local list of recently extracted links for quick one-click re-downloads.

---

## Installing ShareSave from Your Browser

- **Android (Chrome / Edge):** Open ShareSave in your browser and tap **Install App** in the top-right header (or open the browser menu and select **Install app**). Once installed, ShareSave will appear in your phone's **Share via** menu.
- **Desktop (Chrome / Edge):** Click **Install App** in the ShareSave header or the install icon in your browser's address bar.
- **iPhone / iPad (Safari):** Tap **Install on iOS** in the header (or tap Safari's **Share** icon → **Add to Home Screen** → **Add**).

---

## How to Use

### Option 1: Save Directly via "Share via" (Android PWA)

After installing ShareSave from Chrome on Android:

1. Open any post containing a video in **YouTube, X, Reddit, Vimeo, Facebook**, or your mobile browser.
2. Tap the **Share** button on the post.
3. Select **ShareSave** from the system **Share via** sheet.
4. ShareSave opens automatically, resolves the highest-quality MP4 stream, and starts downloading the file to your device's **Downloads** folder.

![ShareSave Share via workflow](docs/snapshot-share-via.svg)

---

### Option 2: Paste a Link in ShareSave (Desktop & Mobile)

1. Copy the link to any supported video post or direct video file.
2. Open **ShareSave** in your browser or from your home screen.
3. Tap **Paste** (or paste directly into the URL field).
4. Click **Download HD Video** — ShareSave resolves the stream, previews it when available, and starts downloading `sharesave_<title>.mp4`.
5. **Want to pick a specific resolution or audio-only track first?** Uncheck **Start best MP4 download automatically**, resolve the link, pick your preferred format (e.g., `1080p HD MP4`, `720p MP4`, or `Audio Only M4A`), and click **Download**.

![ShareSave Link Paste and Quality Selector](docs/snapshot-link-paste.svg)

---

### Tip: Direct Share URL Shortcut

You can also open ShareSave with a pre-filled link using the `?url=` or `?text=` query parameter (useful for iOS Shortcuts or custom browser bookmarklets):

```text
https://your-sharesave-url/?url=https://vimeo.com/76979871
```

---

## Supported Sites

- **YouTube** (`youtube.com`, `youtu.be`, Shorts)
- **Vimeo** (`vimeo.com`, `player.vimeo.com`)
- **Facebook** (`facebook.com`, `fb.watch`)
- **X / Twitter** (`x.com`, `twitter.com`, `t.co`)
- **Reddit** (`reddit.com`, `redd.it`, `/s/` share links, and crossposts — video + audio merged automatically)
- **TikTok, Instagram, Twitch, Dailymotion, Streamable, Rumble, Loom, Bilibili, SoundCloud**, and 1,000+ other sites
- **Direct video links** (`.mp4`, `.webm`, `.mov`) and pages with embedded HTML5/OpenGraph video

---

## Optional Environment Variables

Both variables in `.env.example` are **completely optional** and can be left blank:

- `YTDLP_COOKIES_B64` — Optional base64-encoded Netscape `cookies.txt` for sites that request sign-in or bot verification on cloud server IPs (for example, some YouTube links).
- `OPTIONAL_MUX_SERVER` — Optional external muxing server URL (not needed by default because this server merges video and audio locally with FFmpeg).

---

## Development & Production

```bash
# Install dependencies
npm install

# Run development server on http://0.0.0.0:3000
npm run dev

# Build for production
npm run build
npm start
```
