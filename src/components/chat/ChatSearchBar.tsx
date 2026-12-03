import { memo } from 'react';
import { ChevronDown, ChevronUp, History, Search, X } from 'lucide-react';

interface ChatSearchBarProps {
  searchQuery: string;
  onChangeSearchQuery: (value: string) => void;
  searchMatchCount: number;
  searchMatchCursor: number;
  onJumpToMatch: (direction: -1 | 1) => void;
  hasMoreHistory: boolean;
  loadingOlderHistory: boolean;
  onLoadOlderMessages: () => void;
  onClose: () => void;
}

export const ChatSearchBar = memo(function ChatSearchBar({
  searchQuery,
  onChangeSearchQuery,
  searchMatchCount,
  searchMatchCursor,
  onJumpToMatch,
  hasMoreHistory,
  loadingOlderHistory,
  onLoadOlderMessages,
  onClose,
}: ChatSearchBarProps) {
  return (
    <div className="px-3.5 sm:px-5 py-2 bg-night-deep/95 border-b border-white/10 flex items-center gap-2 shrink-0">
      <Search className="w-4 h-4 text-parchment/75 shrink-0" />
      <input
        type="text"
        value={searchQuery}
        onChange={(e) => onChangeSearchQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onJumpToMatch(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
        placeholder="Пошук за текстом, автором або твором..."
        autoFocus
        className="flex-1 min-w-0 py-1 bg-transparent text-xs sm:text-sm text-paper placeholder:text-ink-subtle focus:outline-none"
      />
      {searchQuery.trim() && (
        <span className="text-xs text-parchment/85 tabular-nums whitespace-nowrap shrink-0">
          {searchMatchCount > 0 ? `${searchMatchCursor + 1}/${searchMatchCount}` : '0'}
        </span>
      )}
      {searchMatchCount > 1 && (
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => onJumpToMatch(-1)}
            aria-label="Попередній збіг"
            className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-parchment hover:text-paper transition-colors cursor-pointer"
          >
            <ChevronUp className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onJumpToMatch(1)}
            aria-label="Наступний збіг"
            className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-parchment hover:text-paper transition-colors cursor-pointer"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
        </div>
      )}
      {hasMoreHistory && (
        <button
          type="button"
          onClick={onLoadOlderMessages}
          disabled={loadingOlderHistory}
          title="Завантажити раніші повідомлення для пошуку"
          className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg bg-white/[0.06] hover:bg-white/12 text-xs text-parchment hover:text-paper transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          <History className={`w-3.5 h-3.5 ${loadingOlderHistory ? 'animate-spin' : ''}`} />
          <span>{loadingOlderHistory ? 'Пошук...' : 'Раніше'}</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          if (searchQuery) {
            onChangeSearchQuery('');
          } else {
            onClose();
          }
        }}
        aria-label={searchQuery ? 'Очистити пошук' : 'Закрити пошук'}
        className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-parchment hover:text-paper transition-colors cursor-pointer shrink-0"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
});
