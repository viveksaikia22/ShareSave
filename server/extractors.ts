import {
  USER_AGENT,
  UserInputError,
  assertPublicUrl,
  buildSafeFilename,
  downloadTokens,
  safeFetch,
  sanitizeHeaderMap,
} from './security.ts';
import { isFfmpegAvailable, runYtDlpMetadata } from './ytdlp.ts';
import type { YtDlpFormat, YtDlpInfo } from './ytdlp.ts';

const OPTIONAL_MUX_SERVER = (process.env.OPTIONAL_MUX_SERVER || '').trim().replace(/\/+$/, '');

export interface MediaFormatOption {
  id: string;
  label: string;
  quality: string;
  ext: string;
  hasAudio: boolean;
  isAudioOnly: boolean;
  isMuxed: boolean;
  sizeBytes: number | null;
  filename: string;
  downloadUrl: string;
  previewable: boolean;
}

export interface ResolvedMedia {
  platform: string;
  platformLabel: string;
  title: string;
  uploader: string | null;
  thumbnailUrl: string | null;
  duration: number | null;
  resolvedPostUrl: string;
  defaultFormatId: string;
  previewUrl: string | null;
  formats: MediaFormatOption[];
  note: string | null;
}

function registerDirectFormat(opts: {
  id: string;
  label: string;
  quality: string;
  ext: string;
  hasAudio: boolean;
  isAudioOnly: boolean;
  sizeBytes?: number | null;
  url: string;
  headers?: Record<string, string>;
  title: string;
  suffix?: string;
}): MediaFormatOption {
  const filename = buildSafeFilename(opts.title, opts.ext, opts.suffix || '');
  const mimeType =
    opts.ext === 'webm'
      ? opts.isAudioOnly
        ? 'audio/webm'
        : 'video/webm'
      : opts.ext === 'm4a'
        ? 'audio/mp4'
        : opts.ext === 'mp3'
          ? 'audio/mpeg'
          : opts.ext === 'mov'
            ? 'video/quicktime'
            : 'video/mp4';

  const token = downloadTokens.register({
    mode: 'direct',
    url: opts.url,
    headers: sanitizeHeaderMap(opts.headers),
    filename,
    mimeType,
  });

  return {
    id: opts.id,
    label: opts.label,
    quality: opts.quality,
    ext: opts.ext,
    hasAudio: opts.hasAudio,
    isAudioOnly: opts.isAudioOnly,
    isMuxed: false,
    sizeBytes: opts.sizeBytes ?? null,
    filename,
    downloadUrl: `/api/download?token=${encodeURIComponent(token)}`,
    previewable: !opts.isAudioOnly && (opts.ext === 'mp4' || opts.ext === 'webm'),
  };
}

function registerMuxedFormat(opts: {
  id: string;
  label: string;
  quality: string;
  videoUrl: string;
  audioUrl: string;
  headers?: Record<string, string>;
  title: string;
  sizeBytes?: number | null;
  transcodeAudio?: boolean;
}): MediaFormatOption {
  const filename = buildSafeFilename(opts.title, 'mp4');
  const token = downloadTokens.register({
    mode: 'mux',
    videoUrl: opts.videoUrl,
    audioUrl: opts.audioUrl,
    headers: sanitizeHeaderMap(opts.headers),
    filename,
    mimeType: 'video/mp4',
    transcodeAudio: opts.transcodeAudio,
  });

  return {
    id: opts.id,
    label: opts.label,
    quality: opts.quality,
    ext: 'mp4',
    hasAudio: true,
    isAudioOnly: false,
    isMuxed: true,
    sizeBytes: opts.sizeBytes ?? null,
    filename,
    downloadUrl: `/api/download?token=${encodeURIComponent(token)}`,
    previewable: false,
  };
}

function registerHlsFormat(opts: {
  id: string;
  label: string;
  quality: string;
  hlsUrl: string;
  headers?: Record<string, string>;
  title: string;
  sizeBytes?: number | null;
}): MediaFormatOption {
  const filename = buildSafeFilename(opts.title, 'mp4');
  const token = downloadTokens.register({
    mode: 'hls',
    hlsUrl: opts.hlsUrl,
    headers: sanitizeHeaderMap(opts.headers),
    filename,
    mimeType: 'video/mp4',
  });

  return {
    id: opts.id,
    label: opts.label,
    quality: opts.quality,
    ext: 'mp4',
    hasAudio: true,
    isAudioOnly: false,
    isMuxed: true,
    sizeBytes: opts.sizeBytes ?? null,
    filename,
    downloadUrl: `/api/download?token=${encodeURIComponent(token)}`,
    previewable: false,
  };
}

function pickPreviewUrl(formats: MediaFormatOption[]): string | null {
  const progressiveWithAudio = formats.find(
    (f) => f.previewable && f.hasAudio && !f.isMuxed,
  );
  if (progressiveWithAudio) {
    return `${progressiveWithAudio.downloadUrl}&inline=1`;
  }
  const anyDirectVideo = formats.find((f) => f.previewable && !f.isMuxed);
  if (anyDirectVideo) {
    return `${anyDirectVideo.downloadUrl}&inline=1`;
  }
  return null;
}

