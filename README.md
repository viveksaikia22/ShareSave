# ShareSave

ShareSave is a lightweight web app for saving HD videos and audio from **YouTube, Vimeo, Facebook, X (Twitter), Reddit, TikTok, Instagram, Twitch, Dailymotion, Streamable, direct video links**, and 1,000+ other video hosting sites.

## Features

- **Multi-Site Video Extraction** — Fast native extractors for X, Reddit, Vimeo, Streamable, and direct `.mp4`/`.webm`/`.mov` URLs, backed by an on-demand universal `yt-dlp` engine and an OpenGraph/HTML5 `<video>` fallback.
- **Quality & Format Selection** — Choose from multiple video resolutions (up to 4K/1080p HD MP4) or Audio-Only downloads when available.
- **Automatic HD Audio + Video Merging** — Uses FFmpeg on the server to merge separated HD video and audio streams (such as YouTube 1080p+ and Reddit `v.redd.it`) or remux HLS streams cleanly into downloadable MP4 files.
- **Share URL Query Support** — Pass `?url=<link>` or `?text=<link>` to resolve and download a shared link automatically.
- **Safe Public-URL Streaming** — Validates resolved targets against private/local IP ranges and serves downloads exclusively via short-lived, server-issued tokens.

## Development

```bash
npm install
npm run dev
```

The server listens on `http://0.0.0.0:3000`.

## Production Build

```bash
npm run build
npm start
```
