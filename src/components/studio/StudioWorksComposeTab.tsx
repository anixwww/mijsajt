import { AlignCenter, AlignLeft, AlignRight, Plus, RotateCcw, Save, Upload } from 'lucide-react';
import type { ProseTag } from '../../types.ts';
import { PROSE_WORDS_PER_PAGE } from '../../utils/prosePagination.ts';
import {
  StudioBlogComposeMediaFields,
  StudioBlogComposeMetaFields,
} from './StudioBlogComposeFields.tsx';
import { StudioPoemComposeFields } from './StudioPoemComposeFields.tsx';
import {
  StudioProseComposeAccessFields,
  StudioProseComposeMetaFields,
} from './StudioProseComposeFields.tsx';
import { ProseTextarea } from '../ProseTextarea.tsx';
import { STUDIO_INPUT_CLASS, STUDIO_LABEL_CLASS } from './studioShared.ts';
import { importTextFileFromEvent, type WorksSubTab } from './studioWorksHelpers.ts';
import type { StudioComposeController } from './useStudioCompose.ts';

interface StudioWorksComposeTabProps {
  poemsCount: number;
  proseTags: ProseTag[];
  compose: StudioComposeController;
  uploadingNewPdf: boolean;
  onUploadProsePdfFile: (file: File) => void;
  setFeedback: (msg: string | null) => void;
  setSubTab: (tab: WorksSubTab) => void;
}