async function headOk(url: string): Promise<boolean> {
  try {
    const { response } = await safeFetch(url, { method: 'HEAD' }, 4_500, 3);
    await response.body?.cancel().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const { response } = await safeFetch(
    url,
    {
      method: 'GET',
      headers: { Accept: 'application/json', ...headers },
    },
    10_000,
    5,
  );
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return JSON.parse(text);
}

/* ===========================
 * 1. Direct Video File URL
 * =========================== */
async function tryExtractDirectVideo(url: string): Promise<ResolvedMedia | null> {
  const parsed = new URL(url);
  const pathname = parsed.pathname.toLowerCase();
  const extMatch = pathname.match(/\.(mp4|webm|mov|m4v)$/);

  let mimeType = '';
  let contentLength: number | null = null;

  try {
    const { response } = await safeFetch(url, { method: 'HEAD' }, 6_000, 4);
    mimeType = (response.headers.get('content-type') || '').toLowerCase();
    const len = Number(response.headers.get('content-length'));
    if (Number.isFinite(len) && len > 0) contentLength = len;
    await response.body?.cancel().catch(() => {});
  } catch {
    if (!extMatch) return null;
  }

  const isVideoMime = mimeType.startsWith('video/');
  if (!isVideoMime && !extMatch) {
    return null;
  }

  const ext = extMatch?.[1] || (mimeType.includes('webm') ? 'webm' : 'mp4');
  const rawName = decodeURIComponent(
    parsed.pathname.split('/').pop() || 'direct_video',
  ).replace(/\.[a-z0-9]+$/i, '');
  const title = rawName || 'Direct Video';

  const fmt = registerDirectFormat({
    id: 'direct',
    label: `Original ${ext.toUpperCase()}`,
    quality: 'Original',
    ext,
    hasAudio: true,
    isAudioOnly: false,
    sizeBytes: contentLength,
    url,
    title,
  });

  return {
    platform: 'direct',
    platformLabel: parsed.hostname.replace(/^www\./, ''),
    title,
    uploader: null,
    thumbnailUrl: null,
    duration: null,
    resolvedPostUrl: url,
    defaultFormatId: fmt.id,
    previewUrl: pickPreviewUrl([fmt]),
    formats: [fmt],
    note: null,
  };
}

/* ===========================
 * 2. X (Twitter) via FxTwitter
 * =========================== */
interface FxTwitterVariant {
  content_type?: string;
  url?: string;
  bitrate?: number;
}

interface FxTwitterVideo {
  url?: string;
  thumbnail_url?: string;
  duration?: number;
  width?: number;
  height?: number;
  variants?: FxTwitterVariant[];
}

interface FxTwitterResponse {
  tweet?: {
    text?: string;
    author?: { name?: string; screen_name?: string };
    media?: {
      videos?: FxTwitterVideo[];
    };
  };
}

async function extractFromX(url: string): Promise<ResolvedMedia> {
  const idMatch = url.match(/\/status(?:es)?\/(\d{5,25})/);
  const id = idMatch?.[1];
  if (!id) {
    throw new UserInputError('Could not find X post ID', 400);
  }

  const data = (await fetchJson(`https://api.fxtwitter.com/status/${id}`, {
    'User-Agent': 'ShareSaveWeb/1.0',
  })) as FxTwitterResponse;

  const tweet = data?.tweet;
  const videos = tweet?.media?.videos;
  if (!tweet || !Array.isArray(videos) || videos.length === 0) {
    throw new UserInputError('No video found in this X post', 404);
  }

  const first = videos[0];
  const rawText = (tweet.text || `x_video_${id}`)
    .replace(/https?:\/\/t\.co\/\S+/g, '')
    .trim();
  const title = rawText || `x_video_${id}`;

  const mp4Variants = (first.variants || [])
    .filter(
      (v) =>
        typeof v.url === 'string' &&
        v.url.startsWith('https://') &&
        (v.content_type === 'video/mp4' || v.url.includes('.mp4')),
    )
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

  const seenUrls = new Set<string>();
  const formats: MediaFormatOption[] = [];

  for (let i = 0; i < mp4Variants.length && formats.length < 4; i++) {
    const v = mp4Variants[i];
    if (!v.url || seenUrls.has(v.url)) continue;
    await assertPublicUrl(v.url);
    seenUrls.add(v.url);

    const resMatch = v.url.match(/\/(\d{3,4})x(\d{3,4})\//);
    const quality = resMatch
      ? `${Math.min(Number(resMatch[1]), Number(resMatch[2]))}p`
      : i === 0
        ? 'HD'
        : `MP4 #${i + 1}`;
    const kbps = v.bitrate ? `${Math.round(v.bitrate / 1000)} kbps` : '';

    formats.push(
      registerDirectFormat({
        id: `x_${i}`,
        label: kbps ? `${quality} MP4 (${kbps})` : `${quality} MP4`,
        quality,
        ext: 'mp4',
        hasAudio: true,
        isAudioOnly: false,
        url: v.url,
        title,
      }),
    );
  }

  if (formats.length === 0 && first.url && first.url.startsWith('https://')) {
    await assertPublicUrl(first.url);
    formats.push(
      registerDirectFormat({
        id: 'x_0',
        label: 'HD MP4',
        quality: 'HD',
        ext: 'mp4',
        hasAudio: true,
        isAudioOnly: false,
        url: first.url,
        title,
      }),
    );
  }

  if (formats.length === 0) {
    throw new UserInputError('No downloadable MP4 stream found', 404);
  }

  const uploader = tweet.author?.screen_name
    ? `@${tweet.author.screen_name}`
    : tweet.author?.name || null;

  return {
    platform: 'x',
    platformLabel: 'X (Twitter)',
    title,
    uploader,
    thumbnailUrl: typeof first.thumbnail_url === 'string' ? first.thumbnail_url : null,
    duration: typeof first.duration === 'number' ? first.duration : null,
    resolvedPostUrl: url,
    defaultFormatId: formats[0].id,
    previewUrl: pickPreviewUrl(formats),
    formats,
    note: null,
  };
}

/* ===========================
 * 3. Reddit via JSON + Arctic Shift + FFmpeg Mux
 * =========================== */
interface RedditVideo {
  fallback_url?: string;
  is_gif?: boolean;
  duration?: number;
  height?: number;
}

interface RedditPostData {
  title?: string;
  author?: string;
  subreddit_name_prefixed?: string;
  thumbnail?: string;
  secure_media?: { reddit_video?: RedditVideo };
  media?: { reddit_video?: RedditVideo };
  preview?: {
    reddit_video_preview?: RedditVideo;
    images?: Array<{ source?: { url?: string } }>;
  };
  crosspost_parent_list?: RedditPostData[];
}

async function fetchRedditPost(postId: string): Promise<RedditPostData | null> {
  try {
    const raw = await fetchJson(
      `https://www.reddit.com/comments/${postId}.json?raw_json=1`,
      { 'User-Agent': 'ShareSaveWeb/1.0' },
    );
    if (Array.isArray(raw)) {
      const post = (raw[0] as { data?: { children?: Array<{ data?: RedditPostData }> } })
        ?.data?.children?.[0]?.data;
      if (post) return post;
    }
  } catch {
    // Fall through to Arctic Shift mirror
  }

  try {
    const raw = (await fetchJson(
      `https://arctic-shift.photon-reddit.com/api/posts/ids?ids=t3_${postId}`,
      { 'User-Agent': 'ShareSaveWeb/1.0' },
    )) as { data?: RedditPostData[] };
    return raw?.data?.[0] || null;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function extractMetaTag(html: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re1 = new RegExp(
    `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
    'i',
  );
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
    'i',
  );
  const match = html.match(re1) || html.match(re2);
  return match?.[1] ? decodeHtmlEntities(match[1].trim()) : null;
}

async function probeVRedditStreams(
  baseUrl: string,
  preferCmaf: boolean,
  isGif: boolean,
  fallbackUrl?: string,
  fallbackHeight?: number,
): Promise<{ videos: Array<{ height: number; url: string }>; audioUrl: string | null }> {
  const prefixes = preferCmaf ? ['CMAF', 'DASH'] : ['DASH', 'CMAF'];
  const heights = [1080, 720, 480, 360];

  const videoChecks: Array<{ height: number; url: string; priority: number }> = [];
  let priority = 0;
  for (const h of heights) {
    for (const prefix of prefixes) {
      videoChecks.push({ height: h, url: `${baseUrl}/${prefix}_${h}.mp4`, priority: priority++ });
    }
  }

  const audioCandidates = isGif
    ? []
    : [
        `${baseUrl}/${prefixes[0]}_AUDIO_128.mp4`,
        `${baseUrl}/${prefixes[0]}_AUDIO_64.mp4`,
        `${baseUrl}/${prefixes[1]}_AUDIO_128.mp4`,
        `${baseUrl}/${prefixes[1]}_AUDIO_64.mp4`,
        `${baseUrl}/DASH_audio.mp4`,
      ];

  const [videoResults, audioResults] = await Promise.all([
    Promise.all(videoChecks.map(async (c) => ({ ...c, ok: await headOk(c.url) }))),
    Promise.all(audioCandidates.map(async (u) => ({ url: u, ok: await headOk(u) }))),
  ]);

  const byHeight = new Map<number, string>();
  for (const r of videoResults.sort((a, b) => a.priority - b.priority)) {
    if (r.ok && !byHeight.has(r.height)) {
      byHeight.set(r.height, r.url);
    }
  }

  const videos = Array.from(byHeight.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([height, url]) => ({ height, url }));

  if (videos.length === 0 && fallbackUrl) {
    videos.push({ height: fallbackHeight || 720, url: fallbackUrl });
  }

  const audioUrl = audioResults.find((a) => a.ok)?.url || null;
  return { videos, audioUrl };
}

async function buildRedditResolvedMedia(opts: {
  title: string;
  uploader: string | null;
  thumbnailUrl: string | null;
  duration: number | null;
  resolvedPostUrl: string;
  videos: Array<{ height: number; url: string }>;
  audioUrl: string | null;
}): Promise<ResolvedMedia> {
  const hasFfmpeg = await isFfmpegAvailable();
  const formats: MediaFormatOption[] = [];

  for (const v of opts.videos.slice(0, 3)) {
    await assertPublicUrl(v.url);
    const quality = v.height ? `${v.height}p` : 'HD';

    if (opts.audioUrl && hasFfmpeg) {
      await assertPublicUrl(opts.audioUrl);
      formats.push(
        registerMuxedFormat({
          id: `reddit_mux_${v.height}`,
          label: `${quality} MP4 (Video + Audio)`,
          quality,
          videoUrl: v.url,
          audioUrl: opts.audioUrl,
          title: opts.title,
        }),
      );
    } else if (opts.audioUrl && OPTIONAL_MUX_SERVER.startsWith('https://')) {
      const filename = buildSafeFilename(opts.title, 'mp4');
      formats.push({
        id: `reddit_ext_mux_${v.height}`,
        label: `${quality} MP4 (Video + Audio)`,
        quality,
        ext: 'mp4',
        hasAudio: true,
        isAudioOnly: false,
        isMuxed: true,
        sizeBytes: null,
        filename,
        downloadUrl: `${OPTIONAL_MUX_SERVER}/api/download?url=${encodeURIComponent(v.url)}&audioUrl=${encodeURIComponent(opts.audioUrl)}&filename=${encodeURIComponent(filename)}`,
        previewable: false,
      });
    }
  }

  const primaryVideo = opts.videos[0];
  await assertPublicUrl(primaryVideo.url);
  const primaryQuality = primaryVideo.height ? `${primaryVideo.height}p` : 'HD';
  const videoOnlyFormat = registerDirectFormat({
    id: 'reddit_video',
    label: opts.audioUrl ? `${primaryQuality} MP4 (Video only)` : `${primaryQuality} MP4`,
    quality: primaryQuality,
    ext: 'mp4',
    hasAudio: !opts.audioUrl,
    isAudioOnly: false,
    url: primaryVideo.url,
    title: opts.title,
  });
  formats.push(videoOnlyFormat);

  if (opts.audioUrl) {
    await assertPublicUrl(opts.audioUrl);
    formats.push(
      registerDirectFormat({
        id: 'reddit_audio',
        label: 'Audio Track (MP4)',
        quality: 'Audio',
        ext: 'mp4',
        hasAudio: true,
        isAudioOnly: true,
        url: opts.audioUrl,
        title: opts.title,
        suffix: '_audio',
      }),
    );
  }

  return {
    platform: 'reddit',
    platformLabel: 'Reddit',
    title: opts.title,
    uploader: opts.uploader,
    thumbnailUrl: opts.thumbnailUrl,
    duration: opts.duration,
    resolvedPostUrl: opts.resolvedPostUrl,
    defaultFormatId: formats[0].id,
    previewUrl: `${videoOnlyFormat.downloadUrl}&inline=1`,
    formats,
    note:
      opts.audioUrl && hasFfmpeg
        ? 'Reddit video and audio are merged automatically into a single MP4 on download.'
        : null,
  };
}

async function extractRedditViaVxReddit(url: string): Promise<ResolvedMedia | null> {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const vxPath =
    host === 'redd.it'
      ? `/comments/${parsed.pathname.replace(/^\/+|\/+$/g, '')}`
      : parsed.pathname;

  if (!vxPath || vxPath === '/') return null;

  const vxUrl = `https://vxreddit.com${vxPath}`;
  const { response } = await safeFetch(
    vxUrl,
    {
      method: 'GET',
      headers: {
        'User-Agent': 'Discordbot/2.0 (+https://discordapp.com)',
        Accept: 'text/html',
      },
    },
    10_000,
    5,
  );

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return null;
  }

  const html = await response.text();
  const ogUrl = extractMetaTag(html, 'og:url') || url;
  const ogTitle = extractMetaTag(html, 'og:title');
  const ogImage = extractMetaTag(html, 'og:image');
  const ogVideo =
    extractMetaTag(html, 'og:video:secure_url') ||
    extractMetaTag(html, 'og:video') ||
    extractMetaTag(html, 'twitter:player:stream');

  let vReddBase: string | null = null;
  let preferCmaf = true;
  if (ogVideo) {
    let decoded = ogVideo;
    try {
      decoded = decodeURIComponent(ogVideo);
    } catch {
      decoded = ogVideo;
    }
    const baseMatch = decoded.match(/(https:\/\/v\.redd\.it\/[a-zA-Z0-9_-]+)/);
    if (baseMatch?.[1]) {
      vReddBase = baseMatch[1];
      preferCmaf = !decoded.includes('DASH_');
    }
  }

  // If vxreddit gave us a canonical /comments/<id> without a v.redd.it video, try Reddit post JSON
  if (!vReddBase) {
    const postId = ogUrl.match(/\/comments\/([a-zA-Z0-9]+)/)?.[1];
    if (postId) {
      const post = await fetchRedditPost(postId);
      if (post) {
        return await extractRedditFromPostData(post, postId, ogUrl);
      }
    }
    return null;
  }

  const { videos, audioUrl } = await probeVRedditStreams(vReddBase, preferCmaf, false);
  if (videos.length === 0) return null;

  const subMatch = parsed.pathname.match(/^\/(r\/[^/]+)/i);
  const title = (ogTitle || 'reddit_video').trim() || 'reddit_video';
  const safeThumb = ogImage && /^https?:\/\//i.test(ogImage) ? ogImage : null;

  return buildRedditResolvedMedia({
    title,
    uploader: subMatch?.[1] || null,
    thumbnailUrl: safeThumb,
    duration: null,
    resolvedPostUrl: /^https?:\/\//i.test(ogUrl) ? ogUrl : url,
    videos,
    audioUrl,
  });
}

async function extractRedditFromPostData(
  post: RedditPostData,
  postId: string,
  url: string,
): Promise<ResolvedMedia> {
  const sourcePost =
    post.secure_media?.reddit_video || post.media?.reddit_video
      ? post
      : post.crosspost_parent_list?.[0] || post;

  const video =
    sourcePost.secure_media?.reddit_video ||
    sourcePost.media?.reddit_video ||
    sourcePost.preview?.reddit_video_preview;

  if (!video) {
    throw new UserInputError('This Reddit post has no native video', 404);
  }

  const fallbackUrl = (video.fallback_url || '').replace(/&amp;/g, '&');
  if (!fallbackUrl) {
    throw new UserInputError('No Reddit video stream found', 404);
  }
  await assertPublicUrl(fallbackUrl);

  const baseMatch = fallbackUrl.match(/^(https:\/\/v\.redd\.it\/[a-zA-Z0-9_-]+)/);
  const baseUrl = baseMatch?.[1] || null;
  const preferCmaf = fallbackUrl.includes('CMAF_');

  const probed = baseUrl
    ? await probeVRedditStreams(
        baseUrl,
        preferCmaf,
        Boolean(video.is_gif),
        fallbackUrl,
        video.height,
      )
    : { videos: [{ height: video.height || 720, url: fallbackUrl }], audioUrl: null };

  const title = (post.title || `reddit_video_${postId}`).trim() || `reddit_video_${postId}`;
  const previewImage = sourcePost.preview?.images?.[0]?.source?.url?.replace(/&amp;/g, '&');
  const thumbnailUrl =
    previewImage && previewImage.startsWith('https://')
      ? previewImage
      : post.thumbnail && post.thumbnail.startsWith('https://')
        ? post.thumbnail
        : null;

  const uploader =
    [post.subreddit_name_prefixed, post.author ? `u/${post.author}` : null]
      .filter(Boolean)
      .join(' · ') || null;

  return buildRedditResolvedMedia({
    title,
    uploader,
    thumbnailUrl,
    duration: typeof video.duration === 'number' ? video.duration : null,
    resolvedPostUrl: url,
    videos: probed.videos,
    audioUrl: probed.audioUrl,
  });
}

async function extractFromReddit(url: string): Promise<ResolvedMedia> {
  const postIdMatch = url.match(/\/comments\/([a-zA-Z0-9]+)/);
  const postId = postIdMatch?.[1];

  if (postId) {
    const post = await fetchRedditPost(postId);
    if (post) {
      return await extractRedditFromPostData(post, postId, url);
    }
  }

  // Fallback for /s/ mobile share links, redd.it short links, or Reddit 403 on cloud IPs
  const viaVx = await extractRedditViaVxReddit(url);
  if (viaVx) {
    return viaVx;
  }

  throw new UserInputError(
    postId
      ? 'This Reddit post has no native downloadable video or could not be loaded'
      : 'Could not resolve this Reddit share link to a native video post',
    404,
  );
}

/* ===========================
 * 4. Streamable Native API
 * =========================== */
async function extractFromStreamable(url: string): Promise<ResolvedMedia | null> {
  const match = url.match(/streamable\.com\/(?:e\/|o\/)?([a-zA-Z0-9]+)/i);
  const code = match?.[1];
  if (!code) return null;

  try {
    const data = (await fetchJson(`https://api.streamable.com/videos/${code}`)) as {
      title?: string;
      thumbnail_url?: string;
      files?: Record<
        string,
        { url?: string; width?: number; height?: number; size?: number; duration?: number }
      >;
    };

    const files = data?.files;
    if (!files) return null;

    const title = (data.title || `streamable_${code}`).trim() || `streamable_${code}`;
    const formats: MediaFormatOption[] = [];
    let duration: number | null = null;

    for (const key of ['mp4', 'mp4-mobile']) {
      const f = files[key];
      if (!f?.url) continue;
      const fileUrl = f.url.startsWith('//') ? `https:${f.url}` : f.url;
      await assertPublicUrl(fileUrl);
      if (typeof f.duration === 'number' && duration === null) duration = f.duration;
      const quality = f.height ? `${f.height}p` : key === 'mp4' ? 'HD' : 'SD';
      formats.push(
        registerDirectFormat({
          id: `streamable_${key}`,
          label: `${quality} MP4`,
          quality,
          ext: 'mp4',
          hasAudio: true,
          isAudioOnly: false,
          sizeBytes: typeof f.size === 'number' ? f.size : null,
          url: fileUrl,
          title,
        }),
      );
    }

    if (formats.length === 0) return null;

    const thumb = data.thumbnail_url
      ? data.thumbnail_url.startsWith('//')
        ? `https:${data.thumbnail_url}`
        : data.thumbnail_url
      : null;

    return {
      platform: 'streamable',
      platformLabel: 'Streamable',
      title,
      uploader: null,
      thumbnailUrl: thumb,
      duration,
      resolvedPostUrl: url,
      defaultFormatId: formats[0].id,
      previewUrl: pickPreviewUrl(formats),
      formats,
      note: null,
    };
  } catch {
    return null;
  }
}

/* ===========================
 * 5. Vimeo Player Config Native Fast Path
 * =========================== */
interface VimeoProgressiveStream {
  url?: string;
  quality?: string;
  height?: number;
  width?: number;
  mime?: string;
}

interface VimeoHlsCdn {
  url?: string;
}

interface VimeoConfig {
  video?: {
    title?: string;
    duration?: number;
    thumbs?: Record<string, string>;
    owner?: { name?: string };
  };
  request?: {
    files?: {
      progressive?: VimeoProgressiveStream[];
      hls?: {
        default_cdn?: string;
        cdns?: Record<string, VimeoHlsCdn>;
      };
    };
  };
}

async function extractFromVimeoFast(url: string): Promise<ResolvedMedia | null> {
  const match = url.match(/vimeo\.com\/(?:video\/|channels\/[^/]+\/|groups\/[^/]+\/videos\/)?(\d{5,15})/i);
  const videoId = match?.[1];
  if (!videoId) return null;

  try {
    const cfg = (await fetchJson(`https://player.vimeo.com/video/${videoId}/config`, {
      Referer: 'https://vimeo.com/',
    })) as VimeoConfig;

    const title = (cfg.video?.title || `vimeo_${videoId}`).trim() || `vimeo_${videoId}`;
    const formats: MediaFormatOption[] = [];

    const progressive = (cfg.request?.files?.progressive || [])
      .filter((p) => typeof p.url === 'string' && p.url.startsWith('https://'))
      .sort((a, b) => (b.height || 0) - (a.height || 0));

    for (let i = 0; i < progressive.length && formats.length < 5; i++) {
      const p = progressive[i];
      if (!p.url) continue;
      await assertPublicUrl(p.url);
      const quality = p.quality || (p.height ? `${p.height}p` : 'HD');
      formats.push(
        registerDirectFormat({
          id: `vimeo_${i}`,
          label: `${quality} MP4`,
          quality,
          ext: 'mp4',
          hasAudio: true,
          isAudioOnly: false,
          url: p.url,
          headers: { Referer: 'https://vimeo.com/' },
          title,
        }),
      );
    }

    // Many Vimeo videos serve adaptive HLS streams without legacy progressive links
    if (formats.length === 0 && (await isFfmpegAvailable())) {
      const hls = cfg.request?.files?.hls;
      const defaultCdn = hls?.default_cdn;
      const cdns = hls?.cdns || {};
      const hlsUrl =
        (defaultCdn && cdns[defaultCdn]?.url) ||
        Object.values(cdns).find((c) => typeof c.url === 'string' && c.url.startsWith('https://'))
          ?.url;

      if (hlsUrl && hlsUrl.startsWith('https://')) {
        await assertPublicUrl(hlsUrl);
        formats.push(
          registerHlsFormat({
            id: 'vimeo_hls_best',
            label: 'Best Quality MP4 (HLS Stream)',
            quality: 'HD',
            hlsUrl,
            headers: { Referer: 'https://player.vimeo.com/' },
            title,
          }),
        );
      }
    }

    if (formats.length === 0) return null;

    const thumbs = cfg.video?.thumbs;
    const thumbnailUrl = thumbs ? thumbs['1280'] || thumbs['960'] || thumbs['640'] || thumbs.base || null : null;

    return {
      platform: 'vimeo',
      platformLabel: 'Vimeo',
      title,
      uploader: cfg.video?.owner?.name || null,
      thumbnailUrl,
      duration: typeof cfg.video?.duration === 'number' ? cfg.video.duration : null,
      resolvedPostUrl: url,
      defaultFormatId: formats[0].id,
      previewUrl: pickPreviewUrl(formats),
      formats,
      note: formats[0].isMuxed
        ? 'Vimeo adaptive stream is remuxed automatically into an MP4 file on download.'
        : null,
    };
  } catch {
    return null;
  }
}

/* ===========================
 * 6. Universal yt-dlp Extractor (YouTube, Vimeo, Facebook, TikTok, Instagram, Twitch, Dailymotion, 1000+ sites)
 * =========================== */
const PLATFORM_LABELS: Record<string, string> = {
  youtube: 'YouTube',
  vimeo: 'Vimeo',
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  twitter: 'X (Twitter)',
  reddit: 'Reddit',
  dailymotion: 'Dailymotion',
  twitch: 'Twitch',
  streamable: 'Streamable',
  rumble: 'Rumble',
  bilibili: 'Bilibili',
  loom: 'Loom',
  soundcloud: 'SoundCloud',
  pinterest: 'Pinterest',
  linkedin: 'LinkedIn',
  vk: 'VK',
};

function formatPlatformLabel(info: YtDlpInfo, url: string): { platform: string; label: string } {
  const key = (info.extractor_key || info.extractor || '').toLowerCase();
  for (const [prefix, label] of Object.entries(PLATFORM_LABELS)) {
    if (key.includes(prefix)) {
      return { platform: prefix, label };
    }
  }
  if (info.extractor_key && info.extractor_key.toLowerCase() !== 'generic') {
    return { platform: key || 'video', label: info.extractor_key };
  }
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return { platform: host, label: host };
  } catch {
    return { platform: 'video', label: 'Web Video' };
  }
}

function isDirectHttpProtocol(proto?: string): boolean {
  if (!proto) return true;
  return proto === 'https' || proto === 'http';
}

function isHlsProtocol(proto?: string): boolean {
  if (!proto) return false;
  return proto === 'm3u8' || proto === 'm3u8_native';
}

async function extractViaYtDlp(url: string): Promise<ResolvedMedia> {
  const info = await runYtDlpMetadata(url);
  const title = (info.title || info.fulltitle || 'video').trim() || 'video';
  const { platform, label: platformLabel } = formatPlatformLabel(info, url);
  const hasFfmpeg = await isFfmpegAvailable();
  const baseHeaders = sanitizeHeaderMap(info.http_headers);

  const rawFormats = Array.isArray(info.formats) ? info.formats : [];
  const formats: MediaFormatOption[] = [];

  // 1) Progressive formats (both video + audio over direct HTTP/HTTPS)
  const progressive = rawFormats
    .filter(
      (f): f is YtDlpFormat & { url: string } =>
        Boolean(f.url) &&
        isDirectHttpProtocol(f.protocol) &&
        Boolean(f.vcodec && f.vcodec !== 'none') &&
        Boolean(f.acodec && f.acodec !== 'none') &&
        (f.ext === 'mp4' || f.ext === 'webm' || f.ext === 'mov'),
    )
    .sort((a, b) => {
      const hDiff = (b.height || 0) - (a.height || 0);
      if (hDiff !== 0) return hDiff;
      const mp4Diff = (b.ext === 'mp4' ? 1 : 0) - (a.ext === 'mp4' ? 1 : 0);
      if (mp4Diff !== 0) return mp4Diff;
      return (b.tbr || 0) - (a.tbr || 0);
    });

  // 2) Best separate audio stream (prefer m4a/aac for lossless copy into MP4)
  const audioStreams = rawFormats
    .filter(
      (f): f is YtDlpFormat & { url: string } =>
        Boolean(f.url) &&
        isDirectHttpProtocol(f.protocol) &&
        (!f.vcodec || f.vcodec === 'none') &&
        Boolean(f.acodec && f.acodec !== 'none'),
    )
    .sort((a, b) => {
      const m4aDiff = (b.ext === 'm4a' ? 1 : 0) - (a.ext === 'm4a' ? 1 : 0);
      if (m4aDiff !== 0) return m4aDiff;
      return (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0);
    });

  const bestAudio = audioStreams[0] || null;
  const bestM4aAudio = audioStreams.find((a) => a.ext === 'm4a') || bestAudio;

  // 3) High-res video-only MP4/H264 streams (can be merged live with FFmpeg!)
  const videoOnlyStreams = rawFormats
    .filter(
      (f): f is YtDlpFormat & { url: string } =>
        Boolean(f.url) &&
        isDirectHttpProtocol(f.protocol) &&
        Boolean(f.vcodec && f.vcodec !== 'none') &&
        (!f.acodec || f.acodec === 'none') &&
        (f.ext === 'mp4' || f.ext === 'webm'),
    )
    .sort((a, b) => {
      const hDiff = (b.height || 0) - (a.height || 0);
      if (hDiff !== 0) return hDiff;
      const h264A = a.vcodec?.startsWith('avc1') ? 1 : 0;
      const h264B = b.vcodec?.startsWith('avc1') ? 1 : 0;
      if (h264B !== h264A) return h264B - h264A;
      return (b.tbr || 0) - (a.tbr || 0);
    });

  const seenHeights = new Set<number>();

  // Offer top merged HD streams (e.g. 1080p, 720p) when FFmpeg + audio are available
  if (hasFfmpeg && bestM4aAudio && videoOnlyStreams.length > 0) {
    await assertPublicUrl(bestM4aAudio.url);
    const maxProgHeight = progressive[0]?.height || 0;

    for (const v of videoOnlyStreams) {
      const h = v.height || 0;
      if (h < 480 || h > 2160) continue;
      if (h <= maxProgHeight) continue; // Progressive already covers this resolution
      if (seenHeights.has(h)) continue;
      if (v.ext !== 'mp4') continue; // Prefer MP4 video tracks for fast -c:v copy muxing

      await assertPublicUrl(v.url);
      seenHeights.add(h);

      const estSize =
        v.filesize || v.filesize_approx
          ? (v.filesize || v.filesize_approx || 0) +
            (bestM4aAudio.filesize || bestM4aAudio.filesize_approx || 0)
          : null;

      formats.push(
        registerMuxedFormat({
          id: `mux_${v.format_id || h}`,
          label: `${h}p HD MP4 (Video + Audio)`,
          quality: `${h}p`,
          videoUrl: v.url,
          audioUrl: bestM4aAudio.url,
          headers: { ...baseHeaders, ...(v.http_headers || {}) },
          title,
          sizeBytes: estSize,
          transcodeAudio: bestM4aAudio.ext !== 'm4a',
        }),
      );

      if (formats.length >= 3) break;
    }
  }

  // Add progressive formats (deduplicated by height)
  for (const p of progressive) {
    const h = p.height || 0;
    if (h > 0 && seenHeights.has(h)) continue;
    await assertPublicUrl(p.url);
    if (h > 0) seenHeights.add(h);

    const quality = h > 0 ? `${h}p` : 'HD';
    const ext = p.ext === 'webm' ? 'webm' : p.ext === 'mov' ? 'mov' : 'mp4';
    formats.push(
      registerDirectFormat({
        id: `prog_${p.format_id || formats.length}`,
        label: `${quality} ${ext.toUpperCase()}`,
        quality,
        ext,
        hasAudio: true,
        isAudioOnly: false,
        sizeBytes: p.filesize || p.filesize_approx || null,
        url: p.url,
        headers: { ...baseHeaders, ...(p.http_headers || {}) },
        title,
      }),
    );

    if (formats.length >= 5) break;
  }

  // Fallback to HLS streams if no direct/muxed video found (common on Dailymotion, Vimeo, Twitch)
  if (formats.length === 0 && hasFfmpeg) {
    const hlsStreams = rawFormats
      .filter(
        (f): f is YtDlpFormat & { url: string } =>
          Boolean(f.url) && isHlsProtocol(f.protocol) && (!f.vcodec || f.vcodec !== 'none'),
      )
      .sort((a, b) => (b.height || 0) - (a.height || 0));

    const seenHlsHeights = new Set<number>();
    for (const hls of hlsStreams) {
      const h = hls.height || 0;
      if (h > 0 && seenHlsHeights.has(h)) continue;
      await assertPublicUrl(hls.url);
      if (h > 0) seenHlsHeights.add(h);

      const quality = h > 0 ? `${h}p` : 'HD';
      formats.push(
        registerHlsFormat({
          id: `hls_${hls.format_id || formats.length}`,
          label: `${quality} MP4 (Stream)`,
          quality,
          hlsUrl: hls.url,
          headers: { ...baseHeaders, ...(hls.http_headers || {}) },
          title,
          sizeBytes: hls.filesize || hls.filesize_approx || null,
        }),
      );

      if (formats.length >= 3) break;
    }
  }

  // Fallback to single top-level info.url (for simple extractors)
  if (formats.length === 0 && info.url) {
    await assertPublicUrl(info.url);
    const ext =
      info.ext === 'webm'
        ? 'webm'
        : info.ext === 'm4a'
          ? 'm4a'
          : info.ext === 'mp3'
            ? 'mp3'
            : 'mp4';
    formats.push(
      registerDirectFormat({
        id: 'single_0',
        label: `Best ${ext.toUpperCase()}`,
        quality: 'HD',
        ext,
        hasAudio: true,
        isAudioOnly: ext === 'm4a' || ext === 'mp3',
        url: info.url,
        headers: baseHeaders,
        title,
      }),
    );
  }

  // Add best Audio-Only option when available
  if (bestAudio) {
    await assertPublicUrl(bestAudio.url);
    const ext =
      bestAudio.ext === 'm4a'
        ? 'm4a'
        : bestAudio.ext === 'mp3'
          ? 'mp3'
          : bestAudio.ext === 'webm'
            ? 'webm'
            : 'm4a';
    const kbps = bestAudio.abr ? ` (${Math.round(bestAudio.abr)} kbps)` : '';
    formats.push(
      registerDirectFormat({
        id: `audio_${bestAudio.format_id || 'best'}`,
        label: `Audio Only ${ext.toUpperCase()}${kbps}`,
        quality: 'Audio',
        ext,
        hasAudio: true,
        isAudioOnly: true,
        sizeBytes: bestAudio.filesize || bestAudio.filesize_approx || null,
        url: bestAudio.url,
        headers: { ...baseHeaders, ...(bestAudio.http_headers || {}) },
        title,
        suffix: '_audio',
      }),
    );
  }

  if (formats.length === 0) {
    throw new UserInputError('No downloadable video streams were found for this link', 404);
  }

  // Prefer the best direct progressive MP4 if it is >= 720p, otherwise best top format
  const defaultFmt =
    formats.find((f) => !f.isMuxed && !f.isAudioOnly && parseInt(f.quality, 10) >= 720) ||
    formats[0];

  return {
    platform,
    platformLabel,
    title,
    uploader: info.uploader || info.channel || null,
    thumbnailUrl: typeof info.thumbnail === 'string' && info.thumbnail.startsWith('http') ? info.thumbnail : null,
    duration: typeof info.duration === 'number' ? info.duration : null,
    resolvedPostUrl: info.webpage_url || url,
    defaultFormatId: defaultFmt.id,
    previewUrl: pickPreviewUrl(formats),
    formats,
    note: defaultFmt.isMuxed
      ? 'HD video and audio are merged automatically into MP4 on download.'
      : null,
  };
}

/* ===========================
 * 7. Generic HTML5 / OpenGraph Video Fallback
 * =========================== */
async function tryExtractHtmlVideo(url: string): Promise<ResolvedMedia | null> {
  try {
    const { response, finalUrl } = await safeFetch(
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          'User-Agent': USER_AGENT,
        },
      },
      10_000,
      4,
    );

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!response.ok || !contentType.includes('text/html')) {
      await response.body?.cancel().catch(() => {});
      return null;
    }

    // Read up to 1.5 MB of HTML safely
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    const maxBytes = 1_500_000;
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
    }
    await reader.cancel().catch(() => {});

    const html = Buffer.concat(chunks).toString('utf8');

    const titleMatch =
      html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = (titleMatch?.[1] || 'Web Video').replace(/\s+/g, ' ').trim();

    const thumbMatch = html.match(
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
    );

    const candidateUrls: string[] = [];
    const metaPatterns = [
      /<meta[^>]+property=["']og:video:secure_url["'][^>]+content=["']([^"']+)["']/gi,
      /<meta[^>]+property=["']og:video:url["'][^>]+content=["']([^"']+)["']/gi,
      /<meta[^>]+property=["']og:video["'][^>]+content=["']([^"']+)["']/gi,
      /<meta[^>]+name=["']twitter:player:stream["'][^>]+content=["']([^"']+)["']/gi,
      /<(?:video|source)[^>]+src=["']([^"']+\.(?:mp4|webm|mov)(?:\?[^"']*)?)["']/gi,
    ];

    for (const pattern of metaPatterns) {
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(html)) !== null) {
        if (m[1]) candidateUrls.push(m[1].replace(/&amp;/g, '&'));
      }
    }

    const seen = new Set<string>();
    const formats: MediaFormatOption[] = [];

    for (const rawCandidate of candidateUrls) {
      let resolvedUrl: string;
      try {
        resolvedUrl = new URL(rawCandidate, finalUrl).toString();
      } catch {
        continue;
      }
      if (seen.has(resolvedUrl)) continue;
      seen.add(resolvedUrl);

      try {
        await assertPublicUrl(resolvedUrl);
        const { response: headRes } = await safeFetch(
          resolvedUrl,
          { method: 'HEAD', headers: { Referer: finalUrl } },
          5_000,
          3,
        );
        const ct = (headRes.headers.get('content-type') || '').toLowerCase();
        const size = Number(headRes.headers.get('content-length'));
        await headRes.body?.cancel().catch(() => {});

        if (!headRes.ok || (!ct.startsWith('video/') && !/\.(mp4|webm|mov)(\?|$)/i.test(resolvedUrl))) {
          continue;
        }

        const ext = ct.includes('webm') || resolvedUrl.includes('.webm') ? 'webm' : 'mp4';
        formats.push(
          registerDirectFormat({
            id: `html_${formats.length}`,
            label: `Video ${ext.toUpperCase()}`,
            quality: 'HD',
            ext,
            hasAudio: true,
            isAudioOnly: false,
            sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
            url: resolvedUrl,
            headers: { Referer: finalUrl },
            title,
          }),
        );
        if (formats.length >= 3) break;
      } catch {
        // Ignore invalid or unreachable candidates
      }
    }

    if (formats.length === 0) return null;

    let safeThumb: string | null = null;
    if (thumbMatch?.[1]) {
      try {
        const parsedThumb = new URL(thumbMatch[1], finalUrl);
        if (parsedThumb.protocol === 'https:' || parsedThumb.protocol === 'http:') {
          safeThumb = parsedThumb.toString();
        }
      } catch {
        safeThumb = null;
      }
    }

    const host = new URL(finalUrl).hostname.replace(/^www\./, '');
    return {
      platform: host,
      platformLabel: host,
      title,
      uploader: null,
      thumbnailUrl: safeThumb,
      duration: null,
      resolvedPostUrl: finalUrl,
      defaultFormatId: formats[0].id,
      previewUrl: pickPreviewUrl(formats),
      formats,
      note: null,
    };
  } catch {
    return null;
  }
}

/* ===========================
 * Main Unified Router
 * =========================== */
const SHORTENER_HOSTS = new Set([
  't.co',
  'redd.it',
  'fb.watch',
  'dai.ly',
  'vm.tiktok.com',
  'vt.tiktok.com',
  'bit.ly',
  'tinyurl.com',
]);

async function resolveShortLinkIfNeeded(url: string): Promise<string> {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const needsRedirect = SHORTENER_HOSTS.has(host) || parsed.pathname.includes('/s/');
  if (!needsRedirect) return url;

  try {
    const { response, finalUrl } = await safeFetch(url, { method: 'GET' }, 8_000, 5);
    await response.body?.cancel().catch(() => {});
    return finalUrl;
  } catch {
    return url;
  }
}

export async function extractMedia(rawInput: string): Promise<ResolvedMedia> {
  const match = rawInput.match(/https?:\/\/[^\s"'<>()]+/i);
  const extractedUrl = match?.[0]?.replace(/[.,!?;:]+$/, '');
  if (!extractedUrl) {
    throw new UserInputError('No valid video link found', 400);
  }

  await assertPublicUrl(extractedUrl);
  const finalUrl = await resolveShortLinkIfNeeded(extractedUrl);
  const parsed = await assertPublicUrl(finalUrl);
  const host = parsed.hostname.toLowerCase();

  // 1. Direct video file (.mp4, .webm, .mov, or video/* MIME)
  const direct = await tryExtractDirectVideo(finalUrl);
  if (direct) return direct;

  // 2. Fast native extractors with universal yt-dlp fallback
  if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) {
    try {
      return await extractFromX(finalUrl);
    } catch (err) {
      // Fallback to yt-dlp for edge cases (e.g. Twitter Spaces/live/broadcasts)
      try {
        return await extractViaYtDlp(finalUrl);
      } catch {
        throw err;
      }
    }
  }

  if (
    host === 'reddit.com' ||
    host.endsWith('.reddit.com') ||
    host === 'redd.it' ||
    host === 'vxreddit.com' ||
    host === 'rxddit.com'
  ) {
    try {
      return await extractFromReddit(finalUrl);
    } catch (err) {
      try {
        return await extractViaYtDlp(finalUrl);
      } catch {
        throw err;
      }
    }
  }

  if (host === 'streamable.com' || host.endsWith('.streamable.com')) {
    const streamable = await extractFromStreamable(finalUrl);
    if (streamable) return streamable;
  }

  if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) {
    const vimeo = await extractFromVimeoFast(finalUrl);
    if (vimeo) return vimeo;
  }

  // 3. Universal yt-dlp extractor (YouTube, Vimeo, Facebook, Instagram, TikTok, Dailymotion, Twitch, 1000+ sites)
  try {
    return await extractViaYtDlp(finalUrl);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'UNSUPPORTED_URL') {
      // 4. Generic OpenGraph / HTML5 <video> fallback for independent websites
      const htmlFallback = await tryExtractHtmlVideo(finalUrl);
      if (htmlFallback) return htmlFallback;
      throw new UserInputError(
        'No downloadable video found at this link. Try a YouTube, Vimeo, Facebook, X, Reddit, TikTok, Instagram, or direct video URL.',
        404,
      );
    }
    if (err instanceof UserInputError) throw err;
    throw new UserInputError(msg || 'Could not extract video from this link', 502);
  }
}
