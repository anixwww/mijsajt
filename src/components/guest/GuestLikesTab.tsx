import { memo, useCallback, useMemo, type ReactElement } from 'react';
import { ArrowUpRight, Heart } from 'lucide-react';
import { List, type RowComponentProps } from 'react-window';
import type { Poem } from '../../types.ts';

const LikedPoemRow = memo(function LikedPoemRow({
  poem,
  onSelectPoem,
}: {
  poem: Poem;
  onSelectPoem: (poemId: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelectPoem(poem.id)}
      className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white dark:bg-night-card hover:bg-paper-warm dark:hover:bg-night-elevated text-left transition-colors cursor-pointer group"
    >
      <div className="min-w-0">
        <p className="text-xs font-medium text-ink dark:text-cream truncate">
          {poem.title}
        </p>
        <p className="text-[10px] text-ink-muted dark:text-parchment truncate">
          {poem.cycle}
        </p>
      </div>
      <ArrowUpRight className="w-3.5 h-3.5 text-ink-muted dark:text-parchment group-hover:text-ink dark:group-hover:text-cream shrink-0" />
    </button>
  );
});

interface VirtualLikedPoemRowData {
  poems: Poem[];
  onSelectPoem: (poemId: string) => void;
}

function VirtualLikedPoemRow({
  ariaAttributes,
  index,
  style,
  poems,
  onSelectPoem,
}: RowComponentProps<VirtualLikedPoemRowData>): ReactElement | null {
  const poem = poems[index];
  if (!poem) return null;
  return (
    <div {...ariaAttributes} style={style}>
      <div className="pb-1.5 pr-1">
        <LikedPoemRow poem={poem} onSelectPoem={onSelectPoem} />
      </div>
    </div>
  );
}

interface GuestLikesTabProps {
  likedPoems: Poem[];
  onOpenPoem?: (poemId: string) => void;
  onClose: () => void;
}

export const GuestLikesTab = memo(function GuestLikesTab({
  likedPoems,
  onOpenPoem,
  onClose,
}: GuestLikesTabProps) {
  const handleSelectLikedPoem = useCallback(
    (poemId: string) => {
      onOpenPoem?.(poemId);
      onClose();
    },
    [onOpenPoem, onClose]
  );

  const likedPoemRowProps = useMemo<VirtualLikedPoemRowData>(
    () => ({ poems: likedPoems, onSelectPoem: handleSelectLikedPoem }),
    [likedPoems, handleSelectLikedPoem]
  );

  return (
    <div className="space-y-2.5 pt-1">
      {likedPoems.length === 0 ? (
        <div className="py-8 text-center space-y-1.5 text-ink-muted dark:text-parchment">
          <Heart className="w-5 h-5 mx-auto opacity-40" strokeWidth={1.5} />
          <p className="text-xs">У вподобаному поки нічого немає</p>
        </div>
      ) : likedPoems.length > 8 ? (
        <div className="h-52 w-full overflow-hidden">
          <List
            rowCount={likedPoems.length}
            rowHeight={56}
            rowComponent={VirtualLikedPoemRow}
            rowProps={likedPoemRowProps}
            overscanCount={4}
            className="h-full w-full overflow-x-hidden"
          />
        </div>
      ) : (
        <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
          {likedPoems.map((poem: Poem) => (
            <LikedPoemRow
              key={poem.id}
              poem={poem}
              onSelectPoem={handleSelectLikedPoem}
            />
          ))}
        </div>
      )}
    </div>
  );
});
