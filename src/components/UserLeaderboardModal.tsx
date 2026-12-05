import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Flame, Heart, Trophy, User, X, Trash2 } from 'lucide-react';
import { List, useDynamicRowHeight, type RowComponentProps } from 'react-window';
import type { UserLeaderboardResponse } from '../types.ts';
import { LEADERBOARD_REFRESH_EVENT } from '../utils/pendingPayments.ts';
import {
  extractSafeApiError,
  fetchJsonWithRetry,
} from '../utils/safeFetchJson.ts';
import { UserRankBadges } from './UserRankBadges.tsx';

interface UserLeaderboardModalProps {
  isOpen: boolean;
  onClose: () => void;
  guestUser?: {
    uid: string;
    firebaseUid?: string;
    displayName?: string;
    guestToken?: string;
    isAdmin?: boolean;
  } | null;
  isAdmin?: boolean;
  getAdminToken?: (forceRefresh?: boolean) => Promise<string | null>;
  getGuestToken?: (forceRefresh?: boolean) => Promise<string | null>;
  authToken?: string | null;
}

type ActiveLeaderboardTab = 'activity' | 'donors';

function formatPointsLabel(points: number): string {
  const abs = Math.abs(Math.round(points));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${abs} балів`;
  if (mod10 === 1) return `${abs} бал`;
  if (mod10 >= 2 && mod10 <= 4) return `${abs} бали`;
  return `${abs} балів`;
}

function LeaderboardAvatar({ photoUrl }: { photoUrl?: string }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [photoUrl]);

  return (
    <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-night-elevated flex items-center justify-center overflow-hidden text-silver font-semibold text-xs shrink-0">
      {photoUrl && !failed ? (
        <img
          src={photoUrl}
          alt=""
          width={32}
          height={32}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <User className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
      )}
    </div>
  );
}

type ActivityEntry = UserLeaderboardResponse['activity'][number];
type DonorEntry = UserLeaderboardResponse['donors'][number];

const ActivityLeaderboardRow = memo(function ActivityLeaderboardRow({
  item,
  isCurrent,
}: {
  item: ActivityEntry;
  isCurrent: boolean;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-2 p-2.5 sm:p-3 rounded-xl transition-all ${
        isCurrent ? 'bg-night-elevated' : 'bg-night-card'
      }`}
    >
      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
        <span
          className={`w-6 h-6 sm:w-7 sm:h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
            item.rank === 1
              ? 'bg-amber-500 text-white shadow-sm'
              : item.rank === 2
              ? 'bg-slate-400 text-white'
              : item.rank === 3
              ? 'bg-amber-700 text-white'
              : 'bg-white/10 text-paper'
          }`}
        >
          {item.rank}
        </span>
        <LeaderboardAvatar photoUrl={item.photoUrl} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <p className="text-xs sm:text-sm font-semibold text-paper truncate max-w-full">
              {item.displayName}
            </p>
            <UserRankBadges badges={item.badges} size="xs" />
            {isCurrent && (
              <span className="text-xs px-1.5 py-0.5 rounded bg-silver text-night font-medium shrink-0">
                Ви
              </span>
            )}
          </div>
          <p className="text-xs text-paper/60 truncate">
            Коментарі: {item.commentsCount} · Вподобайки: {item.likesCount} · Покупки: {item.purchasesCount} · Твори: {item.publishedWorksCount ?? 0}
          </p>
        </div>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-xs sm:text-sm font-bold text-silver whitespace-nowrap tabular-nums">
          {formatPointsLabel(item.points)}
        </p>
      </div>
    </div>
  );
});

interface VirtualActivityRowData {
  entries: ActivityEntry[];
  currentUserUid?: string;
  guestUid?: string;
  guestFirebaseUid?: string;
}

function VirtualActivityRow({
  ariaAttributes,
  index,
  style,
  entries,
  currentUserUid,
  guestUid,
  guestFirebaseUid,
}: RowComponentProps<VirtualActivityRowData>): ReactElement | null {
  const item = entries[index];
  if (!item) return null;
  const isCurrent = Boolean(
    (currentUserUid && currentUserUid === item.uid) ||
      (guestUid && guestUid === item.uid) ||
      (guestFirebaseUid && guestFirebaseUid === item.uid)
  );
  return (
    <div {...ariaAttributes} style={style}>
      <div className="pb-2">
        <ActivityLeaderboardRow item={item} isCurrent={isCurrent} />
      </div>
    </div>
  );
}

