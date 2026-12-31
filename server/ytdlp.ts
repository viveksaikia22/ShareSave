import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { assertPublicUrl, safeFetch } from './security.ts';

const execFileAsync = promisify(execFile);

const YTDLP_DIR = '/tmp/sharesave-bin';
const YTDLP_LINUX_BIN = path.join(YTDLP_DIR, 'yt-dlp_linux');
const YTDLP_PY_BIN = path.join(YTDLP_DIR, 'yt-dlp');

const YTDLP_LINUX_URL =
  'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux';
const YTDLP_PY_URL =
  'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

interface YtDlpRunner {
  command: string;
  prefixArgs: string[];
}

let runnerPromise: Promise<YtDlpRunner | null> | null = null;
let cachedRunner: YtDlpRunner | null = null;
let ffmpegPathCache: string | null | undefined = undefined;

export async function getFfmpegPath(): Promise<string | null> {
  if (ffmpegPathCache !== undefined) return ffmpegPathCache;

  // 1. Prefer system ffmpeg if installed (uses native system TLS/DNS stack)
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 4_000 });
    ffmpegPathCache = 'ffmpeg';
    return ffmpegPathCache;
  } catch {
    // Fall through to bundled ffmpeg-static
  }

  // 2. Fallback to bundled ffmpeg-static (guaranteed in minimal Node Cloud Run containers)
  try {
    const mod = await import('ffmpeg-static');
    const staticPath = typeof mod.default === 'string' ? mod.default : null;
    if (staticPath) {
      await fs.access(staticPath);
      ffmpegPathCache = staticPath;
      return ffmpegPathCache;
    }
  } catch {
    // Unavailable
  }

  ffmpegPathCache = null;
  return null;
}

export async function isFfmpegAvailable(): Promise<boolean> {
  return Boolean(await getFfmpegPath());
}

