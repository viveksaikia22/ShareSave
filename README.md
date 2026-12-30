# ShareSave for Android

ShareSave is a lightweight, standalone Android app for saving HD videos from **X (formerly Twitter)** and **Reddit** directly to your device. Trigger downloads in two taps from Android's **Share** menu without leaving the app you're browsing, or paste a link directly into ShareSave.

---

## Features

- **Seamless Android Share Sheet Integration** — Appears in the system **Share via** menu with a transparent background receiver so you can save videos without interrupting your feed.
- **Direct Link Pasting** — Open ShareSave directly to paste any supported X or Reddit link and download it on demand.
- **Highest-Quality MP4 Selection** — Automatically picks the highest-bitrate downloadable MP4 video stream available.
- **Short Link & Crosspost Support** — Resolves shortened/share URLs (`t.co`, `redd.it`, Reddit `/s/` share links) and extracts native videos from Reddit crossposts.
- **Standalone On-Device Extraction** — Works directly on your phone with no backend server required, using FxTwitter for X posts and Reddit's JSON endpoint (with an Arctic Shift mirror fallback) for Reddit posts.
- **Native Android Downloads** — Uses Android's `DownloadManager` with system progress/completion notifications and saves videos to `Movies/ShareSave`.
- **Minimal Footprint & Permissions** — Only requires the `INTERNET` permission.

---

## How to Use

### Option 1: Save Directly from X or Reddit (Recommended)

1. Open a post containing a video in the **X** or **Reddit** app (or in your mobile browser).
2. Tap the **Share** button on the post.
3. Choose **Share via** (if prompted) and select **ShareSave**.
4. ShareSave will briefly display a toast (`ShareSave: Finding HD video...`), resolve the video in the background, and hand it off to Android's Download Manager.
5. Wait for the download notification to complete. Your video is saved to **`Movies/ShareSave`**.

### Option 2: Paste a Link in ShareSave

1. Copy the link to an X or Reddit video post.
2. Open the **ShareSave** app from your home screen or app drawer.
3. Paste the URL into the text field.
4. Tap **Download HD Video**.
5. Once resolved, the download starts automatically and saves to **`Movies/ShareSave`**.

### Where to Find Saved Videos

Downloaded files are saved as `sharesave_<post_title>.mp4` in your device's public Movies directory:

```text
Internal Storage / Movies / ShareSave /
```

They will appear automatically in your phone's **Gallery / Photos** app and **Files** app.

---

## Supported Links

- **X (Twitter):** `x.com/.../status/...`, `twitter.com/.../status/...`, and `t.co/...` short links containing native videos.
- **Reddit:** `reddit.com/r/.../comments/...`, `reddit.com/r/.../s/...` share links, `redd.it/...` links, and crossposts containing native Reddit (`v.redd.it`) videos.

> **Note on Reddit Audio:** Reddit serves native videos with separate video and audio tracks. In standalone mode (default), ShareSave downloads the direct `v.redd.it` video stream. To enable merged video + audio for Reddit downloads, see [Optional: Server-Side Reddit Audio Merging](#optional-server-side-reddit-audio-merging).

---

## Installation & Building

### Requirements

- **Android:** Android 8.0 (API 26) or higher (`targetSdk` / `compileSdk`: 35)
- **Development:** Android Studio, JDK 17, Gradle 8.10.2

### Build & Install via Android Studio

1. Clone or unzip this repository and open **`ShareSave-Android`** in Android Studio (**File -> Open**).
2. Wait for Gradle Sync to finish.
3. To install directly on a connected phone, connect your device via USB (with USB Debugging enabled) and click **Run**.
4. To build a standalone APK instead:
   - Click **Build -> Build Bundle(s) / APK(s) -> Build APK(s)**.
   - Click **locate** in the build notification to find `app/build/outputs/apk/debug/app-debug.apk`.
   - Transfer `app-debug.apk` to your Android device and install it.

### Build via Command Line

With JDK 17 and Gradle 8.10.2 installed:

```bash
gradle assembleDebug
```

The generated APK will be located at `app/build/outputs/apk/debug/app-debug.apk`.

### Download from GitHub Actions

This repository includes a CI workflow (`.github/workflows/build-apk.yml`) that builds the debug APK on pushes to `main`/`master` or via manual workflow dispatch. You can download the prebuilt **`ShareSave-Android-APK`** artifact from the **Actions** tab on GitHub.

---

## Optional: Server-Side Reddit Audio Merging

If you host a ShareSave muxing backend (e.g., on Cloud Run) that exposes `/api/download?url=...&audioUrl=...&filename=...`, set `OPTIONAL_MUX_SERVER` to your HTTPS base URL in `app/src/main/java/com/sharesave/android/ShareReceiverActivity.kt` before building:

```kotlin
private const val OPTIONAL_MUX_SERVER = "https://your-sharesave-server.example.com"
```

When configured, Reddit videos with a detected audio stream will automatically route through your server to download a single muxed MP4 with audio.

---

## Project Structure

```text
app/src/main/
├── AndroidManifest.xml                                    # App permissions & launcher/share intent filters
├── java/com/sharesave/android/
│   ├── MainActivity.kt                                    # Launcher UI for pasting links directly
│   └── ShareReceiverActivity.kt                           # Transparent Share Sheet receiver & VideoExtractor
└── res/
    ├── drawable/ic_sharesave.xml                          # App icon
    └── values/styles.xml                                  # Transparent theme for ShareReceiverActivity
```
