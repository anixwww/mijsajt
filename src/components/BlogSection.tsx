import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Clock,
  Eye,
  ExternalLink,
  Film,
  LayoutGrid,
  List as ListIcon,
  Loader2,
  Music2,
  Pause,
  Play,
  Quote,
  Search,
  ShieldAlert,
  Star,
  Video,
  X,
  ZoomIn,
} from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { List, useDynamicRowHeight, type RowComponentProps } from 'react-window';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';
import type { BlogPost } from '../types.ts';
import { setActiveMoment, trackClick } from '../utils/analytics.ts';
import {
  extractBlogFilmMeta,
  getYouTubeEmbedUrl,
  getYouTubeThumbnailUrl,
  getYouTubeWatchUrl,
  parseBlogContentBlocks,
  type BlogFilmMetaItem,
  type BlogPhotoMediaItem,
  type BlogTrackMediaItem,
  type BlogYoutubeMediaItem,
} from '../utils/blogMedia.ts';
import {
  formatDurationMs,
  getSoundCloudPlayerSrc,
  loadSoundCloudWidgetApi,
  type SCPlayProgressPayload,
  type SCWidgetInstance,
} from '../utils/soundcloudWidget.ts';
import { useTouchFeedback } from '../utils/useTouchFeedback.ts';
import { BookmarkBloomIcon } from './ActionBloom.tsx';
import { EmptySectionState } from './EmptySectionState.tsx';
import { ShareButton } from './ShareButton.tsx';

interface BlogSectionProps {
  posts: BlogPost[];
  onPostViewed: (postId: string, viewsCount: number) => void;
  onPostUpdated?: (post: BlogPost) => void;
  initialPostId?: string | null;
  onActivePostChange?: (postId: string | null) => void;
}

type BlogSortMode = 'newest' | 'rating';
type BlogLayoutMode = 'grid' | 'list';

interface EnrichedBlogEntry {
  post: BlogPost;
  filmMeta: BlogFilmMetaItem | null;
  posterUrl: string | null;
  soundtracksCount: number;
  videosCount: number;
  stillsCount: number;
  originalIndex: number;
}

const SAVED_BOOKMARKS_STORAGE_KEY = 'bdk_saved_post_ids_v1';
const prewarmedBlogImageUrls = new Set<string>();

function prewarmBlogImage(url: string | null | undefined): void {
  if (typeof window === 'undefined' || !url || prewarmedBlogImageUrls.has(url)) return;
  prewarmedBlogImageUrls.add(url);
  const img = new Image();
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.src = url;
}

function readSavedPostIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SAVED_BOOKMARKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function getSafeExternalSoundCloudUrl(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'soundcloud.com' ||
      host.endsWith('.soundcloud.com') ||
      host === 'snd.sc'
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatRuntimeUk(minutes: number): string {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs <= 0) return `${mins} хв`;
  if (mins === 0) return `${hrs} год`;
  return `${hrs} год ${mins} хв`;
}

function FilmPosterFrame({
  src,
  alt,
  fallbackTitle,
  fallbackSubtitle,
  className = '',
  rating,
}: {
  src: string | null;
  alt: string;
  fallbackTitle: string;
  fallbackSubtitle?: string;
  className?: string;
  rating?: number;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <div
      className={`relative overflow-hidden bg-night ${className}`}
    >
      {src && !failed ? (
        <img
          src={src}
          alt={alt}
          width={640}
          height={420}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03] block"
        />
      ) : (
        <div
          aria-hidden="true"
          className="w-full h-full flex flex-col items-center justify-center p-5 text-center bg-[radial-gradient(circle_at_30%_25%,rgba(229,9,20,0.22),transparent_62%),linear-gradient(145deg,#171519_0%,#221D21_55%,#141215_100%)]"
        >
          <Film className="w-7 h-7 text-cinema-red/75 mb-2.5" strokeWidth={1.5} />
          <p className="font-editorial-display text-base sm:text-lg italic text-cream-soft/90 line-clamp-2 max-w-[26ch]">
            {fallbackTitle}
          </p>
          {fallbackSubtitle && (
            <p className="mt-1 text-xs text-[#B0A99E] line-clamp-1">
              {fallbackSubtitle}
            </p>
          )}
        </div>
      )}

      {/* Subtle cinema gradient scrim for contrast */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-black/15 to-transparent"
      />

      {typeof rating === 'number' && rating > 0 && (
        <div className="absolute top-3 left-3 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-black/85 text-[#FDE68A] font-mono text-xs font-semibold tabular-nums">
          <Star className="w-3 h-3 fill-[#FACC15] text-[#FACC15]" strokeWidth={1.75} />
          <span>{rating.toFixed(1)}</span>
          <span className="text-white/55 text-xs">/10</span>
        </div>
      )}
    </div>
  );
}

