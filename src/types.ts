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

export interface HistoryEntry {
  id: string;
  platform: string;
  platformLabel: string;
  title: string;
  filename: string;
  resolvedPostUrl: string;
  savedAt: number;
}
