import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { assertPublicUrl, safeFetch } from './security.ts';

const execFileAsync = promisify(execFile);

const YTDLP_DIR = '/tmp/sharesave-bin';
const YTDLP_BIN = path.join(YTDLP_DIR, 'yt-dlp');
const YTDLP_DOWNLOAD_URL =
  'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

let bootstrapPromise: Promise<string | null> | null = null;
let ffmpegAvailableCache: boolean | null = null;

export async function isFfmpegAvailable(): Promise<boolean> {
  if (ffmpegAvailableCache !== null) return ffmpegAvailableCache;
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 4_000 });
    ffmpegAvailableCache = true;
  } catch {
    ffmpegAvailableCache = false;
  }
  return ffmpegAvailableCache;
}

async function ensureYtDlpBinary(): Promise<string | null> {
  try {
    const stat = await fs.stat(YTDLP_BIN);
    if (stat.size > 100_000) {
      return YTDLP_BIN;
    }
  } catch {
    // Needs download
  }

  if (bootstrapPromise) {
    return bootstrapPromise;
  }

  bootstrapPromise = (async () => {
    try {
      await execFileAsync('python3', ['--version'], { timeout: 4_000 });
    } catch {
      return null;
    }

    try {
      await fs.mkdir(YTDLP_DIR, { recursive: true });
      const { response } = await safeFetch(YTDLP_DOWNLOAD_URL, { method: 'GET' }, 25_000, 5);
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return null;
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      // Verify expected standalone Python zipapp header ("#!/usr/bin/env python3" or ZIP "PK")
      const startsValid =
        buffer.length > 500_000 &&
        ((buffer[0] === 0x23 && buffer[1] === 0x21) ||
          (buffer[0] === 0x50 && buffer[1] === 0x4b));
      if (!startsValid) {
        return null;
      }

      const tmpFile = `${YTDLP_BIN}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpFile, buffer, { mode: 0o755 });
      await fs.rename(tmpFile, YTDLP_BIN);
      return YTDLP_BIN;
    } catch {
      return null;
    } finally {
      bootstrapPromise = null;
    }
  })();

  return bootstrapPromise;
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
  const b64 = (process.env.YTDLP_COOKIES_B64 || '').trim();
  if (!b64) return null;
  try {
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    if (!decoded.trim()) return null;
    await fs.mkdir(YTDLP_DIR, { recursive: true });
    const cookiesPath = path.join(YTDLP_DIR, 'cookies.txt');
    await fs.writeFile(cookiesPath, decoded, { mode: 0o600 });
    return cookiesPath;
  } catch {
    return null;
  }
}

export async function runYtDlpMetadata(targetUrl: string): Promise<YtDlpInfo> {
  // Double-check public URL before passing to subprocess
  const safeParsed = await assertPublicUrl(targetUrl);
  const binPath = await ensureYtDlpBinary();
  if (!binPath) {
    throw new Error('Universal extractor is unavailable in this environment');
  }

  const cookiesPath = await getOptionalCookiesFile();
  const args = [
    binPath,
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
    const { stdout } = await execFileAsync('python3', args, {
      timeout: 30_000,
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
        'This site requested bot verification from the server IP. Configure YTDLP_COOKIES_B64 in environment secrets to enable authenticated downloads for this site.',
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