async function downloadFileAtomically(
  url: string,
  destPath: string,
  validate: (buf: Buffer) => boolean,
): Promise<boolean> {
  try {
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    const { response } = await safeFetch(url, { method: 'GET' }, 45_000, 5);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return false;
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (!validate(buffer)) {
      return false;
    }

    const tmpFile = `${destPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpFile, buffer, { mode: 0o755 });
    await fs.rename(tmpFile, destPath);
    return true;
  } catch {
    return false;
  }
}

async function ensureYtDlpRunner(): Promise<YtDlpRunner | null> {
  if (cachedRunner) return cachedRunner;
  if (runnerPromise) return runnerPromise;

  runnerPromise = (async () => {
    try {
      // 1. Prefer python3 + lightweight 3MB zipapp if python3 is present (fast startup)
      let hasPython3 = false;
      try {
        await execFileAsync('python3', ['--version'], { timeout: 3_000 });
        hasPython3 = true;
      } catch {
        hasPython3 = false;
      }

      if (hasPython3) {
        try {
          const st = await fs.stat(YTDLP_PY_BIN);
          if (st.size > 500_000) {
            cachedRunner = { command: 'python3', prefixArgs: [YTDLP_PY_BIN] };
            return cachedRunner;
          }
        } catch {
          // Download zipapp
        }

        const ok = await downloadFileAtomically(
          YTDLP_PY_URL,
          YTDLP_PY_BIN,
          (buf) =>
            buf.length > 500_000 &&
            ((buf[0] === 0x23 && buf[1] === 0x21) || (buf[0] === 0x50 && buf[1] === 0x4b)),
        );
        if (ok) {
          cachedRunner = { command: 'python3', prefixArgs: [YTDLP_PY_BIN] };
          return cachedRunner;
        }
      }

      // 2. Zero-Python standalone Linux x86_64 ELF binary (works in node:22-slim Cloud Run!)
      if (process.platform === 'linux' && process.arch === 'x64') {
        try {
          const st = await fs.stat(YTDLP_LINUX_BIN);
          if (st.size > 10_000_000) {
            cachedRunner = { command: YTDLP_LINUX_BIN, prefixArgs: [] };
            return cachedRunner;
          }
        } catch {
          // Download standalone ELF binary
        }

        const ok = await downloadFileAtomically(
          YTDLP_LINUX_URL,
          YTDLP_LINUX_BIN,
          (buf) =>
            buf.length > 10_000_000 &&
            buf[0] === 0x7f &&
            buf[1] === 0x45 &&
            buf[2] === 0x4c &&
            buf[3] === 0x46,
        );
        if (ok) {
          cachedRunner = { command: YTDLP_LINUX_BIN, prefixArgs: [] };
          return cachedRunner;
        }
      }

      // 3. System yt-dlp in PATH as final fallback
      try {
        await execFileAsync('yt-dlp', ['--version'], { timeout: 3_000 });
        cachedRunner = { command: 'yt-dlp', prefixArgs: [] };
        return cachedRunner;
      } catch {
        return null;
      }
    } finally {
      runnerPromise = null;
    }
  })();

  return runnerPromise;
}

export interface YtDlpFormat {
  format_id?: string;
  ext?: string;
  url?: string;
  protocol?: string;
  vcodec?: string;
  acodec?: string;
  height?: number | null;
  width?: number | null;
  fps?: number | null;
  tbr?: number | null;
  abr?: number | null;
  filesize?: number | null;
  filesize_approx?: number | null;
  http_headers?: Record<string, string>;
}

export interface YtDlpInfo {
  id?: string;
  title?: string;
  fulltitle?: string;
  uploader?: string;
  channel?: string;
  extractor?: string;
  extractor_key?: string;
  webpage_url?: string;
  thumbnail?: string;
  duration?: number | null;
  url?: string;
  ext?: string;
  http_headers?: Record<string, string>;
  formats?: YtDlpFormat[];
  entries?: YtDlpInfo[];
}

async function getOptionalCookiesFile(): Promise<string | null> {
  const rawEnv = (process.env.YTDLP_COOKIES_B64 || process.env.YTDLP_COOKIES || '').trim();
  if (!rawEnv) return null;
  try {
    const content =
      rawEnv.includes('\t') || rawEnv.startsWith('# Netscape')
        ? rawEnv
        : Buffer.from(rawEnv, 'base64').toString('utf8');
    if (!content.trim()) return null;
    await fs.mkdir(YTDLP_DIR, { recursive: true });
    const cookiesPath = path.join(YTDLP_DIR, 'cookies.txt');
    await fs.writeFile(cookiesPath, content, { mode: 0o600 });
    return cookiesPath;
  } catch {
    return null;
  }
}

export async function runYtDlpMetadata(targetUrl: string): Promise<YtDlpInfo> {
  const safeParsed = await assertPublicUrl(targetUrl);
  const runner = await ensureYtDlpRunner();
  if (!runner) {
    throw new Error('Could not initialize video extractor in this environment');
  }

  const cookiesPath = await getOptionalCookiesFile();
  const args = [
    ...runner.prefixArgs,
    '--dump-single-json',
    '--no-warnings',
    '--no-playlist',
    '--no-exec',
    '--no-config',
    '--socket-timeout',
    '15',
  ];

  if (cookiesPath) {
    args.push('--cookies', cookiesPath);
  }

  args.push('--', safeParsed.toString());

  try {
    const { stdout } = await execFileAsync(runner.command, args, {
      timeout: 35_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });

    const trimmed = stdout.trim();
    const jsonLine = trimmed.startsWith('{')
      ? trimmed
      : trimmed
          .split('\n')
          .reverse()
          .find((line) => line.trim().startsWith('{')) || '';

    if (!jsonLine) {
      throw new Error('No video metadata returned');
    }

    const parsed = JSON.parse(jsonLine) as YtDlpInfo;
    if (Array.isArray(parsed.entries) && parsed.entries.length > 0 && !parsed.formats) {
      return parsed.entries[0];
    }
    return parsed;
  } catch (err: unknown) {
    const stderr =
      typeof err === 'object' && err !== null && 'stderr' in err
        ? String((err as { stderr?: unknown }).stderr || '')
        : '';

    if (/Sign in to confirm|not a bot/i.test(stderr)) {
      throw new Error(
        'YouTube requested bot verification from this cloud server IP. To enable YouTube downloads on Cloud Run, add a YTDLP_COOKIES_B64 secret in your app settings.',
      );
    }
    if (/age-restricted|login required|only works when logged-in|Private video/i.test(stderr)) {
      throw new Error(
        'This video is private, age-restricted, or requires sign-in (optional YTDLP_COOKIES_B64 secret can be configured on the server).',
      );
    }
    if (/Unsupported URL/i.test(stderr)) {
      throw new Error('UNSUPPORTED_URL');
    }
    if (/Video unavailable|not available|been removed|404/i.test(stderr)) {
      throw new Error('This video is unavailable or has been removed');
    }
    throw new Error('Could not extract a downloadable video from this link');
  }
}