const DonorLeaderboardRow = memo(function DonorLeaderboardRow({
  item,
  formattedDate,
  isAdmin,
  isConfirming,
  onDelete,
}: {
  item: DonorEntry;
  formattedDate: string;
  isAdmin: boolean;
  isConfirming: boolean;
  onDelete: (donationId: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 p-2.5 sm:p-3 rounded-xl bg-night-card">
      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
        <span
          className={`w-6 h-6 sm:w-7 sm:h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
            item.rank === 1
              ? 'bg-amber-500 text-white shadow-sm'
              : item.rank === 2
              ? 'bg-slate-400 text-white'
              : item.rank === 3
              ? 'bg-amber-700 text-white'
              : 'bg-white/10 text-paper'
          }`}
        >
          {item.rank}
        </span>
        <LeaderboardAvatar photoUrl={item.photoUrl} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <p className="text-xs sm:text-sm font-semibold text-paper truncate max-w-full">
              {item.displayName}
            </p>
            <UserRankBadges badges={item.badges} size="xs" />
          </div>
          <p className="text-xs text-paper/60 truncate">
            Донатів: {item.donationsCount} · {formattedDate}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
        <p className="text-xs sm:text-sm font-bold text-silver whitespace-nowrap tabular-nums">
          {item.totalAmountUah.toLocaleString('uk-UA')} ₴
        </p>
        {isAdmin && (
          <button
            type="button"
            onClick={() => onDelete(item.id)}
            className={`px-1.5 py-1 rounded-lg transition-colors cursor-pointer ${
              isConfirming
                ? 'bg-red-500 text-white text-xs font-semibold'
                : 'text-red-400 hover:bg-red-500/10'
            }`}
            title={isConfirming ? 'Натисніть ще раз для підтвердження' : 'Видалити запис донату'}
          >
            {isConfirming ? 'Видалити?' : <Trash2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />}
          </button>
        )}
      </div>
    </div>
  );
});

export const UserLeaderboardModal = memo(function UserLeaderboardModal({
  isOpen,
  onClose,
  guestUser,
  isAdmin = false,
  getAdminToken,
  getGuestToken,
  authToken,
}: UserLeaderboardModalProps) {
  const [activeTab, setActiveTab] = useState<ActiveLeaderboardTab>('activity');
  const [data, setData] = useState<UserLeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmResetLeaderboard, setConfirmResetLeaderboard] = useState(false);
  const [resettingLeaderboard, setResettingLeaderboard] = useState(false);

  const getGuestTokenRef = useRef(getGuestToken);
  getGuestTokenRef.current = getGuestToken;
  const authTokenRef = useRef(authToken);
  authTokenRef.current = authToken;

  const fetchLeaderboard = useCallback(async () => {
    try {
      setLoading(true);
      const token = (await getGuestTokenRef.current?.().catch(() => null)) || authTokenRef.current;

      try {
        const rawIntent = localStorage.getItem('dankiv_pending_monobank_intent');
        if (rawIntent) {
          const parsed = JSON.parse(rawIntent) as {
            intentId?: string;
            checkToken?: string;
            createdAtMs?: number;
            donorName?: string;
            isAnonymous?: boolean;
          };
          if (
            parsed?.intentId &&
            typeof parsed.createdAtMs === 'number' &&
            Date.now() - parsed.createdAtMs < 60 * 60 * 1000
          ) {
            const checkHeaders: Record<string, string> = {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
            };
            if (token) checkHeaders['Authorization'] = `Bearer ${token}`;
            const checkResult = await fetchJsonWithRetry<{ status?: string }>(
              '/api/monobank/jar/check',
              {
                method: 'POST',
                credentials: 'include',
                retries: 1,
                headers: checkHeaders,
                body: JSON.stringify({
                  intentId: parsed.intentId,
                  ...(typeof parsed.checkToken === 'string' && parsed.checkToken
                    ? { checkToken: parsed.checkToken }
                    : {}),
                  ...(parsed.isAnonymous ? {} : { donorName: parsed.donorName }),
                  isAnonymous: Boolean(parsed.isAnonymous),
                  manual: true,
                }),
              }
            ).catch(() => null);
            if (checkResult?.ok) {
              const checkData = checkResult.data;
              if (checkData?.status === 'credited' || checkData?.status === 'expired') {
                localStorage.removeItem('dankiv_pending_monobank_intent');
              }
            }
          } else {
            localStorage.removeItem('dankiv_pending_monobank_intent');
          }
        }
      } catch {
        // Ignore transient jar check / storage errors
      }

      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const result = await fetchJsonWithRetry<UserLeaderboardResponse>('/api/leaderboard', {
        headers,
        credentials: 'include',
        cache: 'no-store',
        retries: 2,
      });
      if (!result.ok || !result.data) {
        throw new Error(extractSafeApiError(result, 'Помилка завантаження рейтингу'));
      }
      setData(result.data);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Не вдалося завантажити дані');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      void fetchLeaderboard();
      const onRefresh = () => {
        void fetchLeaderboard();
      };
      window.addEventListener(LEADERBOARD_REFRESH_EVENT, onRefresh);
      const interval = window.setInterval(() => {
        void fetchLeaderboard();
      }, 15000);
      return () => {
        window.removeEventListener(LEADERBOARD_REFRESH_EVENT, onRefresh);
        window.clearInterval(interval);
      };
    }
    setConfirmDeleteId(null);
    setConfirmResetLeaderboard(false);
  }, [isOpen, fetchLeaderboard]);

  const handleResetLeaderboard = async () => {
    if (!isAdmin || resettingLeaderboard) return;
    try {
      setResettingLeaderboard(true);
      setError(null);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      const resolvedAdminToken = (await getAdminToken?.(true)) || (await getAdminToken?.()) || authToken;
      if (resolvedAdminToken) headers['Authorization'] = `Bearer ${resolvedAdminToken}`;
      if (guestUser?.guestToken) headers['X-Guest-Token'] = guestUser.guestToken;

      const res = await fetch('/api/author/leaderboard/reset-activity', {
        method: 'POST',
        credentials: 'include',
        headers,
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errBody?.error || 'Не вдалося очистити рейтинг');
      }
      setConfirmResetLeaderboard(false);
      setConfirmDeleteId(null);
      window.dispatchEvent(new CustomEvent(LEADERBOARD_REFRESH_EVENT));
      await fetchLeaderboard();
    } catch (err: any) {
      setError(err?.message || 'Помилка очищення рейтингу');
    } finally {
      setResettingLeaderboard(false);
    }
  };

  const handleDeleteDonor = async (donationId: string) => {
    if (confirmDeleteId !== donationId) {
      setConfirmDeleteId(donationId);
      return;
    }
    try {
      setError(null);
      const headers: Record<string, string> = {};
      const resolvedAdminToken = (await getAdminToken?.()) || authToken;
      if (resolvedAdminToken) headers['Authorization'] = `Bearer ${resolvedAdminToken}`;
      if (guestUser?.guestToken) headers['X-Guest-Token'] = guestUser.guestToken;

      const res = await fetch(`/api/author/donations/${donationId}`, {
        method: 'DELETE',
        headers,
      });
      if (!res.ok) throw new Error('Не вдалося видалити');
      setConfirmDeleteId(null);
      await fetchLeaderboard();
    } catch (err: any) {
      setError(err?.message || 'Помилка видалення');
    }
  };

  const activityEntries = data?.activity ?? [];
  const shouldVirtualizeActivity = activityEntries.length > 12;
  const activityRowHeight = useDynamicRowHeight({
    defaultRowHeight: 64,
    key: `${isOpen ? 'open' : 'closed'}-${activityEntries.length}`,
  });
  const activityRowProps = useMemo<VirtualActivityRowData>(
    () => ({
      entries: activityEntries,
      currentUserUid: data?.currentUserUid ?? undefined,
      guestUid: guestUser?.uid,
      guestFirebaseUid: guestUser?.firebaseUid,
    }),
    [activityEntries, data?.currentUserUid, guestUser?.uid, guestUser?.firebaseUid]
  );

  const handleDeleteDonorStable = useCallback(
    (donationId: string) => {
      void handleDeleteDonor(donationId);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [confirmDeleteId, authToken, getAdminToken, guestUser?.guestToken]
  );

  if (!isOpen) return null;

  const formatDate = (isoStr: string): string => {
    try {
      const d = new Date(isoStr);
      if (Number.isNaN(d.getTime())) return isoStr;
      return d.toLocaleDateString('uk-UA', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    } catch {
      return isoStr;
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-black/65 backdrop-blur-xs animate-fadeIn"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-xl bg-night-panel rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] sm:max-h-[88vh]"
      >
        {/* Header */}
        <div className="px-4 py-3.5 sm:px-6 sm:py-5 flex items-center justify-between gap-2 bg-night-card">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-night-elevated flex items-center justify-center text-silver shrink-0">
              <Trophy className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-paper tracking-tight truncate">
                Рейтинг учасників
              </h2>
              <p className="text-xs text-parchment truncate">
                Всього учасників: {data?.totalRegisteredUsers || 0}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {isAdmin && (
              <button
                type="button"
                onClick={() => setConfirmResetLeaderboard((prev) => !prev)}
                disabled={resettingLeaderboard}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                  confirmResetLeaderboard
                    ? 'bg-red-500/20 text-red-300'
                    : 'bg-white/5 hover:bg-red-500/15 text-paper/70 hover:text-red-300'
                }`}
                title="Очистити рейтинг активності та донатів"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>Очистити</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl hover:bg-white/10 flex items-center justify-center text-paper/70 transition-colors cursor-pointer shrink-0"
              aria-label="Закрити"
            >
              <X className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="grid grid-cols-2 p-1.5 sm:p-2 gap-1.5 bg-night-card border-t border-white/5">
          <button
            type="button"
            onClick={() => setActiveTab('activity')}
            className={`py-2 px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'activity'
                ? 'bg-silver text-night shadow-sm'
                : 'text-paper/70 hover:bg-white/5'
            }`}
          >
            <Flame className="w-3.5 h-3.5 shrink-0" />
            <span>Активність</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('donors')}
            className={`py-2 px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'donors'
                ? 'bg-silver text-night shadow-sm'
                : 'text-paper/70 hover:bg-white/5'
            }`}
          >
            <Heart className="w-3.5 h-3.5 shrink-0" />
            <span>Донатери</span>
          </button>
        </div>

        {isAdmin && confirmResetLeaderboard && (
          <div className="px-4 py-2.5 bg-red-500/10 border-t border-red-500/20 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-red-200/90 leading-snug">
              Очистити рейтинг активності та донатів? Замовлення й твори збережуться.
            </span>
            <div className="flex items-center gap-1.5 shrink-0 ml-auto">
              <button
                type="button"
                onClick={() => void handleResetLeaderboard()}
                disabled={resettingLeaderboard}
                className="px-2.5 py-1 rounded-md bg-red-500/80 hover:bg-red-500 text-white font-semibold transition-colors cursor-pointer disabled:opacity-50"
              >
                {resettingLeaderboard ? 'Очищення...' : 'Так, очистити'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmResetLeaderboard(false)}
                disabled={resettingLeaderboard}
                className="px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/15 text-paper/80 font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                Скасувати
              </button>
            </div>
          </div>
        )}

        {/* Content body */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden p-3 sm:p-4 space-y-2.5">
          {loading && !data && (
            <div className="py-12 text-center text-sm text-parchment animate-pulse">
              Завантаження рейтингу...
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-red-500/10 text-red-400 text-xs sm:text-sm text-center">
              {error}
            </div>
          )}

          {data && activeTab === 'activity' && (
            <div className="space-y-2">
              <p className="text-xs text-paper/65 px-1 mb-1.5 leading-relaxed font-medium">
                Коментар, вподобайка, опублікований твір чи покупка в Прозі або Крамниці = 1 бал
              </p>
              {activityEntries.length === 0 ? (
                <div className="py-10 text-center text-sm text-paper/50">
                  Ще немає активності учасників
                </div>
              ) : shouldVirtualizeActivity ? (
                <div className="h-[min(56dvh,440px)] w-full overflow-hidden">
                  <List
                    rowCount={activityEntries.length}
                    rowHeight={activityRowHeight}
                    rowComponent={VirtualActivityRow}
                    rowProps={activityRowProps}
                    overscanCount={5}
                    className="h-full w-full overflow-x-hidden pr-0.5"
                  />
                </div>
              ) : (
                activityEntries.map((item) => {
                  const isCurrent = Boolean(
                    (data.currentUserUid && data.currentUserUid === item.uid) ||
                      (guestUser?.uid && guestUser.uid === item.uid) ||
                      (guestUser?.firebaseUid && guestUser.firebaseUid === item.uid)
                  );
                  return (
                    <ActivityLeaderboardRow
                      key={item.uid}
                      item={item}
                      isCurrent={isCurrent}
                    />
                  );
                })
              )}
            </div>
          )}

          {data && activeTab === 'donors' && (
            <div className="space-y-2.5 sm:space-y-3">
              <div className="px-1">
                <p className="text-xs text-paper/60">
                  Топ-20 меценатів та донатерів проєкту:
                </p>
              </div>

              {data.donors.length === 0 ? (
                <div className="py-10 text-center text-sm text-paper/50">
                  Ще немає зареєстрованих донатів
                </div>
              ) : (
                data.donors.map((item) => (
                  <DonorLeaderboardRow
                    key={item.id}
                    item={item}
                    formattedDate={formatDate(item.lastDonatedAt)}
                    isAdmin={isAdmin}
                    isConfirming={confirmDeleteId === item.id}
                    onDelete={handleDeleteDonorStable}
                  />
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