function BlogSoundCloudTrackCard({
  track,
  isActive,
  onActivate,
  onDeactivate,
}: {
  track: BlogTrackMediaItem;
  isActive: boolean;
  onActivate: (trackId: string) => void;
  onDeactivate: (trackId: string) => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const widgetRef = useRef<SCWidgetInstance | null>(null);
  const widgetReadyRef = useRef(false);
  const pendingPlayRef = useRef(false);
  const playCheckTimerRef = useRef<number | null>(null);
  const [iframeMounted, setIframeMounted] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [artworkFailed, setArtworkFailed] = useState(false);
  const [showNativeEmbed, setShowNativeEmbed] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const isOnline = useOnlineStatus();

  const playerSrc = useMemo(
    () => getSoundCloudPlayerSrc(track.embedTargetUrl || track.soundcloudUrl, false),
    [track.embedTargetUrl, track.soundcloudUrl]
  );

  const safeHref = useMemo(
    () => getSafeExternalSoundCloudUrl(track.soundcloudUrl),
    [track.soundcloudUrl]
  );

  const safeArtwork = useMemo(() => {
    if (!track.artworkUrl) return null;
    try {
      const parsed = new URL(track.artworkUrl);
      return parsed.protocol === 'https:' ? parsed.toString() : null;
    } catch {
      return null;
    }
  }, [track.artworkUrl]);

  useEffect(() => {
    if (!isActive && isPlaying) {
      try {
        widgetRef.current?.pause();
      } catch {
        // Ignore transient pause errors
      }
      setIsPlaying(false);
    }
  }, [isActive, isPlaying]);

  useEffect(() => {
    if (!iframeMounted || !iframeRef.current || !playerSrc) return;
    let cancelled = false;
    let widget: SCWidgetInstance | null = null;

    const clearPlayCheck = () => {
      if (playCheckTimerRef.current !== null) {
        window.clearTimeout(playCheckTimerRef.current);
        playCheckTimerRef.current = null;
      }
    };

    loadSoundCloudWidgetApi()
      .then((WidgetFactory) => {
        if (cancelled || !iframeRef.current) return;
        widget = WidgetFactory(iframeRef.current);
        widgetRef.current = widget;

        widget.bind(WidgetFactory.Events.READY, () => {
          if (cancelled || !widget) return;
          widgetReadyRef.current = true;
          widget.setVolume(85);
          widget.getDuration((dur) => {
            if (!cancelled && Number.isFinite(dur) && dur > 0) setDurationMs(dur);
          });
          if (pendingPlayRef.current) {
            pendingPlayRef.current = false;
            try {
              widget.play();
              clearPlayCheck();
              playCheckTimerRef.current = window.setTimeout(() => {
                playCheckTimerRef.current = null;
                if (cancelled || !widget) return;
                try {
                  widget.isPaused((stillPaused) => {
                    if (!cancelled && stillPaused) {
                      setIsLoading(false);
                      setShowNativeEmbed(true);
                    }
                  });
                } catch {
                  if (!cancelled) {
                    setIsLoading(false);
                    setShowNativeEmbed(true);
                  }
                }
              }, 2200);
            } catch {
              setIsLoading(false);
              setShowNativeEmbed(true);
            }
          }
        });

        widget.bind(WidgetFactory.Events.PLAY, () => {
          if (cancelled || !widget) return;
          clearPlayCheck();
          setIsPlaying(true);
          setIsLoading(false);
          setPlayerError(null);
          onActivate(track.id);
          widget.getDuration((dur) => {
            if (!cancelled && Number.isFinite(dur) && dur > 0) setDurationMs(dur);
          });
        });

        widget.bind(WidgetFactory.Events.PAUSE, () => {
          if (cancelled) return;
          clearPlayCheck();
          setIsPlaying(false);
          setIsLoading(false);
        });

        widget.bind(WidgetFactory.Events.FINISH, () => {
          if (cancelled) return;
          clearPlayCheck();
          setIsPlaying(false);
          setIsLoading(false);
          setPositionMs(0);
          onDeactivate(track.id);
        });

        widget.bind(WidgetFactory.Events.PLAY_PROGRESS, (payload) => {
          if (cancelled || !payload || typeof payload !== 'object') return;
          const p = payload as SCPlayProgressPayload;
          if (Number.isFinite(p.currentPosition)) {
            setPositionMs(p.currentPosition);
          }
        });

        widget.bind(WidgetFactory.Events.ERROR, () => {
          if (cancelled) return;
          clearPlayCheck();
          setIsPlaying(false);
          setIsLoading(false);
          setPlayerError('Не вдалося запустити аудіодоріжку фільму. Скористайтесь плеєром SoundCloud.');
          setShowNativeEmbed(true);
        });
      })
      .catch(() => {
        if (cancelled) return;
        setIsLoading(false);
        setShowNativeEmbed(true);
      });

    return () => {
      cancelled = true;
      clearPlayCheck();
      widgetReadyRef.current = false;
      try {
        widget?.pause();
      } catch {
        // Ignore cleanup errors
      }
      widgetRef.current = null;
    };
  }, [iframeMounted, playerSrc, track.id]);

  const handleTogglePlay = () => {
    setPlayerError(null);
    if (!isOnline) {
      setPlayerError('Для відтворення саундтреку потрібне підключення до інтернету.');
      return;
    }
    if (!iframeMounted) {
      pendingPlayRef.current = true;
      setIsLoading(true);
      onActivate(track.id);
      setIframeMounted(true);
      return;
    }

    const widget = widgetRef.current;
    if (!widget || !widgetReadyRef.current) {
      pendingPlayRef.current = true;
      setIsLoading(true);
      onActivate(track.id);
      return;
    }

    if (isPlaying) {
      widget.pause();
      setIsPlaying(false);
      onDeactivate(track.id);
    } else {
      onActivate(track.id);
      setIsLoading(true);
      try {
        widget.play();
        if (playCheckTimerRef.current !== null) {
          window.clearTimeout(playCheckTimerRef.current);
        }
        playCheckTimerRef.current = window.setTimeout(() => {
          playCheckTimerRef.current = null;
          try {
            widget.isPaused((stillPaused) => {
              if (stillPaused) {
                setIsLoading(false);
                setShowNativeEmbed(true);
              }
            });
          } catch {
            setIsLoading(false);
            setShowNativeEmbed(true);
          }
        }, 2200);
      } catch {
        setIsLoading(false);
        setShowNativeEmbed(true);
      }
    }
  };

  const handleSeek = (nextMs: number) => {
    setPositionMs(nextMs);
    if (widgetRef.current && widgetReadyRef.current) {
      try {
        widgetRef.current.seekTo(nextMs);
      } catch {
        // Ignore seek error
      }
    }
  };

  const progressPct =
    durationMs > 0 ? Math.min(100, Math.max(0, (positionMs / durationMs) * 100)) : 0;

  return (
    <div className="my-6 rounded-xl bg-night text-white p-4 sm:p-5 border border-white/10 space-y-3">
      <div className="flex items-center gap-3.5">
        <button
          type="button"
          onClick={handleTogglePlay}
          aria-label={isPlaying ? `Пауза: ${track.title}` : `Відтворити: ${track.title}`}
          className="w-11 h-11 rounded-lg bg-cinema-red hover:bg-cinema-red-hover text-white inline-flex items-center justify-center shrink-0 active:scale-[0.96] transition-all cursor-pointer"
        >
          {isLoading ? (
            <Loader2 className="w-5 h-5 animate-spin" />
          ) : isPlaying ? (
            <Pause className="w-5 h-5 fill-current" />
          ) : (
            <Play className="w-5 h-5 fill-current ml-0.5" />
          )}
        </button>

        {safeArtwork && !artworkFailed ? (
          <img
            src={safeArtwork}
            alt={track.title}
            width={44}
            height={44}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setArtworkFailed(true)}
            className="w-11 h-11 rounded-lg object-cover shrink-0 bg-night-hover"
          />
        ) : (
          <div
            aria-hidden="true"
            className="w-11 h-11 rounded-lg shrink-0 flex items-center justify-center bg-night-hover text-white/60"
          >
            <Music2 className="w-5 h-5" strokeWidth={1.65} />
          </div>
        )}

        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-[#FDA4AF] mb-0.5">
            Саундтрек до стрічки
          </p>
          <p className="text-sm font-semibold text-white truncate leading-snug">
            {track.title}
          </p>
          <p className="text-xs text-white/60 truncate">
            {track.artist} · SoundCloud
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {playerSrc && (
            <button
              type="button"
              onClick={() => {
                if (!iframeMounted) setIframeMounted(true);
                setShowNativeEmbed((prev) => !prev);
              }}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/15 transition-colors cursor-pointer whitespace-nowrap"
            >
              {showNativeEmbed ? 'Сховати' : 'Плеєр'}
            </button>
          )}
          {safeHref && (
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              title="Відкрити на SoundCloud"
              aria-label={`Відкрити «${track.title}» на SoundCloud`}
              className="p-2 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            >
              <ExternalLink className="w-4 h-4" strokeWidth={1.75} />
            </a>
          )}
        </div>
      </div>

      {(durationMs > 0 || isPlaying) && (
        <div className="flex items-center gap-2.5 pt-1">
          <span className="font-mono text-xs text-white/60 tabular-nums w-11">
            {formatDurationMs(positionMs)}
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(durationMs, 1000)}
            value={Math.min(positionMs, Math.max(durationMs, 1000))}
            onChange={(e) => handleSeek(Number(e.target.value))}
            aria-label={`Перемотати саундтрек «${track.title}»`}
            style={{
              background: `linear-gradient(to right, #E50914 ${progressPct}%, rgba(255,255,255,0.2) ${progressPct}%)`,
            }}
            className="flex-1 h-1.5 rounded-full appearance-none cursor-pointer accent-cinema-red"
          />
          <span className="font-mono text-xs text-white/60 tabular-nums w-11 text-right">
            {formatDurationMs(durationMs)}
          </span>
        </div>
      )}

      {playerError && (
        <p className="text-xs text-amber-300">{playerError}</p>
      )}

      {iframeMounted && playerSrc && (
        <div
          className={
            showNativeEmbed
              ? 'pt-1 overflow-hidden rounded-xl'
              : 'fixed bottom-0 right-0 w-[300px] h-[166px] opacity-[0.02] pointer-events-none z-[1]'
          }
        >
          <iframe
            ref={iframeRef}
            title={`${track.title} — SoundCloud`}
            src={playerSrc}
            allow="autoplay; encrypted-media"
            tabIndex={showNativeEmbed ? 0 : -1}
            className="w-full h-[166px] rounded-xl border-0 block"
          />
        </div>
      )}
    </div>
  );
}

function BlogYouTubeVideoCard({ video }: { video: BlogYoutubeMediaItem }) {
  const [isActivated, setIsActivated] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [offlineError, setOfflineError] = useState(false);
  const isOnline = useOnlineStatus();

  const watchUrl = useMemo(() => {
    try {
      const parsed = new URL(video.youtubeUrl || getYouTubeWatchUrl(video.videoId));
      return parsed.protocol === 'https:' || parsed.protocol === 'http:'
        ? parsed.toString()
        : getYouTubeWatchUrl(video.videoId);
    } catch {
      return getYouTubeWatchUrl(video.videoId);
    }
  }, [video.videoId, video.youtubeUrl]);

  const embedUrl = useMemo(
    () => `${getYouTubeEmbedUrl(video.videoId)}&autoplay=1`,
    [video.videoId]
  );

  const thumbnailSrc = useMemo(
    () => video.thumbnailUrl || getYouTubeThumbnailUrl(video.videoId),
    [video.thumbnailUrl, video.videoId]
  );

  const handleActivate = () => {
    if (!isOnline) {
      setOfflineError(true);
      return;
    }
    setOfflineError(false);
    setIsActivated(true);
  };

  return (
    <figure className="my-7 space-y-2">
      <div className="rounded-2xl overflow-hidden bg-night text-white border border-white/10 shadow-md">
        <div className="px-4 py-3 flex items-center justify-between gap-3 border-b border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-7 h-7 rounded-lg bg-cinema-red text-white inline-flex items-center justify-center shrink-0">
              <Video className="w-3.5 h-3.5" strokeWidth={1.9} />
            </span>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-semibold text-white truncate leading-snug">
                {video.title}
              </p>
              <p className="text-xs text-white/60 truncate">
                {video.authorName ? `${video.authorName} · YouTube` : 'YouTube'}
              </p>
            </div>
          </div>

          <a
            href={watchUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Відкрити на YouTube"
            aria-label={`Відкрити «${video.title}» на YouTube`}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/15 transition-colors shrink-0 whitespace-nowrap"
          >
            <span>YouTube</span>
            <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.75} />
          </a>
        </div>

        <div className="relative aspect-video w-full bg-black">
          {isActivated ? (
            <iframe
              src={embedUrl}
              title={video.title}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              referrerPolicy="strict-origin-when-cross-origin"
              allowFullScreen
              className="w-full h-full border-0 block"
            />
          ) : (
            <button
              type="button"
              onClick={handleActivate}
              aria-label={`Відтворити відео «${video.title}»`}
              className="group relative w-full h-full flex items-center justify-center cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-cinema-red/80 focus-visible:ring-inset"
            >
              {!thumbFailed && (
                <img
                  src={thumbnailSrc}
                  alt={video.title}
                  width={640}
                  height={360}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setThumbFailed(true)}
                  className="absolute inset-0 w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.02]"
                />
              )}
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-black/30 group-hover:bg-black/35 transition-colors"
              />
              <span className="relative z-10 w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-cinema-red group-hover:bg-cinema-red-hover text-white inline-flex items-center justify-center shadow-xl group-hover:scale-105 transition-transform">
                <Play className="w-6 h-6 sm:w-7 sm:h-7 fill-current ml-0.5" />
              </span>
            </button>
          )}
        </div>

        {offlineError && (
          <p className="px-4 py-2 text-xs text-amber-300 bg-black/40">
            Для відтворення відео з YouTube потрібне підключення до інтернету.
          </p>
        )}
      </div>

      {video.caption && (
        <figcaption className="text-xs text-ink-muted dark:text-sandstone-light text-center leading-relaxed">
          {video.caption}
        </figcaption>
      )}
    </figure>
  );
}

