import { memo } from 'react';
import { Search, X } from 'lucide-react';
import type { ChatAttachmentType, ChatMessageAttachment } from '../../types.ts';
import { AttachmentBadgeIcon } from './chatHelpers.tsx';

interface ChatAttachmentPickerProps {
  attachmentTab: ChatAttachmentType;
  onChangeTab: (tab: ChatAttachmentType) => void;
  attachmentSearch: string;
  onChangeSearch: (value: string) => void;
  attachmentOptions: ChatMessageAttachment[];
  onSelectAttachment: (item: ChatMessageAttachment) => void;
  onClose: () => void;
}

export const ChatAttachmentPicker = memo(function ChatAttachmentPicker({
  attachmentTab,
  onChangeTab,
  attachmentSearch,
  onChangeSearch,
  attachmentOptions,
  onSelectAttachment,
  onClose,
}: ChatAttachmentPickerProps) {
  return (
    <div className="rounded-xl bg-night-deep border border-white/12 p-3 space-y-2.5 shadow-xl">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/10">
          {(
            [
              { id: 'poem', label: 'Вірші' },
              { id: 'prose', label: 'Проза' },
              { id: 'radio', label: 'Пісні' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeTab(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                attachmentTab === tab.id
                  ? 'bg-silver text-night'
                  : 'text-parchment hover:text-paper hover:bg-white/[0.06]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрити вибір вкладення"
          className="w-8 h-8 rounded-lg text-parchment hover:text-paper hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="relative flex items-center">
        <Search className="w-3.5 h-3.5 text-parchment/70 absolute left-3 pointer-events-none" />
        <input
          type="text"
          value={attachmentSearch}
          onChange={(e) => onChangeSearch(e.target.value)}
          placeholder="Знайти за назвою або автором..."
          autoFocus
          className="w-full pl-8 pr-3 py-2 rounded-lg bg-night-card border border-white/5 focus:border-white/20 text-xs sm:text-sm text-paper placeholder:text-ink-subtle focus:outline-none transition-colors"
        />
      </div>

      <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
        {attachmentOptions.length === 0 ? (
          <p className="text-xs text-parchment/70 py-4 text-center">Нічого не знайдено</p>
        ) : (
          attachmentOptions.map((item) => (
            <button
              key={`${item.type}:${item.id}`}
              type="button"
              onClick={() => onSelectAttachment(item)}
              className="w-full px-2.5 py-2 rounded-lg hover:bg-white/[0.07] flex items-center gap-2.5 text-left transition-colors cursor-pointer"
            >
              <span className="w-8 h-8 rounded-lg bg-white/[0.05] flex items-center justify-center shrink-0">
                <AttachmentBadgeIcon type={item.type} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs sm:text-[13px] font-medium text-paper truncate">
                  {item.title}
                </p>
                {item.subtitle && (
                  <p className="text-[11px] text-parchment/75 truncate">{item.subtitle}</p>
                )}
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  );
});
