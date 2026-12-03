import { useAuthStore } from '../store/useAuthStore.ts';
import { useCatalogStore, writeCachedHomeShell } from '../store/useCatalogStore.ts';
import { useRadioStore } from '../store/useRadioStore.ts';
import type {
  CatalogMeResponse,
  CatalogResponse,
  ChatAttachmentType,
  ChatMessageAttachment,
  GlobalChatMessage,
} from '../types.ts';

let inFlightCatalogRefresh: Promise<void> | null = null;

export async function refreshCatalogSnapshot(): Promise<void> {
  if (inFlightCatalogRefresh) {
    return inFlightCatalogRefresh;
  }

  const task = (async () => {
    try {
      const response = await fetch('/api/catalog', { cache: 'no-cache' });
      if (!response.ok) return;
      const data = (await response.json()) as CatalogResponse;
      const catalogStore = useCatalogStore.getState();
      catalogStore.setCatalog(data);
      catalogStore.setHomeShell(data);
      writeCachedHomeShell(data);

      const authState = useAuthStore.getState();
      const token = authState.guestSessionToken;
      if (authState.guestUser || token) {
        const meResponse = await fetch('/api/catalog/me', {
          credentials: 'include',
          cache: 'no-cache',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        }).catch(() => null);
        if (meResponse?.ok) {
          const meData = (await meResponse.json()) as CatalogMeResponse;
          useCatalogStore.getState().setCatalogMe(meData);
        }
      }
    } catch {
      // Ignore transient refresh failures
    } finally {
      inFlightCatalogRefresh = null;
    }
  })();

  inFlightCatalogRefresh = task;
  return task;
}

export function isCatalogItemPresent(type: ChatAttachmentType, id: string): boolean {
  const catalog = useCatalogStore.getState().catalog;
  if (type === 'poem') {
    return Boolean(catalog?.poems?.some((p) => p.id === id));
  }
  if (type === 'prose') {
    return Boolean(catalog?.prose?.some((w) => w.id === id));
  }
  if (type === 'product') {
    return Boolean(catalog?.products?.some((prod) => prod.id === id));
  }
  const firestoreTracks = useRadioStore.getState().firestoreRadioTracks;
  return Boolean(
    catalog?.radioTracks?.some((t) => t.id === id) ||
      firestoreTracks?.some((t) => t.id === id)
  );
}

export function refreshCatalogForNewsMessageIfNeeded(msg: GlobalChatMessage): void {
  if (msg.attachment && !isCatalogItemPresent(msg.attachment.type, msg.attachment.id)) {
    void refreshCatalogSnapshot();
    return;
  }
  if (
    msg.isSystem &&
    (msg.systemKind === 'new_song' ||
      msg.systemKind === 'new_poem' ||
      msg.systemKind === 'new_product')
  ) {
    void refreshCatalogSnapshot();
  }
}

export async function ensureCatalogItemReady(
  type: ChatAttachmentType,
  id: string
): Promise<void> {
  if (!isCatalogItemPresent(type, id)) {
    await refreshCatalogSnapshot();
  }
}

export async function playOrToggleChatRadioAttachment(
  attachment: ChatMessageAttachment
): Promise<void> {
  const radioState = useRadioStore.getState();
  if (radioState.radioCurrentTrackId === attachment.id) {
    radioState.handlers.togglePlay();
    return;
  }

  const findTrack = () => {
    const catalogTracks = useCatalogStore.getState().catalog?.radioTracks ?? [];
    const fsTracks = useRadioStore.getState().firestoreRadioTracks ?? [];
    return (
      catalogTracks.find((t) => t.id === attachment.id) ??
      fsTracks.find((t) => t.id === attachment.id)
    );
  };

  let track = findTrack();
  if (!track || (!track.embedTargetUrl && !track.soundcloudUrl)) {
    await refreshCatalogSnapshot();
    track = findTrack();
  }

  const handlers = useRadioStore.getState().handlers;
  handlers.selectTrack(attachment.id, true, 'all');
}