const BlogArchiveListRow = memo(function BlogArchiveListRow({
  entry,
  isSaved,
  onOpenPost,
  onToggleSave,
}: {
  entry: EnrichedBlogEntry;
  isSaved: boolean;
  onOpenPost: (post: BlogPost) => void;
  onToggleSave: (postId: string) => void;
}) {
  const { post, filmMeta } = entry;
  const prevSavedRef = useRef(isSaved);
  const [bloom, setBloom] = useState<{ key: number; phase: 'idle' | 'save' | 'unsave' }>({
    key: 0,
    phase: 'idle',
  });

  useEffect(() => {
    if (isSaved !== prevSavedRef.current) {
      setBloom((prev) => ({
        key: prev.key + 1,
        phase: isSaved ? 'save' : 'unsave',
      }));
      prevSavedRef.current = isSaved;
    }
  }, [isSaved]);

  return (
    <div className="p-4 sm:px-5 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-paper dark:hover:bg-night-surface transition-colors border-b border-paper-warm dark:border-night-elevated last:border-b-0">
      <button
        type="button"
        onClick={() => onOpenPost(post)}
        className="min-w-0 flex-1 text-left cursor-pointer space-y-1"
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted dark:text-sandstone-light tabular-nums">
          <span className="font-medium text-cinema-red-hover dark:text-[#FDA4AF]">
            {post.category || 'Кіноблог'}
          </span>
          {filmMeta?.releaseYear && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{filmMeta.releaseYear}</span>
            </>
          )}
          {filmMeta?.director && (
            <>
              <span aria-hidden="true">·</span>
              <span>реж. {filmMeta.director}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{post.readingMinutes} хв</span>
          {filmMeta?.hasSpoilers && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-700 dark:text-amber-300">Спойлери</span>
            </>
          )}
        </div>
        <p className="text-base font-semibold text-ink dark:text-cream hover:text-cinema-red dark:hover:text-[#FDA4AF] transition-colors truncate">
          {post.title}
        </p>
      </button>

      <div className="flex items-center gap-3 shrink-0 text-xs tabular-nums">
        {typeof filmMeta?.rating === 'number' && (
          <span className="inline-flex items-center gap-1 font-mono font-semibold text-[#B45309] dark:text-[#FDE68A]">
            <Star className="w-3.5 h-3.5 fill-[#FACC15] text-[#FACC15]" />
            <span>{filmMeta.rating.toFixed(1)}</span>
          </span>
        )}
        <span className="inline-flex items-center gap-1 font-mono text-ink-muted dark:text-sandstone-light">
          <Eye className="w-3.5 h-3.5" />
          <span>{post.viewsCount}</span>
        </span>
        <button
          type="button"
          onClick={() => onToggleSave(post.id)}
          aria-label={isSaved ? 'Прибрати із закладок' : 'Зберегти у закладки'}
          aria-pressed={isSaved}
          className={`w-8 h-8 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
            isSaved
              ? 'text-cinema-red dark:text-[#FDA4AF] bg-cinema-red/10'
              : 'text-ink-muted dark:text-sandstone-light hover:bg-paper-warm dark:hover:bg-night-soft'
          }`}
        >
          <BookmarkBloomIcon
            saved={isSaved}
            bloomKey={bloom.key}
            phase={bloom.phase}
            className="w-4 h-4"
            strokeWidth={1.85}
          />
        </button>
        <button
          type="button"
          onClick={() => onOpenPost(post)}
          aria-label={`Читати «${post.title}»`}
          className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-ink dark:text-cream hover:bg-paper-warm dark:hover:bg-night-soft cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
});

interface VirtualBlogRowData {
  entries: EnrichedBlogEntry[];
  savedSet: Set<string>;
  onOpenPost: (post: BlogPost) => void;
  onToggleSave: (postId: string) => void;
}

function VirtualBlogArchiveRow({
  ariaAttributes,
  index,
  style,
  entries,
  savedSet,
  onOpenPost,
  onToggleSave,
}: RowComponentProps<VirtualBlogRowData>): ReactElement | null {
  const entry = entries[index];
  if (!entry) return null;
  return (
    <div {...ariaAttributes} style={style}>
      <BlogArchiveListRow
        entry={entry}
        isSaved={savedSet.has(entry.post.id)}
        onOpenPost={onOpenPost}
        onToggleSave={onToggleSave}
      />
    </div>
  );
}

const BlogGridCard = memo(function BlogGridCard({
  entry,
  index,
  isSaved,
  touchProps,
  isTouchActive,
  onOpenPost,
  onToggleSave,
}: {
  entry: EnrichedBlogEntry;
  index: number;
  isSaved: boolean;
  touchProps: Record<string, unknown>;
  isTouchActive: boolean;
  onOpenPost: (post: BlogPost) => void;
  onToggleSave: (postId: string) => void;
}) {
  const { post, filmMeta, posterUrl, soundtracksCount, videosCount, stillsCount } = entry;
  const prevSavedRef = useRef(isSaved);
  const [bloom, setBloom] = useState<{ key: number; phase: 'idle' | 'save' | 'unsave' }>({
    key: 0,
    phase: 'idle',
  });

  useEffect(() => {
    if (isSaved !== prevSavedRef.current) {
      setBloom((prev) => ({
        key: prev.key + 1,
        phase: isSaved ? 'save' : 'unsave',
      }));
      prevSavedRef.current = isSaved;
    }
  }, [isSaved]);

  return (
    <m.article
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.18,
        delay: Math.min(index * 0.03, 0.12),
        ease: [0.16, 1, 0.3, 1],
      }}
      className="perf-card group h-full rounded-2xl overflow-hidden bg-white dark:bg-night-card flex flex-col border border-black/6 dark:border-white/8 shadow-xs hover:shadow-md transition-shadow"
    >
      <button
        type="button"
        {...touchProps}
        data-touch-active={isTouchActive ? 'true' : undefined}
        onClick={() => onOpenPost(post)}
        className="touch-card w-full text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-cinema-red/80 focus-visible:ring-inset"
      >
        <FilmPosterFrame
          src={posterUrl}
          alt={filmMeta?.filmTitle || post.title}
          fallbackTitle={filmMeta?.filmTitle || post.title}
          fallbackSubtitle={filmMeta?.director}
          rating={filmMeta?.rating}
          className="w-full aspect-[16/9]"
        />
      </button>

      <div className="p-5 sm:p-6 flex-1 flex flex-col justify-between gap-4">
        <div
          role="button"
          tabIndex={0}
          onClick={() => onOpenPost(post)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpenPost(post);
            }
          }}
          className="space-y-2.5 cursor-pointer text-left"
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted dark:text-sandstone-light tabular-nums">
            <span className="font-semibold text-cinema-red-hover dark:text-[#FDA4AF]">
              {post.category || 'Кіноблог'}
            </span>
            {filmMeta?.releaseYear && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{filmMeta.releaseYear}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{post.readingMinutes} хв читання</span>
            {filmMeta?.hasSpoilers && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700 dark:text-amber-300">Спойлери</span>
              </>
            )}
          </div>

          <h3 className="text-lg sm:text-xl font-semibold tracking-[-0.015em] text-ink dark:text-cream group-hover:text-cinema-red dark:group-hover:text-[#FDA4AF] transition-colors duration-150 leading-snug">
            {post.title}
          </h3>

          {(filmMeta?.filmTitle || filmMeta?.director) && (
            <p className="text-xs text-[#4D4D48] dark:text-paper-stone font-medium truncate">
              {[
                filmMeta?.filmTitle,
                filmMeta?.director ? `реж. ${filmMeta.director}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}

          <p className="text-xs sm:text-sm text-ink-muted dark:text-sandstone-light line-clamp-3 leading-relaxed">
            {post.excerpt}
          </p>
        </div>

        <div className="pt-3.5 border-t border-paper-warm dark:border-night-elevated flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2.5 text-ink-muted dark:text-sandstone-light tabular-nums min-w-0">
            <span className="inline-flex items-center gap-1.5 truncate">
              <Calendar className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{post.publishedAt}</span>
            </span>
            {soundtracksCount > 0 && (
              <span
                title="У рецензії є саундтрек"
                className="inline-flex items-center gap-1 text-[#9F1239] dark:text-[#FDA4AF] shrink-0"
              >
                <Music2 className="w-3.5 h-3.5" />
              </span>
            )}
            {videosCount > 0 && (
              <span
                title="У рецензії є відео з YouTube"
                className="inline-flex items-center gap-1 text-cinema-red dark:text-[#FDA4AF] shrink-0"
              >
                <Video className="w-3.5 h-3.5" />
              </span>
            )}
            {stillsCount > 0 && (
              <span className="font-mono text-xs shrink-0">
                {stillsCount} кадр.
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1 font-mono tabular-nums text-ink-muted dark:text-sandstone-light">
              <Eye className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>{post.viewsCount}</span>
            </span>

            <button
              type="button"
              onClick={() => onToggleSave(post.id)}
              aria-label={isSaved ? 'Прибрати із закладок' : 'Зберегти у закладки'}
              aria-pressed={isSaved}
              className={`w-8 h-8 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                isSaved
                  ? 'text-cinema-red dark:text-[#FDA4AF] bg-cinema-red/10'
                  : 'text-ink-muted dark:text-sandstone-light hover:bg-paper-warm dark:hover:bg-night-elevated'
              }`}
            >
              <BookmarkBloomIcon
                saved={isSaved}
                bloomKey={bloom.key}
                phase={bloom.phase}
                className="w-3.5 h-3.5"
                strokeWidth={1.85}
              />
            </button>

            <button
              type="button"
              onClick={() => onOpenPost(post)}
              className="inline-flex items-center gap-1 text-ink dark:text-cream hover:text-cinema-red dark:hover:text-[#FDA4AF] font-semibold cursor-pointer transition-colors whitespace-nowrap"
            >
              <span>Читати</span>
              <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.85} />
            </button>
          </div>
        </div>
      </div>
    </m.article>
  );
});

export const BlogSection = memo(function BlogSection({
  posts,
  onPostViewed,
  onPostUpdated,
  initialPostId,
  onActivePostChange,
}: BlogSectionProps) {
  const [activePostId, setActivePostId] = useState<string | null>(null);
  const [largeText, setLargeText] = useState(false);
  const [playingTrackId, setPlayingTrackId] = useState<string | null>(null);
  const [zoomedPhotoIndex, setZoomedPhotoIndex] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<BlogSortMode>('newest');
  const [layoutMode, setLayoutMode] = useState<BlogLayoutMode>('grid');
  const [showBookmarksOnly, setShowBookmarksOnly] = useState(false);
  const [savedPostIds, setSavedPostIds] = useState<string[]>(readSavedPostIds);
  const [bookmarkBloom, setBookmarkBloom] = useState<{
    key: number;
    postId: string | null;
    phase: 'idle' | 'save' | 'unsave';
  }>({ key: 0, postId: null, phase: 'idle' });
  const [revealedSpoilerIds, setRevealedSpoilerIds] = useState<Record<string, boolean>>({});
  const [readProgress, setReadProgress] = useState(0);
  const [loadingPostId, setLoadingPostId] = useState<string | null>(null);

  const modalScrollRef = useRef<HTMLDivElement | null>(null);
  const handledDeepLinkRef = useRef<string | null>(null);
  const fetchingPostIdsRef = useRef<Set<string>>(new Set());
  const { getTouchProps, isTouchActive } = useTouchFeedback();

  useEffect(() => {
    try {
      window.localStorage.setItem(SAVED_BOOKMARKS_STORAGE_KEY, JSON.stringify(savedPostIds));
    } catch {
      // Ignore storage write errors
    }
  }, [savedPostIds]);

  const savedSet = useMemo(() => new Set(savedPostIds), [savedPostIds]);

  const toggleSavePost = useCallback((postId: string) => {
    setSavedPostIds((prev) => {
      const exists = prev.includes(postId);
      setBookmarkBloom((b) => ({
        key: b.key + 1,
        postId,
        phase: exists ? 'unsave' : 'save',
      }));
      return exists ? prev.filter((id) => id !== postId) : [postId, ...prev];
    });
  }, []);

  const enrichedEntries = useMemo<EnrichedBlogEntry[]>(() => {
    return posts.map((post, idx) => {
      const { filmMeta, firstPhotoUrl, firstVideoThumbnailUrl } = extractBlogFilmMeta(post.content);
      const blocks = parseBlogContentBlocks(post.content);
      const soundtracksCount = blocks.filter((b) => b.type === 'track').length;
      const videosCount = blocks.filter((b) => b.type === 'youtube').length;
      const stillsCount = blocks.filter((b) => b.type === 'photo').length;
      const posterUrl =
        (typeof post.coverImage === 'string' && post.coverImage.trim()) ||
        firstPhotoUrl ||
        firstVideoThumbnailUrl ||
        null;
      return {
        post,
        filmMeta,
        posterUrl,
        soundtracksCount,
        videosCount,
        stillsCount,
        originalIndex: idx,
      };
    });
  }, [posts]);

  const cinemaStats = useMemo(() => {
    const rated = enrichedEntries
      .map((e) => e.filmMeta?.rating)
      .filter((r): r is number => typeof r === 'number' && r > 0);
    const avgRating =
      rated.length > 0 ? rated.reduce((sum, val) => sum + val, 0) / rated.length : null;
    const savedCount = enrichedEntries.filter((e) => savedSet.has(e.post.id)).length;
    return {
      total: enrichedEntries.length,
      ratedCount: rated.length,
      avgRating,
      savedCount,
    };
  }, [enrichedEntries, savedSet]);

  const filteredEntries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    let list = enrichedEntries.filter((entry) => {
      if (showBookmarksOnly && !savedSet.has(entry.post.id)) {
        return false;
      }
      if (query) {
        const haystack = [
          entry.post.title,
          entry.post.category,
          entry.post.excerpt,
          entry.filmMeta?.filmTitle,
          entry.filmMeta?.director,
          entry.filmMeta?.country,
          entry.filmMeta?.releaseYear ? String(entry.filmMeta.releaseYear) : '',
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

    if (sortMode === 'rating') {
      list = [...list].sort(
        (a, b) =>
          (b.filmMeta?.rating ?? -1) - (a.filmMeta?.rating ?? -1) ||
          a.originalIndex - b.originalIndex
      );
    }

    return list;
  }, [enrichedEntries, searchQuery, sortMode, showBookmarksOnly, savedSet]);

  const activeEntry = useMemo(
    () => enrichedEntries.find((e) => e.post.id === activePostId) || null,
    [enrichedEntries, activePostId]
  );

  const activePost = activeEntry?.post || null;

  const activeBlocks = useMemo(
    () => (activePost ? parseBlogContentBlocks(activePost.content) : []),
    [activePost]
  );

  const activePhotos = useMemo<BlogPhotoMediaItem[]>(
    () =>
      activeBlocks
        .filter((b): b is { type: 'photo'; item: BlogPhotoMediaItem } => b.type === 'photo')
        .map((b) => b.item),
    [activeBlocks]
  );

  const activeFilteredIdx = useMemo(() => {
    if (!activePost) return -1;
    return filteredEntries.findIndex((e) => e.post.id === activePost.id);
  }, [filteredEntries, activePost]);

  const prevEntry = activeFilteredIdx > 0 ? filteredEntries[activeFilteredIdx - 1] : null;
  const nextEntry =
    activeFilteredIdx >= 0 && activeFilteredIdx < filteredEntries.length - 1
      ? filteredEntries[activeFilteredIdx + 1]
      : null;

  const trackPostView = (postId: string) => {
    fetch(`/api/blog/${encodeURIComponent(postId)}/view`, { method: 'POST' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.viewsCount === 'number') {
          onPostViewed(postId, data.viewsCount);
        }
      })
      .catch(() => {
        // Ignore transient view tracking errors
      });
  };

  const hydrateBlogPost = useCallback(
    async (post: BlogPost, showSpinner = true) => {
      if (!post.contentTruncated || fetchingPostIdsRef.current.has(post.id)) return;
      fetchingPostIdsRef.current.add(post.id);
      if (showSpinner) setLoadingPostId(post.id);
      try {
        const res = await fetch(`/api/blog/${encodeURIComponent(post.id)}/read`);
        if (!res.ok) return;
        const data = (await res.json()) as { content?: string };
        if (typeof data.content === 'string') {
          onPostUpdated?.({
            ...post,
            content: data.content,
            contentTruncated: false,
          });
        }
      } catch {
        // Keep truncated preview offline or on transient network error
      } finally {
        fetchingPostIdsRef.current.delete(post.id);
        if (showSpinner) {
          setLoadingPostId((prev) => (prev === post.id ? null : prev));
        }
      }
    },
    [onPostUpdated]
  );

  // Silently pre-hydrate and prewarm poster images for Prev/Next posts while reading
  useEffect(() => {
    if (!activeEntry) return;
    if (prevEntry) {
      if (prevEntry.post.contentTruncated) {
        void hydrateBlogPost(prevEntry.post, false);
      }
      prewarmBlogImage(prevEntry.posterUrl);
    }
    if (nextEntry) {
      if (nextEntry.post.contentTruncated) {
        void hydrateBlogPost(nextEntry.post, false);
      }
      prewarmBlogImage(nextEntry.posterUrl);
    }
  }, [activeEntry, prevEntry, nextEntry, hydrateBlogPost]);

  useEffect(() => {
    if (!initialPostId) {
      handledDeepLinkRef.current = null;
      return;
    }
    if (handledDeepLinkRef.current === initialPostId) return;
    const matched = posts.find((p) => p.id === initialPostId);
    if (matched) {
      handledDeepLinkRef.current = initialPostId;
      setActivePostId(matched.id);
      setPlayingTrackId(null);
      setReadProgress(0);
      trackPostView(matched.id);
      if (matched.contentTruncated) {
        void hydrateBlogPost(matched);
      }
    }
  }, [initialPostId, posts, hydrateBlogPost]);

  useEffect(() => {
    if (activePost) {
      setActiveMoment({
        targetKey: `blog:${activePost.id}`,
        momentKey: `blog:${activePost.id}`,
        label: `БДК: «${activePost.title}»`,
        category: 'blog',
        section: 'blog',
      });
    } else {
      setActiveMoment({
        targetKey: 'section:blog',
        momentKey: 'blog',
        label: 'Розділ: БДК (Будда дивиться кіно)',
        category: 'section',
        section: 'blog',
      });
    }
  }, [activePost]);

  const handleOpenPost = useCallback((post: BlogPost) => {
    trackClick(`blog:${post.id}`, `БДК: «${post.title}»`, 'content');
    handledDeepLinkRef.current = post.id;
    setActivePostId(post.id);
    setPlayingTrackId(null);
    setZoomedPhotoIndex(null);
    setReadProgress(0);
    onActivePostChange?.(post.id);
    trackPostView(post.id);
    if (post.contentTruncated) {
      void hydrateBlogPost(post);
    }
    if (modalScrollRef.current) {
      modalScrollRef.current.scrollTop = 0;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onActivePostChange, hydrateBlogPost]);

  const handleClosePost = useCallback(() => {
    setActivePostId(null);
    setPlayingTrackId(null);
    setZoomedPhotoIndex(null);
    setReadProgress(0);
    onActivePostChange?.(null);
  }, [onActivePostChange]);

  // Keyboard support for Lightbox and Reader Modal
  useEffect(() => {
    if (!activePost && zoomedPhotoIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (zoomedPhotoIndex !== null) {
          setZoomedPhotoIndex(null);
        } else if (activePost) {
          handleClosePost();
        }
        return;
      }
      if (zoomedPhotoIndex !== null && activePhotos.length > 1) {
        if (e.key === 'ArrowRight') {
          setZoomedPhotoIndex((prev) =>
            prev === null ? 0 : (prev + 1) % activePhotos.length
          );
        } else if (e.key === 'ArrowLeft') {
          setZoomedPhotoIndex((prev) =>
            prev === null ? 0 : (prev - 1 + activePhotos.length) % activePhotos.length
          );
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePost, zoomedPhotoIndex, activePhotos.length, handleClosePost]);

  const handleModalScroll = () => {
    const el = modalScrollRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 0) {
      setReadProgress(100);
      return;
    }
    setReadProgress(Math.min(100, Math.max(0, (el.scrollTop / maxScroll) * 100)));
  };

  const getBlogShareUrl = (postId: string) =>
    `${window.location.origin}/blog/${encodeURIComponent(postId)}`;

  const showFeaturedLead =
    layoutMode === 'grid' &&
    !searchQuery.trim() &&
    !showBookmarksOnly &&
    sortMode === 'newest' &&
    filteredEntries.length > 1;

  const leadEntry = showFeaturedLead ? filteredEntries[0] : null;
  const gridEntries = useMemo(
    () => (showFeaturedLead ? filteredEntries.slice(1) : filteredEntries),
    [showFeaturedLead, filteredEntries]
  );

  const shouldVirtualizeList = layoutMode === 'list' && gridEntries.length > 15;
  const archiveRowHeight = useDynamicRowHeight({
    defaultRowHeight: 74,
    key: `${layoutMode}-${gridEntries.length}`,
  });
  const archiveRowProps = useMemo<VirtualBlogRowData>(
    () => ({
      entries: gridEntries,
      savedSet,
      onOpenPost: handleOpenPost,
      onToggleSave: toggleSavePost,
    }),
    [gridEntries, savedSet, handleOpenPost, toggleSavePost]
  );

  const zoomedPhoto =
    zoomedPhotoIndex !== null && activePhotos[zoomedPhotoIndex]
      ? activePhotos[zoomedPhotoIndex]
      : null;

  const isSpoilerGated = Boolean(
    activeEntry?.filmMeta?.hasSpoilers &&
      activePost &&
      !revealedSpoilerIds[activePost.id]
  );

  const hasFiltersActive = Boolean(searchQuery.trim()) || showBookmarksOnly;

  return (
    <section id="blog" className="space-y-6">
      <h2 className="sr-only">Будда дивиться кіно — кіноблог Андрія Даньківа</h2>

      {/* Search, Sort Tags & View Switcher */}
      {posts.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-2">
            {/* Search Input */}
            <div className="relative flex-1 min-w-0">
              <Search
                className="w-4 h-4 text-ink-subtle dark:text-[#9E978D] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={1.85}
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Пошук"
                aria-label="Пошук у кіноблозі"
                className="w-full h-10 pl-10 pr-9 rounded-xl text-sm bg-white dark:bg-night-card text-ink dark:text-cream placeholder:text-ink-subtle dark:placeholder:text-stone-warm border border-black/8 dark:border-white/8 focus:outline-none focus:border-cinema-red/60 transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Очистити пошук"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md inline-flex items-center justify-center text-ink-subtle hover:text-ink dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Layout Switcher */}
            <div
              role="group"
              aria-label="Формат списку"
              className="inline-flex shrink-0 items-center p-1 rounded-xl bg-paper-sand dark:bg-night-card border border-black/5 dark:border-white/8"
            >
              <button
                type="button"
                onClick={() => setLayoutMode('grid')}
                aria-label="Сітка постерів"
                aria-pressed={layoutMode === 'grid'}
                className={`w-8 h-8 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                  layoutMode === 'grid'
                    ? 'bg-white dark:bg-night-soft text-ink dark:text-white shadow-xs'
                    : 'text-ink-muted dark:text-[#9E978D] hover:text-ink dark:hover:text-white'
                }`}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setLayoutMode('list')}
                aria-label="Компактний архів"
                aria-pressed={layoutMode === 'list'}
                className={`w-8 h-8 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                  layoutMode === 'list'
                    ? 'bg-white dark:bg-night-soft text-ink dark:text-white shadow-xs'
                    : 'text-ink-muted dark:text-[#9E978D] hover:text-ink dark:hover:text-white'
                }`}
              >
                <ListIcon className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Saved Bookmarks (left under search) & Editorial Sort Tags (right) */}
          <div className="flex items-center justify-between gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <button
              type="button"
              onClick={() => setShowBookmarksOnly((prev) => !prev)}
              aria-pressed={showBookmarksOnly}
              aria-label="Збережені рецензії"
              title="Збережені рецензії"
              className={`h-10 px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0 border ${
                showBookmarksOnly
                  ? 'bg-cinema-red text-white border-cinema-red'
                  : 'bg-white dark:bg-night-card text-[#4D4D48] dark:text-paper-stone border-black/8 dark:border-white/8 hover:text-ink dark:hover:text-white'
              }`}
            >
              <BookmarkBloomIcon
                saved={showBookmarksOnly}
                bloomOnUnsaved
                bloomKey={bookmarkBloom.phase === 'save' ? bookmarkBloom.key : 0}
                phase={bookmarkBloom.phase === 'save' ? 'save' : 'idle'}
                className="w-3.5 h-3.5"
                strokeWidth={1.8}
              />
              {cinemaStats.savedCount > 0 && (
                <span
                  key={bookmarkBloom.key > 0 ? `bm-count-${bookmarkBloom.key}` : 'bm-count-static'}
                  className={`font-mono text-xs tabular-nums ${
                    bookmarkBloom.key > 0 && bookmarkBloom.phase === 'save' ? 'counter-pop-bump' : ''
                  }`}
                >
                  {cinemaStats.savedCount}
                </span>
              )}
            </button>

            <div
              role="group"
              aria-label="Сортування рецензій"
              className="inline-flex shrink-0 items-center gap-0.5 p-1 rounded-xl bg-paper-sand dark:bg-night-card border border-black/5 dark:border-white/8"
            >
              {(
                [
                  { id: 'newest', label: 'Найновіші', title: 'Найновіші рецензії' },
                  { id: 'rating', label: 'За оцінкою', title: 'За оцінкою автора' },
                ] as const
              ).map((option) => {
                const isActive = sortMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={isActive}
                    title={option.title}
                    onClick={() => setSortMode(option.id)}
                    className={`touch-surface min-h-[34px] sm:min-h-[36px] px-2.5 sm:px-3 py-1.5 text-xs rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                      isActive
                        ? 'bg-white dark:bg-night-soft text-ink dark:text-white font-semibold shadow-xs'
                        : 'font-medium text-ink-muted dark:text-[#9E978D] hover:text-ink dark:hover:text-cream'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Content Area */}
      {posts.length === 0 ? (
        <EmptySectionState />
      ) : filteredEntries.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-night-card border border-black/5 dark:border-white/5 px-6 py-12 text-center space-y-3">
          <Film className="w-8 h-8 text-ink-subtle dark:text-stone-warm mx-auto" strokeWidth={1.5} />
          <p className="text-sm font-semibold text-ink dark:text-cream">
            {showBookmarksOnly
              ? 'Немає збережених рецензій'
              : 'Нічого не знайдено'}
          </p>
          {hasFiltersActive && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setShowBookmarksOnly(false);
              }}
              className="btn-editorial-secondary mt-2"
            >
              Показати всі рецензії
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {/* Featured Spotlight Review Card */}
          {leadEntry && (
            <m.article
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="group rounded-2xl overflow-hidden bg-white dark:bg-night-card border border-black/6 dark:border-white/8 shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => handleOpenPost(leadEntry.post)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleOpenPost(leadEntry.post);
                    }
                  }}
                  aria-label={`Читати рецензію «${leadEntry.post.title}»`}
                  className="lg:col-span-5 cursor-pointer min-h-[220px] lg:min-h-[290px]"
                >
                  <FilmPosterFrame
                    src={leadEntry.posterUrl}
                    alt={leadEntry.filmMeta?.filmTitle || leadEntry.post.title}
                    fallbackTitle={leadEntry.filmMeta?.filmTitle || leadEntry.post.title}
                    fallbackSubtitle={leadEntry.filmMeta?.director}
                    rating={leadEntry.filmMeta?.rating}
                    className="w-full h-full"
                  />
                </div>

                <div className="lg:col-span-7 p-5 sm:p-6 md:p-7 flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    {/* Unboxed Metadata Line */}
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted dark:text-sandstone-light tabular-nums">
                      <span className="font-semibold text-cinema-red-hover dark:text-[#FDA4AF]">
                        Свіжа рецензія
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{leadEntry.post.category || 'Кіноблог'}</span>
                      {leadEntry.filmMeta?.releaseYear && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{leadEntry.filmMeta.releaseYear}</span>
                        </>
                      )}
                      {leadEntry.filmMeta?.country && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{leadEntry.filmMeta.country}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{leadEntry.post.readingMinutes} хв читання</span>
                    </div>

                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => handleOpenPost(leadEntry.post)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleOpenPost(leadEntry.post);
                        }
                      }}
                      className="cursor-pointer space-y-2 text-left"
                    >
                      <h3 className="font-editorial-display text-2xl sm:text-3xl font-semibold tracking-[-0.015em] text-ink dark:text-cream group-hover:text-cinema-red dark:group-hover:text-[#FDA4AF] transition-colors leading-tight">
                        {leadEntry.post.title}
                      </h3>

                      {(leadEntry.filmMeta?.filmTitle || leadEntry.filmMeta?.director) && (
                        <p className="text-xs sm:text-sm font-medium text-[#4D4D48] dark:text-paper-stone">
                          {[
                            leadEntry.filmMeta?.filmTitle,
                            leadEntry.filmMeta?.director ? `реж. ${leadEntry.filmMeta.director}` : null,
                            leadEntry.filmMeta?.runtimeMinutes
                              ? formatRuntimeUk(leadEntry.filmMeta.runtimeMinutes)
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}

                      <p className="text-sm text-ink-muted dark:text-sandstone-light line-clamp-3 leading-relaxed">
                        {leadEntry.post.excerpt}
                      </p>
                    </div>

                    {leadEntry.filmMeta?.verdict && (
                      <p className="text-xs italic text-[#4D4D48] dark:text-paper-stone pt-1">
                        «{leadEntry.filmMeta.verdict}»
                      </p>
                    )}
                  </div>

                  <div className="pt-3.5 border-t border-paper-warm dark:border-night-elevated flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex flex-wrap items-center gap-3 text-ink-muted dark:text-sandstone-light tabular-nums">
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5" />
                        <span>{leadEntry.post.publishedAt}</span>
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono">
                        <Eye className="w-3.5 h-3.5" strokeWidth={1.75} />
                        <span>{leadEntry.post.viewsCount}</span>
                      </span>
                      {leadEntry.soundtracksCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-[#9F1239] dark:text-[#FDA4AF]">
                          <Music2 className="w-3.5 h-3.5" />
                          <span>OST</span>
                        </span>
                      )}
                      {leadEntry.videosCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-cinema-red dark:text-[#FDA4AF]">
                          <Video className="w-3.5 h-3.5" />
                          <span>{leadEntry.videosCount} відео</span>
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => toggleSavePost(leadEntry.post.id)}
                        aria-label={
                          savedSet.has(leadEntry.post.id)
                            ? 'Прибрати із закладок'
                            : 'Зберегти у закладки'
                        }
                        aria-pressed={savedSet.has(leadEntry.post.id)}
                        className={`w-9 h-9 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                          savedSet.has(leadEntry.post.id)
                            ? 'bg-cinema-red/12 text-cinema-red dark:text-[#FDA4AF]'
                            : 'text-ink-muted dark:text-sandstone-light hover:bg-paper-warm dark:hover:bg-night-elevated'
                        }`}
                      >
                        <BookmarkBloomIcon
                          saved={savedSet.has(leadEntry.post.id)}
                          bloomKey={bookmarkBloom.postId === leadEntry.post.id ? bookmarkBloom.key : 0}
                          phase={bookmarkBloom.postId === leadEntry.post.id ? bookmarkBloom.phase : 'idle'}
                          className="w-4 h-4"
                          strokeWidth={1.85}
                        />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenPost(leadEntry.post)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-ink dark:bg-cream text-white dark:text-night hover:bg-cinema-red dark:hover:bg-cinema-red dark:hover:text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <span>Читати рецензію</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </m.article>
          )}

          {/* Grid or Archive List View */}
          {layoutMode === 'list' ? (
            <div className="rounded-2xl bg-white dark:bg-night-card border border-black/6 dark:border-white/8 overflow-hidden">
              {shouldVirtualizeList ? (
                <div className="h-[min(65vh,560px)] w-full overflow-hidden">
                  <List
                    rowCount={gridEntries.length}
                    rowHeight={archiveRowHeight}
                    rowComponent={VirtualBlogArchiveRow}
                    rowProps={archiveRowProps}
                    overscanCount={5}
                    className="h-full w-full overflow-x-hidden"
                  />
                </div>
              ) : (
                gridEntries.map((entry) => (
                  <BlogArchiveListRow
                    key={entry.post.id}
                    entry={entry}
                    isSaved={savedSet.has(entry.post.id)}
                    onOpenPost={handleOpenPost}
                    onToggleSave={toggleSavePost}
                  />
                ))
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
              {gridEntries.map((entry, index) => (
                <BlogGridCard
                  key={entry.post.id}
                  entry={entry}
                  index={index}
                  isSaved={savedSet.has(entry.post.id)}
                  touchProps={getTouchProps(entry.post.id)}
                  isTouchActive={isTouchActive(entry.post.id)}
                  onOpenPost={handleOpenPost}
                  onToggleSave={toggleSavePost}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Cinema Review Reader Modal */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {activePost && activeEntry && (
              <m.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                className="fixed inset-0 z-50 bg-ink/75 dark:bg-black/84 flex items-center justify-center p-3 sm:p-4 md:p-6"
                onClick={handleClosePost}
                role="dialog"
                aria-modal="true"
                aria-labelledby="blog-modal-title"
              >
                <m.div
                  ref={modalScrollRef}
                  onScroll={handleModalScroll}
                  initial={{ opacity: 0, scale: 0.97, y: 12 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.97, y: 12 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  className="relative bg-paper dark:bg-night-panel rounded-2xl max-w-3xl w-full max-h-[90vh] overflow-y-auto shadow-2xl will-change-transform text-ink dark:text-cream"
                  onClick={(e) => e.stopPropagation()}
                >
                  {/* Sticky Reading Progress Bar */}
                  <div className="sticky top-0 z-20 h-1 w-full bg-black/5 dark:bg-white/5 pointer-events-none">
                    <div
                      className="h-full bg-cinema-red transition-[width] duration-100 ease-out"
                      style={{ width: `${readProgress}%` }}
                    />
                  </div>

                  {/* Optional Poster / Film Still Hero inside Reader */}
                  {activeEntry.posterUrl && (
                    <div className="relative h-52 sm:h-64 w-full overflow-hidden bg-ink">
                      <img
                        src={activeEntry.posterUrl}
                        alt={activeEntry.filmMeta?.filmTitle || activePost.title}
                        width={960}
                        height={540}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover block"
                      />
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-paper via-black/25 to-black/35 dark:from-night-panel"
                      />
                    </div>
                  )}

                  <div className="p-5 sm:p-8 md:p-11">
                    {/* Reader Top Header */}
                    <div className="flex items-start justify-between gap-4 pb-6 border-b border-paper-warm dark:border-night-elevated">
                      <div className="space-y-2 min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted dark:text-sandstone-light tabular-nums">
                          <span className="inline-flex items-center gap-1 font-semibold text-cinema-red-hover dark:text-[#FDA4AF]">
                            <Clapperboard className="w-3.5 h-3.5" />
                            <span>{activePost.category || 'Кіноблог'}</span>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{activePost.publishedAt}</span>
                          <span aria-hidden="true">·</span>
                          <span>{activePost.readingMinutes} хв читання</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Eye className="w-3.5 h-3.5" strokeWidth={1.75} />
                            <span>{activePost.viewsCount}</span>
                          </span>
                        </div>

                        <h3
                          id="blog-modal-title"
                          className="font-editorial-display text-2xl sm:text-3xl md:text-4xl font-semibold tracking-[-0.015em] text-ink dark:text-cream leading-[1.12]"
                        >
                          {activePost.title}
                        </h3>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleSavePost(activePost.id)}
                          aria-label={
                            savedSet.has(activePost.id)
                              ? 'Прибрати із закладок'
                              : 'Зберегти у закладки'
                          }
                          aria-pressed={savedSet.has(activePost.id)}
                          className={`w-9 h-9 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                            savedSet.has(activePost.id)
                              ? 'bg-cinema-red/12 text-cinema-red dark:text-[#FDA4AF]'
                              : 'text-ink-muted dark:text-sandstone-light hover:bg-paper-warm dark:hover:bg-night-elevated'
                          }`}
                        >
                          <BookmarkBloomIcon
                            saved={savedSet.has(activePost.id)}
                            bloomKey={bookmarkBloom.postId === activePost.id ? bookmarkBloom.key : 0}
                            phase={bookmarkBloom.postId === activePost.id ? bookmarkBloom.phase : 'idle'}
                            className="w-4 h-4"
                            strokeWidth={1.85}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => setLargeText((prev) => !prev)}
                          className="btn-editorial-secondary px-3 py-2 text-xs"
                          aria-label="Змінити розмір шрифту"
                        >
                          {largeText ? 'А' : 'А+'}
                        </button>
                        <button
                          type="button"
                          onClick={handleClosePost}
                          className="w-9 h-9 inline-flex items-center justify-center text-ink-muted dark:text-sandstone-light hover:text-ink dark:hover:text-cream hover:bg-paper-warm dark:hover:bg-night-elevated active:scale-[0.96] rounded-lg transition-all duration-150 cursor-pointer shrink-0"
                          aria-label="Закрити рецензію"
                        >
                          <X className="w-5 h-5" />
                        </button>
                      </div>
                    </div>

                    {/* Film Passport Summary Strip */}
                    {activeEntry.filmMeta && (
                      <div className="mt-6 p-4 sm:p-5 rounded-xl bg-paper-warm/70 dark:bg-night-card grid grid-cols-2 sm:grid-cols-4 gap-3.5 text-xs">
                        {activeEntry.filmMeta.filmTitle && (
                          <div>
                            <p className="text-xs text-ink-subtle dark:text-[#9E978D] mb-0.5">
                              Стрічка
                            </p>
                            <p className="font-semibold text-ink dark:text-cream">
                              {activeEntry.filmMeta.filmTitle}
                            </p>
                          </div>
                        )}
                        {activeEntry.filmMeta.director && (
                          <div>
                            <p className="text-xs text-ink-subtle dark:text-[#9E978D] mb-0.5">
                              Режисер
                            </p>
                            <p className="font-semibold text-ink dark:text-cream">
                              {activeEntry.filmMeta.director}
                            </p>
                          </div>
                        )}
                        {(activeEntry.filmMeta.releaseYear || activeEntry.filmMeta.country) && (
                          <div>
                            <p className="text-xs text-ink-subtle dark:text-[#9E978D] mb-0.5">
                              Вихід
                            </p>
                            <p className="font-semibold text-ink dark:text-cream tabular-nums">
                              {[activeEntry.filmMeta.releaseYear, activeEntry.filmMeta.country]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          </div>
                        )}
                        {activeEntry.filmMeta.runtimeMinutes && (
                          <div>
                            <p className="text-xs text-ink-subtle dark:text-[#9E978D] mb-0.5">
                              Хронометраж
                            </p>
                            <p className="font-semibold text-ink dark:text-cream inline-flex items-center gap-1 tabular-nums">
                              <Clock className="w-3.5 h-3.5 text-ink-subtle" />
                              <span>{formatRuntimeUk(activeEntry.filmMeta.runtimeMinutes)}</span>
                            </p>
                          </div>
                        )}
                        {activeEntry.filmMeta.watchFormat && (
                          <div>
                            <p className="text-xs text-ink-subtle dark:text-[#9E978D] mb-0.5">
                              Формат перегляду
                            </p>
                            <p className="font-semibold text-ink dark:text-cream">
                              {activeEntry.filmMeta.watchFormat}
                            </p>
                          </div>
                        )}
                        {typeof activeEntry.filmMeta.rating === 'number' && (
                          <div>
                            <p className="text-xs text-ink-subtle dark:text-[#9E978D] mb-0.5">
                              Оцінка БДК
                            </p>
                            <p className="font-mono font-semibold text-[#B45309] dark:text-[#FDE68A] inline-flex items-center gap-1 tabular-nums">
                              <Star className="w-3.5 h-3.5 fill-[#FACC15] text-[#FACC15]" />
                              <span>{activeEntry.filmMeta.rating.toFixed(1)} / 5</span>
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Spoiler Gate or Essay Body */}
                    {isSpoilerGated ? (
                      <div className="my-8 py-10 px-6 rounded-2xl bg-paper-warm/60 dark:bg-night-card text-center space-y-3">
                        <ShieldAlert
                          className="w-7 h-7 text-amber-600 dark:text-amber-300 mx-auto"
                          strokeWidth={1.7}
                        />
                        <h4 className="text-base font-semibold text-ink dark:text-cream">
                          Ця рецензія містить важливі сюжетні деталі
                        </h4>
                        <p className="text-xs sm:text-sm text-ink-muted dark:text-sandstone-light max-w-md mx-auto leading-relaxed">
                          Якщо ви ще не дивилися стрічку й хочете зберегти інтригу, можете зберегти розбір у закладки та повернутися після перегляду.
                        </p>
                        <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5">
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedSpoilerIds((prev) => ({
                                ...prev,
                                [activePost.id]: true,
                              }))
                            }
                            className="px-4 py-2 rounded-lg bg-ink dark:bg-cream text-white dark:text-night text-xs font-semibold cursor-pointer hover:opacity-90 transition-opacity"
                          >
                            Показати рецензію зі спойлерами
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!savedSet.has(activePost.id)) {
                                toggleSavePost(activePost.id);
                              }
                            }}
                            className="btn-editorial-secondary text-xs"
                          >
                            <BookmarkBloomIcon
                              saved={savedSet.has(activePost.id)}
                              bloomKey={bookmarkBloom.postId === activePost.id ? bookmarkBloom.key : 0}
                              phase={bookmarkBloom.postId === activePost.id ? bookmarkBloom.phase : 'idle'}
                              className="w-3.5 h-3.5"
                              strokeWidth={1.85}
                            />
                            <span>
                              {savedSet.has(activePost.id)
                                ? 'Збережено у закладки'
                                : 'Зберегти на потім'}
                            </span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        className={`py-8 max-w-[65ch] mx-auto text-ink dark:text-[#E5E2DA] space-y-6 leading-[1.82] transition-all ${
                          largeText ? 'text-lg' : 'text-base'
                        }`}
                      >
                        {loadingPostId === activePost.id && activePost.contentTruncated && (
                          <div className="flex items-center gap-2 text-xs text-ink-subtle dark:text-sandstone-light">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Завантаження повного тексту...</span>
                          </div>
                        )}
                        {activeBlocks.map((block, index) => {
                          if (block.type === 'paragraph') {
                            const isPullQuote = block.text.trim().startsWith('>');
                            if (isPullQuote) {
                              const quoteText = block.text.replace(/^>\s*/gm, '').trim();
                              return (
                                <blockquote
                                  key={`q-${index}`}
                                  className="my-7 py-4 px-5 sm:px-7 rounded-xl bg-paper-warm/55 dark:bg-night-card text-center space-y-2"
                                >
                                  <Quote
                                    className="w-4 h-4 text-cinema-red mx-auto opacity-80"
                                    strokeWidth={1.75}
                                  />
                                  <p className="font-editorial-display italic text-xl sm:text-2xl text-ink dark:text-cream leading-relaxed whitespace-pre-line">
                                    {quoteText}
                                  </p>
                                </blockquote>
                              );
                            }
                            return (
                              <p key={`p-${index}`} className="whitespace-pre-line">
                                {block.text}
                              </p>
                            );
                          }
                          if (block.type === 'photo') {
                            const photoIdx = activePhotos.findIndex((p) => p.id === block.item.id);
                            return (
                              <figure key={`img-${block.item.id}-${index}`} className="my-7 space-y-2">
                                <button
                                  type="button"
                                  onClick={() => setZoomedPhotoIndex(photoIdx >= 0 ? photoIdx : 0)}
                                  className="group relative block w-full overflow-hidden rounded-2xl bg-paper-warm/70 dark:bg-night-card cursor-zoom-in shadow-md"
                                  aria-label={block.item.caption || 'Збільшити кадр'}
                                >
                                  <img
                                    src={block.item.url}
                                    alt={block.item.caption || activePost.title}
                                    width={800}
                                    height={540}
                                    loading="lazy"
                                    decoding="async"
                                    referrerPolicy="no-referrer"
                                    className="w-full max-h-[540px] object-contain mx-auto block"
                                  />
                                  <span className="absolute right-3 bottom-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-black/70 text-white text-xs font-medium opacity-0 group-hover:opacity-100 transition-opacity">
                                    <ZoomIn className="w-3.5 h-3.5" />
                                    <span>Кадр у повному розмірі</span>
                                  </span>
                                </button>
                                {block.item.caption && (
                                  <figcaption className="text-xs text-ink-muted dark:text-sandstone-light text-center leading-relaxed">
                                    {block.item.caption}
                                  </figcaption>
                                )}
                              </figure>
                            );
                          }
                          if (block.type === 'youtube') {
                            return (
                              <BlogYouTubeVideoCard
                                key={`yt-${block.item.id}-${index}`}
                                video={block.item}
                              />
                            );
                          }
                          return (
                            <BlogSoundCloudTrackCard
                              key={`sc-${block.item.id}-${index}`}
                              track={block.item}
                              isActive={playingTrackId === block.item.id}
                              onActivate={(id) => setPlayingTrackId(id)}
                              onDeactivate={(id) =>
                                setPlayingTrackId((prev) => (prev === id ? null : prev))
                              }
                            />
                          );
                        })}

                        {/* Author's Verdict Summary */}
                        {activeEntry.filmMeta?.verdict && (
                          <div className="mt-8 p-5 rounded-xl bg-paper-warm/70 dark:bg-night-card space-y-1.5">
                            <p className="text-xs font-semibold text-cinema-red-hover dark:text-[#FDA4AF]">
                              Підсумок БДК
                            </p>
                            <p className="font-editorial-display text-lg sm:text-xl italic text-ink dark:text-cream leading-snug">
                              «{activeEntry.filmMeta.verdict}»
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Modal Footer with Share & Prev/Next Review Navigation */}
                    <div className="pt-6 border-t border-paper-warm dark:border-night-elevated space-y-4">
                      {(prevEntry || nextEntry) && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {prevEntry ? (
                            <button
                              type="button"
                              onClick={() => handleOpenPost(prevEntry.post)}
                              className="p-3 rounded-xl bg-paper-warm/60 dark:bg-night-card hover:bg-paper-warm dark:hover:bg-night-elevated text-left transition-colors cursor-pointer group"
                            >
                              <span className="inline-flex items-center gap-1 text-xs text-ink-subtle dark:text-[#9E978D]">
                                <ArrowLeft className="w-3 h-3 group-hover:-translate-x-0.5 transition-transform" />
                                <span>Попередня рецензія</span>
                              </span>
                              <p className="mt-0.5 text-xs font-semibold text-ink dark:text-cream truncate">
                                {prevEntry.post.title}
                              </p>
                            </button>
                          ) : (
                            <div />
                          )}

                          {nextEntry && (
                            <button
                              type="button"
                              onClick={() => handleOpenPost(nextEntry.post)}
                              className="p-3 rounded-xl bg-paper-warm/60 dark:bg-night-card hover:bg-paper-warm dark:hover:bg-night-elevated text-right transition-colors cursor-pointer group"
                            >
                              <span className="inline-flex items-center gap-1 text-xs text-ink-subtle dark:text-[#9E978D]">
                                <span>Наступна рецензія</span>
                                <ArrowRight className="w-3 h-3 group-hover:translate-x-0.5 transition-transform" />
                              </span>
                              <p className="mt-0.5 text-xs font-semibold text-ink dark:text-cream truncate">
                                {nextEntry.post.title}
                              </p>
                            </button>
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <ShareButton
                          title={`${activePost.title} — БДК (Будда дивиться кіно)`}
                          text={`«${activePost.title}» — рецензія в БДК (Будда дивиться кіно)`}
                          url={getBlogShareUrl(activePost.id)}
                          variant="button"
                        />

                        <button
                          type="button"
                          onClick={handleClosePost}
                          className="btn-editorial-ink px-5 py-2.5 text-xs font-semibold"
                        >
                          Закрити
                        </button>
                      </div>
                    </div>
                  </div>
                </m.div>
              </m.div>
            )}
          </AnimatePresence>,
          document.body
        )}

      {/* Photo Lightbox with Gallery Controls */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {zoomedPhoto && (
              <m.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed inset-0 z-[60] bg-black/94 flex flex-col items-center justify-center p-4 sm:p-6"
                onClick={() => setZoomedPhotoIndex(null)}
                role="dialog"
                aria-modal="true"
                aria-label="Перегляд кадру з фільму"
              >
                <button
                  type="button"
                  onClick={() => setZoomedPhotoIndex(null)}
                  aria-label="Закрити перегляд кадру"
                  className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center cursor-pointer transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>

                {activePhotos.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setZoomedPhotoIndex((prev) =>
                          prev === null
                            ? 0
                            : (prev - 1 + activePhotos.length) % activePhotos.length
                        );
                      }}
                      aria-label="Попередній кадр"
                      className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center cursor-pointer transition-colors"
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setZoomedPhotoIndex((prev) =>
                          prev === null ? 0 : (prev + 1) % activePhotos.length
                        );
                      }}
                      aria-label="Наступний кадр"
                      className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center cursor-pointer transition-colors"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                  </>
                )}

                <img
                  src={zoomedPhoto.url}
                  alt={zoomedPhoto.caption || 'Кадр з фільму'}
                  width={1200}
                  height={800}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onClick={(e) => e.stopPropagation()}
                  className="max-w-full max-h-[82vh] object-contain rounded-xl shadow-2xl"
                />

                <div
                  onClick={(e) => e.stopPropagation()}
                  className="mt-3 text-center space-y-1 max-w-2xl"
                >
                  {zoomedPhoto.caption && (
                    <p className="text-sm text-white/90">{zoomedPhoto.caption}</p>
                  )}
                  {activePhotos.length > 1 && zoomedPhotoIndex !== null && (
                    <p className="font-mono text-xs text-white/55 tabular-nums">
                      Кадр {zoomedPhotoIndex + 1} з {activePhotos.length}
                    </p>
                  )}
                </div>
              </m.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </section>
  );
});
