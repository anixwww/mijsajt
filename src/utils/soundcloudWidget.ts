export interface SCPlayProgressPayload {
  currentPosition: number;
  loadedProgress: number;
  relativePosition: number;
}

export interface SCCurrentSound {
  id?: number;
  title?: string;
  duration?: number;
  waveform_url?: string;
  artwork_url?: string;
}

export interface SCWidgetInstance {
  bind: (eventName: string, listener: (payload?: unknown) => void) => void;
  unbind: (eventName: string) => void;
  load: (
    url: string,
    options?: {
      auto_play?: boolean;
      buying?: boolean;
      sharing?: boolean;
      download?: boolean;
      show_artwork?: boolean;
      show_playcount?: boolean;
      show_user?: boolean;
      hide_related?: boolean;
      show_comments?: boolean;
      show_reposts?: boolean;
      show_teaser?: boolean;
      visual?: boolean;
      callback?: () => void;
    }
  ) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seekTo: (milliseconds: number) => void;
  setVolume: (volume: number) => void;
  getVolume: (callback: (volume: number) => void) => void;
  getDuration: (callback: (durationMs: number) => void) => void;
  getPosition: (callback: (positionMs: number) => void) => void;
  getCurrentSound: (callback: (sound: SCCurrentSound | null) => void) => void;
  isPaused: (callback: (paused: boolean) => void) => void;
}

export interface SCWidgetNamespace {
  (iframeOrId: HTMLIFrameElement | string): SCWidgetInstance;
  Events: {
    READY: string;
    PLAY: string;
    PAUSE: string;
    FINISH: string;
    PLAY_PROGRESS: string;
    SEEK: string;
    ERROR: string;
  };
}

declare global {
  interface Window {
    SC?: {
      Widget?: SCWidgetNamespace;
    };
  }
}

let scApiPromise: Promise<SCWidgetNamespace> | null = null;

export function getLoadedSoundCloudWidgetApi(): SCWidgetNamespace | null {
  if (typeof window === 'undefined') return null;
  return window.SC?.Widget ?? null;
}

export function loadSoundCloudWidgetApi(): Promise<SCWidgetNamespace> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('SoundCloud Widget API is browser-only.'));
  }
  if (window.SC?.Widget) {
    return Promise.resolve(window.SC.Widget);
  }
  if (scApiPromise) {
    return scApiPromise;
  }

  scApiPromise = new Promise<SCWidgetNamespace>((resolve, reject) => {
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[data-sc-widget-api="true"]'
    );
    if (existingScript) {
      if (existingScript.dataset.scLoaded === 'true') {
        if (window.SC?.Widget) {
          resolve(window.SC.Widget);
          return;
        }
        existingScript.remove();
      } else if (existingScript.dataset.scError === 'true') {
        existingScript.remove();
      } else {
        const timer = window.setTimeout(() => {
          scApiPromise = null;
          reject(new Error('Час очікування SoundCloud Widget API вичерпано.'));
        }, 10000);
        const checkReady = () => {
          window.clearTimeout(timer);
          if (window.SC?.Widget) {
            resolve(window.SC.Widget);
            return;
          }
          scApiPromise = null;
          reject(new Error('Не вдалося ініціалізувати SoundCloud Widget API.'));
        };
        existingScript.addEventListener('load', checkReady, { once: true });
        existingScript.addEventListener(
          'error',
          () => {
            window.clearTimeout(timer);
            scApiPromise = null;
            reject(new Error('Помилка завантаження SoundCloud Widget API.'));
          },
          { once: true }
        );
        return;
      }
    }

    const script = document.createElement('script');
    script.src = 'https://w.soundcloud.com/player/api.js';
    script.async = true;
    script.setAttribute('data-sc-widget-api', 'true');
    const timer = window.setTimeout(() => {
      scApiPromise = null;
      reject(new Error('Час очікування завантаження плеєра SoundCloud вичерпано.'));
    }, 10000);
    script.onload = () => {
      window.clearTimeout(timer);
      script.dataset.scLoaded = 'true';
      if (window.SC?.Widget) {
        resolve(window.SC.Widget);
      } else {
        scApiPromise = null;
        reject(new Error('SoundCloud Widget API недоступний після завантаження.'));
      }
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      script.dataset.scError = 'true';
      scApiPromise = null;
      reject(new Error('Не вдалося завантажити плеєр SoundCloud.'));
    };
    document.head.appendChild(script);
  });

  return scApiPromise;
}

export function preloadSoundCloudWidgetApi(): void {
  if (typeof window === 'undefined') return;
  void loadSoundCloudWidgetApi().catch(() => {});
}

const ALLOWED_EMBED_HOSTS = new Set([
  'api.soundcloud.com',
  'w.soundcloud.com',
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
]);

export function unwrapSoundCloudTrackUrl(embedTargetUrl: string): string | null {
  try {
    let parsed = new URL(embedTargetUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    parsed.protocol = 'https:';
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_EMBED_HOSTS.has(host)) return null;

    // Unwrap already-wrapped SoundCloud player URLs so we never double-wrap
    if (host === 'w.soundcloud.com' && parsed.pathname.startsWith('/player')) {
      const innerUrl = parsed.searchParams.get('url');
      if (!innerUrl) return null;
      const innerParsed = new URL(innerUrl);
      innerParsed.protocol = 'https:';
      if (!ALLOWED_EMBED_HOSTS.has(innerParsed.hostname.toLowerCase())) return null;
      parsed = innerParsed;
    }

    if (parsed.hostname.toLowerCase() === 'm.soundcloud.com') {
      parsed.hostname = 'soundcloud.com';
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

export function getSoundCloudPlayerSrc(embedTargetUrl: string, autoPlay = false): string | null {
  const cleanUrl = unwrapSoundCloudTrackUrl(embedTargetUrl);
  if (!cleanUrl) return null;

  const params = new URLSearchParams({
    url: cleanUrl,
    auto_play: autoPlay ? 'true' : 'false',
    hide_related: 'true',
    show_comments: 'false',
    show_user: 'true',
    show_reposts: 'false',
    show_teaser: 'false',
    show_artwork: 'true',
    visual: 'false',
    buying: 'false',
    sharing: 'false',
    download: 'false',
  });
  return `https://w.soundcloud.com/player/?${params.toString()}`;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
