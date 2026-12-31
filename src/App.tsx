import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Download,
  ExternalLink,
  Film,
  Globe,
  Loader2,
  Music,
  RefreshCw,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { HistoryEntry, MediaFormatOption, ResolvedMedia } from './types';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';

const HISTORY_STORAGE_KEY = 'sharesave_recent_v2';
const AUTO_DOWNLOAD_KEY = 'sharesave_auto_download_v1';
const MAX_HISTORY = 10;

const SUPPORTED_SITES = [
  'YouTube',
  'Vimeo',
  'Facebook',
  'X (Twitter)',
  'Reddit',
  'TikTok',
  'Instagram',
  'Twitch',
  'Dailymotion',
  'Streamable',
  'Direct MP4',
];

function ShareSaveLogo({ className = 'w-11 h-11' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect width="512" height="512" rx="112" fill="#151921" />
      <rect
        x="8"
        y="8"
        width="496"
        height="496"
        rx="104"
        stroke="#272D3B"
        strokeWidth="16"
      />
      <path
        d="M256 128V304M180 232L256 310L332 232"
        stroke="#E84A27"
        strokeWidth="40"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M140 312V368C140 384 154 398 170 398H342C358 398 372 384 372 368V312"
        stroke="#F8FAFC"
        strokeWidth="36"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  return url.startsWith('https://') || url.startsWith('http://');
}

function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadAutoDownload(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_DOWNLOAD_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

function formatDuration(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.round(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatSize(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 10) return `${mb.toFixed(0)} MB`;
  return `${mb.toFixed(1)} MB`;
}

function triggerFileDownload(downloadUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

interface ToastState {
  id: number;
  kind: 'info' | 'success' | 'error';
  message: string;
}

export default function App() {
  const [inputUrl, setInputUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolved, setResolved] = useState<ResolvedMedia | null>(null);
  const [selectedFormatId, setSelectedFormatId] = useState<string>('');
  const [autoDownload, setAutoDownload] = useState<boolean>(loadAutoDownload);
  const [history, setHistory] = useState<HistoryEntry[]>(loadHistory);
  const [toast, setToast] = useState<ToastState | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const didHandleQueryRef = useRef(false);

  const showToast = useCallback((kind: ToastState['kind'], message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ id: Date.now(), kind, message });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history));
    } catch {
      // Ignore storage quota errors
    }
  }, [history]);

  useEffect(() => {
    try {
      localStorage.setItem(AUTO_DOWNLOAD_KEY, String(autoDownload));
    } catch {
      // Ignore storage quota errors
    }
  }, [autoDownload]);

  const extractVideo = useCallback(
    async (rawInput: string, forceDownload?: boolean) => {
      const trimmed = rawInput.trim();
      if (!trimmed) {
        setError('Paste a video link first');
        showToast('error', 'Paste a video link first');
        inputRef.current?.focus();
        return;
      }

      setLoading(true);
      setError(null);
      showToast('info', 'ShareSave: Resolving video streams...');

      try {
        const res = await fetch('/api/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input: trimmed }),
        });

        const payload = (await res.json()) as ResolvedMedia & { error?: string };
        if (!res.ok) {
          throw new Error(payload.error || 'Could not find a video in this link');
        }

        const defaultFormat =
          payload.formats.find((f) => f.id === payload.defaultFormatId) || payload.formats[0];

        setResolved(payload);
        setSelectedFormatId(defaultFormat?.id || '');
        setInputUrl('');

        const shouldDownloadNow = forceDownload ?? autoDownload;
        if (shouldDownloadNow && defaultFormat) {
          triggerFileDownload(defaultFormat.downloadUrl, defaultFormat.filename);
          showToast('success', `Downloading ${defaultFormat.filename}`);
        } else {
          showToast('success', `Found ${payload.formats.length} downloadable stream(s)`);
        }

        const entry: HistoryEntry = {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          platform: payload.platform,
          platformLabel: payload.platformLabel,
          title: payload.title,
          filename: defaultFormat?.filename || 'sharesave_video.mp4',
          resolvedPostUrl: payload.resolvedPostUrl,
          savedAt: Date.now(),
        };

        setHistory((prev) =>
          [entry, ...prev.filter((item) => item.resolvedPostUrl !== payload.resolvedPostUrl)].slice(
            0,
            MAX_HISTORY,
          ),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Download failed';
        setError(msg);
        showToast('error', msg);
      } finally {
        setLoading(false);
      }
    },
    [autoDownload, showToast],
  );

  // Support Web Share Target / query parameters (?url= or ?text=)
  useEffect(() => {
    if (didHandleQueryRef.current) return;
    didHandleQueryRef.current = true;

    const params = new URLSearchParams(window.location.search);
    const shared = [params.get('url'), params.get('text'), params.get('title')]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join(' ')
      .trim();
    if (shared) {
      setInputUrl(shared);
      window.history.replaceState({}, '', window.location.pathname);
      void extractVideo(shared, true);
    }
  }, [extractVideo]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!loading) {
      void extractVideo(inputUrl);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        setInputUrl(text.trim());
        setError(null);
      } else {
        showToast('info', 'Clipboard is empty');
      }
    } catch {
      inputRef.current?.focus();
      showToast('info', 'Press Ctrl+V / Cmd+V to paste your link');
    }
  };

  const selectedFormat: MediaFormatOption | null =
    resolved?.formats.find((f) => f.id === selectedFormatId) || resolved?.formats[0] || null;

  const handleDownloadSelected = () => {
    if (!selectedFormat) return;
    triggerFileDownload(selectedFormat.downloadUrl, selectedFormat.filename);
    showToast('success', `Downloading ${selectedFormat.filename}`);
  };

  const removeHistoryItem = (id: string) => {
    setHistory((prev) => prev.filter((item) => item.id !== id));
  };

  const clearHistory = () => {
    setHistory([]);
  };

  const durationLabel = resolved ? formatDuration(resolved.duration) : null;

  return (
    <div className="min-h-screen bg-[#0C0E12] text-[#F8FAFC] flex flex-col">
      <main className="flex-1 w-full max-w-2xl mx-auto px-5 py-10 sm:py-14 flex flex-col justify-center">
        {/* Header */}
        <header className="flex items-start justify-between gap-4 mb-6">
          <div className="flex items-center gap-4 min-w-0">
            <ShareSaveLogo className="w-12 h-12 shrink-0" />
            <div className="min-w-0">
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
                ShareSave is ready
              </h1>
              <p className="text-sm text-slate-400 mt-0.5">
                Download HD videos and audio from YouTube, Vimeo, Facebook, X, Reddit, and 1,000+
                sites.
              </p>
            </div>
          </div>
          <PWAInstallButton />
        </header>

        {/* Main Input Card */}
        <section className="rounded-2xl bg-[#131720] border border-[#222836] p-5 sm:p-6 shadow-xl shadow-black/30">
          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="relative flex items-center">
              <input
                ref={inputRef}
                type="text"
                value={inputUrl}
                onChange={(e) => {
                  setInputUrl(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Paste a YouTube, Vimeo, Facebook, X, Reddit, or video URL"
                disabled={loading}
                autoComplete="off"
                spellCheck={false}
                aria-label="Video post URL"
                className="w-full rounded-xl bg-[#0C0E12] border border-[#2A3244] px-4 py-3.5 pr-24 text-sm sm:text-base text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E84A27] focus:ring-2 focus:ring-[#E84A27]/25 transition disabled:opacity-60"
              />

              <div className="absolute right-2 flex items-center gap-1">
                {inputUrl && !loading && (
                  <button
                    type="button"
                    onClick={() => {
                      setInputUrl('');
                      setError(null);
                      inputRef.current?.focus();
                    }}
                    title="Clear input"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1E2433] transition"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handlePasteClipboard}
                  disabled={loading}
                  title="Paste from clipboard"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-300 bg-[#1A202D] hover:bg-[#242C3D] hover:text-white border border-[#2C3547] transition disabled:opacity-50 cursor-pointer"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  Paste
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#E84A27] hover:bg-[#D5401F] active:bg-[#C1371A] text-white font-medium text-sm sm:text-base py-3.5 px-5 transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed shadow-lg shadow-[#E84A27]/20"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Resolving video...
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  {autoDownload ? 'Download HD Video' : 'Find Downloadable Formats'}
                </>
              )}
            </button>

            <div className="flex items-center justify-between pt-0.5 text-xs text-slate-400">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoDownload}
                  onChange={(e) => setAutoDownload(e.target.checked)}
                  className="rounded border-[#2A3244] bg-[#0C0E12] accent-[#E84A27] cursor-pointer"
                />
                <span>Start best MP4 download automatically</span>
              </label>
              <span className="hidden sm:inline text-slate-500">
                Or uncheck to pick quality first
              </span>
            </div>
          </form>

          {error && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-xl bg-red-950/50 border border-red-900/70 px-3.5 py-3 text-sm text-red-200"
            >
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
        </section>

        {/* Resolved Video Card */}
        {resolved && (
          <section className="mt-6 rounded-2xl bg-[#131720] border border-[#222836] overflow-hidden shadow-xl shadow-black/30">
            <div className="bg-black/80 aspect-video w-full flex items-center justify-center relative overflow-hidden">
              {resolved.previewUrl ? (
                <video
                  key={resolved.previewUrl}
                  src={resolved.previewUrl}
                  poster={isSafeHttpUrl(resolved.thumbnailUrl) ? resolved.thumbnailUrl : undefined}
                  controls
                  playsInline
                  preload="metadata"
                  className="w-full h-full max-h-[380px] object-contain"
                />
              ) : isSafeHttpUrl(resolved.thumbnailUrl) ? (
                <img
                  src={resolved.thumbnailUrl}
                  alt={resolved.title}
                  className="w-full h-full max-h-[380px] object-cover opacity-90"
                />
              ) : (
                <div className="flex flex-col items-center gap-2 text-slate-500">
                  <Film className="w-10 h-10" />
                  <span className="text-xs">Video ready for download</span>
                </div>
              )}
            </div>

            <div className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 mb-1">
                    <span className="uppercase tracking-wider font-semibold text-[#E84A27]">
                      {resolved.platformLabel}
                    </span>
                    {resolved.uploader && (
                      <>
                        <span>·</span>
                        <span className="truncate max-w-[200px] text-slate-300">
                          {resolved.uploader}
                        </span>
                      </>
                    )}
                    {durationLabel && (
                      <>
                        <span>·</span>
                        <span>{durationLabel}</span>
                      </>
                    )}
                  </div>
                  <h2 className="text-base font-medium text-white line-clamp-2">
                    {resolved.title}
                  </h2>
                </div>

                {isSafeHttpUrl(resolved.resolvedPostUrl) && (
                  <a
                    href={resolved.resolvedPostUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open original page"
                    className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-[#1E2433] transition shrink-0"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                )}
              </div>

              {/* Quality / Format Picker */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span className="font-medium text-slate-300">Select quality / format</span>
                  {selectedFormat && (
                    <span className="font-mono text-[11px] text-slate-500 truncate max-w-[230px]">
                      {selectedFormat.filename}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {resolved.formats.map((fmt) => {
                    const active = selectedFormat?.id === fmt.id;
                    const sizeText = formatSize(fmt.sizeBytes);
                    return (
                      <button
                        key={fmt.id}
                        type="button"
                        onClick={() => setSelectedFormatId(fmt.id)}
                        className={`flex items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 text-left border transition cursor-pointer ${
                          active
                            ? 'bg-[#E84A27]/12 border-[#E84A27] text-white'
                            : 'bg-[#0E1219] border-[#232A39] text-slate-300 hover:border-[#343E54] hover:bg-[#151A25]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {fmt.isAudioOnly ? (
                            <Music
                              className={`w-4 h-4 shrink-0 ${active ? 'text-[#E84A27]' : 'text-slate-400'}`}
                            />
                          ) : (
                            <Film
                              className={`w-4 h-4 shrink-0 ${active ? 'text-[#E84A27]' : 'text-slate-400'}`}
                            />
                          )}
                          <div className="min-w-0">
                            <p className="text-xs sm:text-sm font-medium truncate">{fmt.label}</p>
                            <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
                              <span>{fmt.ext.toUpperCase()}</span>
                              {sizeText && (
                                <>
                                  <span>·</span>
                                  <span>{sizeText}</span>
                                </>
                              )}
                              {!fmt.isAudioOnly && fmt.hasAudio && (
                                <>
                                  <span>·</span>
                                  <span className="inline-flex items-center gap-0.5 text-slate-400">
                                    <Volume2 className="w-3 h-3" />
                                    Audio
                                  </span>
                                </>
                              )}
                            </p>
                          </div>
                        </div>
                        {active && <Check className="w-4 h-4 text-[#E84A27] shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {selectedFormat && (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={handleDownloadSelected}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E84A27] hover:bg-[#D5401F] text-white text-sm font-medium px-5 py-2.5 transition cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    Download {selectedFormat.quality} {selectedFormat.ext.toUpperCase()}
                  </button>
                </div>
              )}

              {resolved.note && (
                <p className="text-xs text-slate-400 leading-relaxed">{resolved.note}</p>
              )}
            </div>
          </section>
        )}

        {/* Recent Downloads */}
        {history.length > 0 && (
          <section className="mt-8">
            <div className="flex items-center justify-between mb-3 px-1">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Recent Downloads
              </h2>
              <button
                type="button"
                onClick={clearHistory}
                className="text-xs text-slate-500 hover:text-slate-300 transition cursor-pointer"
              >
                Clear all
              </button>
            </div>

            <div className="rounded-2xl bg-[#131720] border border-[#222836] divide-y divide-[#1E2432] overflow-hidden">
              {history.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[#171C27] transition"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-[#1D2331] border border-[#2A3244] flex items-center justify-center shrink-0">
                      <Film className="w-4 h-4 text-[#E84A27]" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm text-slate-100 truncate">{item.title}</p>
                      <p className="text-xs text-slate-500 truncate">
                        {item.platformLabel} · {item.filename}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void extractVideo(item.resolvedPostUrl, true)}
                      title="Resolve and download again"
                      className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-[#232A3A] transition disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeHistoryItem(item.id)}
                      title="Remove from list"
                      className="p-2 rounded-lg text-slate-500 hover:text-red-400 hover:bg-[#232A3A] transition cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Supported Sites Footer */}
        <footer className="mt-8 px-1 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-400">
            <Globe className="w-3.5 h-3.5 text-slate-500" />
            <span>Supported video sites (and 1,000+ more)</span>
          </div>
          <p className="text-xs text-slate-500 leading-relaxed">
            {SUPPORTED_SITES.join(' · ')} · Rumble · Loom · Bilibili · SoundCloud · HTML5 video
            pages
          </p>
        </footer>
      </main>

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-md w-[calc(100%-2rem)]"
        >
          <div className="flex items-center gap-2.5 rounded-xl bg-[#181D29] border border-[#2C3448] px-4 py-3 text-sm text-slate-100 shadow-2xl shadow-black/50">
            {toast.kind === 'error' ? (
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            ) : toast.kind === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <Loader2 className="w-4 h-4 text-[#E84A27] animate-spin shrink-0" />
            )}
            <span className="truncate">{toast.message}</span>
          </div>
        </div>
      )}
      <OfflineIndicator />
    </div>
  );
}