export function StudioWorksComposeTab({
  poemsCount,
  proseTags,
  compose,
  uploadingNewPdf,
  onUploadProsePdfFile,
  setFeedback,
  setSubTab,
}: StudioWorksComposeTabProps) {
  const {
    pubKind,
    setPubKind,
    pubTitle,
    setPubTitle,
    pubMeta,
    setPubMeta,
    pubContent,
    setPubContent,
    pubProsePdfMeta,
    editingBlogId,
    editingPoemId,
    pubPoemTextAlign,
    setPubPoemTextAlign,
    pubBlogMedia,
    blogParagraphs,
    resetComposeForm,
    handlePublishWork,
    hasComposeDraft,
  } = compose;

  return (
    <form
      onSubmit={handlePublishWork}
      className={`${pubKind === 'prose' ? 'max-w-4xl' : 'max-w-3xl'} space-y-5`}
    >
      {!editingBlogId && !editingPoemId && hasComposeDraft && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2 rounded-xl bg-[#EEF3E8] dark:bg-night-elevated text-xs">
          <span className="text-[#1F4229] dark:text-cream font-medium">
            Чернетку збережено автоматично — прогрес не загубиться при виході з вкладки.
          </span>
          <button
            type="button"
            onClick={() => {
              resetComposeForm();
              setFeedback('Чернетку очищено.');
            }}
            className="btn-editorial-ghost min-h-[40px] px-3 text-xs shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Очистити чернетку</span>
          </button>
        </div>
      )}
      {editingBlogId && pubKind === 'blog' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-[#EEF3E8] dark:bg-night-elevated">
          <div className="text-xs font-medium text-[#1F4229] dark:text-cream">
            Редагування рецензії в кіноблозі БДК
          </div>
          <button
            type="button"
            onClick={resetComposeForm}
            className="btn-editorial-ghost min-h-[40px] px-3 text-xs"
          >
            Скасувати редагування
          </button>
        </div>
      ) : editingPoemId && pubKind === 'poem' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-[#EEF3E8] dark:bg-night-elevated">
          <div className="text-xs font-medium text-[#1F4229] dark:text-cream">
            Редагування вірша
          </div>
          <button
            type="button"
            onClick={resetComposeForm}
            className="btn-editorial-ghost min-h-[40px] px-3 text-xs"
          >
            Скасувати редагування
          </button>
        </div>
      ) : (
        /* Kind Switcher */
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'poem', label: 'Вірш' },
              { id: 'prose', label: 'Проза' },
              { id: 'blog', label: 'Кіноблог (БДК)' },
            ] as const
          ).map((k) => (
            <button
              key={k.id}
              type="button"
              onClick={() => setPubKind(k.id)}
              className={`min-h-[40px] px-4 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                pubKind === k.id
                  ? 'bg-pear-pine-gradient text-white'
                  : 'bg-paper dark:bg-night-card text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="md:col-span-2">
          <label className={STUDIO_LABEL_CLASS}>
            {pubKind === 'blog' ? 'Заголовок рецензії *' : 'Заголовок *'}
          </label>
          <input
            type="text"
            required
            value={pubTitle}
            onChange={(e) => setPubTitle(e.target.value)}
            placeholder={
              pubKind === 'blog'
                ? 'Наприклад: Тиша перед титрами — про «Дні досконалі»'
                : 'Назва твору'
            }
            className={STUDIO_INPUT_CLASS}
          />
        </div>
        <div>
          <label className={STUDIO_LABEL_CLASS}>
            {pubKind === 'poem' ? 'Цикл' : pubKind === 'prose' ? 'Жанр' : 'Жанр / рубрика кіно'}
          </label>
          <input
            type="text"
            value={pubMeta}
            onChange={(e) => setPubMeta(e.target.value)}
            placeholder={
              pubKind === 'poem'
                ? 'Карпатські зошити'
                : pubKind === 'prose'
                  ? 'Новела'
                  : 'Авторське кіно'
            }
            className={STUDIO_INPUT_CLASS}
          />
        </div>
      </div>

      {pubKind === 'poem' && <StudioPoemComposeFields poemsCount={poemsCount} compose={compose} />}

      {pubKind === 'prose' && <StudioProseComposeMetaFields proseTags={proseTags} compose={compose} />}

      {pubKind === 'blog' && <StudioBlogComposeMetaFields compose={compose} />}

      <ProseTextarea
        label={
          pubKind === 'prose' && pubProsePdfMeta
            ? 'Вступний фрагмент (необов’язково з PDF)'
            : pubKind === 'blog'
              ? `Текст рецензії (абзаци через порожній рядок; «>» на початку — цитата з фільму${blogParagraphs.length > 0 ? ` · ${blogParagraphs.length} абз.` : ''})`
              : 'Текст *'
        }
        rows={pubKind === 'prose' && pubProsePdfMeta ? 6 : pubKind === 'prose' ? 15 : 10}
        minHeightClass={
          pubKind === 'prose' && pubProsePdfMeta
            ? 'min-h-[160px]'
            : pubKind === 'prose'
              ? 'min-h-[360px]'
              : 'min-h-[240px]'
        }
        required={
          !(pubKind === 'prose' && pubProsePdfMeta) &&
          !(pubKind === 'blog' && pubBlogMedia.length > 0)
        }
        value={pubContent}
        onChange={setPubContent}
        className={
          pubKind === 'poem'
            ? pubPoemTextAlign === 'center'
              ? 'text-center'
              : pubPoemTextAlign === 'right'
                ? 'text-right'
                : 'text-left'
            : ''
        }
        statsMode={pubKind === 'prose' ? 'pages' : 'chars'}
        placeholder={
          pubKind === 'prose' && pubProsePdfMeta
            ? 'Перші кілька абзаців перед PDF...'
            : pubKind === 'prose'
              ? `Вставте текст або завантажте .txt файл — сторінки розіб’ються автоматично по ${PROSE_WORDS_PER_PAGE} слів...`
              : pubKind === 'blog'
                ? 'Напишіть кінорецензію або роздуми. Порожній рядок розділяє абзаци, щоб кадри й саундтреки можна було вставляти між ними...'
                : 'Текст твору...'
        }
        helperText={
          pubKind === 'poem' || pubKind === 'prose'
            ? 'Пробіли, абзаци та переноси рядків зберігаються точно як у полі введення.'
            : undefined
        }
        fullscreenTitle={
          pubTitle.trim() ||
          (pubKind === 'prose' ? 'Текст прози' : pubKind === 'blog' ? 'Текст рецензії' : 'Текст вірша')
        }
        headerActions={
          pubKind === 'poem' ? (
            <div
              role="group"
              aria-label="Вирівнювання тексту вірша"
              className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-paper-warm dark:bg-night-card"
            >
              {(
                [
                  { id: 'left', label: 'Вирівняти зліва', Icon: AlignLeft },
                  { id: 'center', label: 'Вирівняти по центру', Icon: AlignCenter },
                  { id: 'right', label: 'Вирівняти справа', Icon: AlignRight },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = pubPoemTextAlign === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setPubPoemTextAlign(id)}
                    aria-label={label}
                    aria-pressed={active}
                    title={label}
                    className={`inline-flex items-center justify-center w-8 h-8 rounded-md transition-colors cursor-pointer ${
                      active
                        ? 'bg-ink dark:bg-cream-soft text-white dark:text-night'
                        : 'text-ink-muted dark:text-sandstone hover:text-ink dark:hover:text-cream-soft'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </button>
                );
              })}
            </div>
          ) : (pubKind === 'prose' || pubKind === 'blog') && (
            <label className="btn-editorial-secondary min-h-[40px] px-3 text-xs cursor-pointer">
              <Upload className="w-3.5 h-3.5 text-pine dark:text-silver" />
              <span>Завантажити .txt / .md</span>
              <input
                type="file"
                accept=".txt,.md,text/plain,text/markdown"
                onChange={(e) => importTextFileFromEvent(e, setPubContent, setFeedback)}
                className="hidden"
              />
            </label>
          )
        }
      />

      {pubKind === 'blog' && <StudioBlogComposeMediaFields compose={compose} />}

      {pubKind === 'prose' && (
        <StudioProseComposeAccessFields
          compose={compose}
          uploadingNewPdf={uploadingNewPdf}
          onUploadProsePdfFile={onUploadProsePdfFile}
        />
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button type="submit" className="btn-editorial-primary">
          {editingBlogId ? <Save className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
          <span>{editingBlogId ? 'Зберегти зміни у блозі' : 'Опублікувати на сайті'}</span>
        </button>
        {editingBlogId && (
          <button
            type="button"
            onClick={() => {
              resetComposeForm();
              setSubTab('list');
            }}
            className="btn-editorial-secondary"
          >
            Скасувати
          </button>
        )}
      </div>
    </form>
  );
}

export default StudioWorksComposeTab;
