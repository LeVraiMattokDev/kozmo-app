import * as Popover from '@radix-ui/react-popover';
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
} from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { asUserError } from '../../lib/errors';
import { cx, formatRelative } from '../../lib/format';
import { EMPTY_IDS, useApi, useKozmo, useKozmoStore } from '../../store/store';
import { useUi } from '../../store/ui';
import { useActions } from '../actions';
import { Button, Kbd, Spinner } from '../primitives/Button';
import { Input } from '../primitives/Form';
import {
  Confirm,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
  Modal,
} from '../primitives/Overlay';
import { EmptyState, ErrorState, ListSkeleton } from '../primitives/States';

/**
 * The bot's conversations, opened from the title in the header (Mod+E): search, switch,
 * create, rename, archive, restore and delete.
 */
export function ConversationsMenu({ botId }: { botId: string }) {
  const open = useUi((s) => s.conversationsOpen);
  const setOpen = useUi((s) => s.setConversationsOpen);
  const title = useKozmo((s) => {
    const id = s.selectedConversationId;
    return id ? (s.conversations[id]?.title ?? 'Conversation') : 'New conversation';
  });
  const archived = useKozmo((s) => {
    const id = s.selectedConversationId;
    return id ? s.conversations[id]?.archivedAt != null : false;
  });
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`Conversation: ${title}. Show conversations`}
          data-testid="conversation-switcher"
          className="no-drag flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-sm text-fg-2 hover:bg-hover hover:text-fg data-[state=open]:bg-selected data-[state=open]:text-fg"
        >
          <span className="truncate" data-testid="conversation-title">
            {title}
          </span>
          {archived ? <span className="text-2xs text-fg-3">Archived</span> : null}
          <ChevronDown size={13} className="shrink-0 text-fg-3" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="kz-pop z-40 flex max-h-[min(560px,calc(100vh-96px))] w-[380px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl border border-line bg-raised shadow-(--shadow-pop)"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).querySelector('input')?.focus();
          }}
        >
          <ConversationList botId={botId} onDone={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ConversationList({ botId, onDone }: { botId: string; onDone: () => void }) {
  const store = useKozmoStore();
  const actions = useActions();
  const ids = useKozmo((s) => s.conversationsByBot[botId] ?? EMPTY_IDS);
  const listState = useKozmo((s) => s.conversationLists[botId]);
  const archivedIds = useKozmo((s) => s.archivedByBot[botId]);
  const [query, setQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [archivedError, setArchivedError] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const conversations = useKozmo((s) => s.conversations);
  const filter = (list: readonly string[]): string[] => {
    const q = query.trim().toLowerCase();
    if (!q) return [...list];
    return list.filter((id) => conversations[id]?.title.toLowerCase().includes(q));
  };
  const visible = useMemo(() => filter(ids), [ids, query, conversations]); // eslint-disable-line react-hooks/exhaustive-deps
  const visibleArchived = useMemo(
    () => (showArchived && archivedIds ? filter(archivedIds) : []),
    [showArchived, archivedIds, query, conversations], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const toggleArchived = (): void => {
    const next = !showArchived;
    setShowArchived(next);
    if (!next) return;
    setArchivedError(false);
    store
      .getState()
      .loadArchived(botId)
      .catch(() => setArchivedError(true));
  };

  const choose = (id: string): void => {
    actions.selectConversation(id);
    onDone();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => Math.min(visible.length - 1, i + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const id = visible[active];
      if (id) choose(id);
    }
  };

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  return (
    <>
      <div className="flex items-center gap-2 border-b border-line p-2">
        <div className="relative flex-1">
          <Search
            size={14}
            className="absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-3"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search conversations"
            aria-label="Search conversations"
            role="combobox"
            aria-expanded="true"
            aria-controls="conversation-results"
            aria-activedescendant={visible[active] ? `conv-${visible[active]}` : undefined}
            className="h-8 border-transparent bg-sunken pl-8"
          />
        </div>
        <Button
          size="sm"
          variant="primary"
          icon={<MessageSquarePlus size={14} aria-hidden />}
          data-testid="new-conversation"
          onClick={() => {
            onDone();
            void actions.newConversation(botId);
          }}
        >
          New
        </Button>
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {listState?.status === 'error' && ids.length === 0 ? (
          <ErrorState
            size="sm"
            error={listState.error}
            title="Conversations did not load"
            onRetry={() => store.getState().loadConversations(botId)}
          />
        ) : listState?.status !== 'ready' && ids.length === 0 ? (
          <ListSkeleton rows={4} label="Loading conversations" />
        ) : visible.length === 0 && ids.length === 0 ? (
          <EmptyState size="sm" title="No conversations yet">
            Start one with the New button, or just write a message.
          </EmptyState>
        ) : visible.length === 0 ? (
          <EmptyState size="sm" title="Nothing matches">
            No conversation title contains “{query}”.
          </EmptyState>
        ) : (
          <div role="listbox" id="conversation-results" aria-label="Conversations">
            {visible.map((id, index) => (
              <ConversationRow
                key={id}
                conversationId={id}
                index={index}
                highlighted={index === active}
                onChoose={choose}
                onHover={() => setActive(index)}
              />
            ))}
          </div>
        )}
        {showArchived ? (
          <div className="mt-2 border-t border-line pt-2">
            <div className="px-2 pb-1 text-2xs font-medium tracking-wide text-fg-3 uppercase">
              Archived
            </div>
            {archivedError ? (
              <p className="px-2 py-2 text-sm text-danger">Archived conversations did not load.</p>
            ) : archivedIds === undefined ? (
              <div className="flex justify-center py-3 text-fg-3">
                <Spinner />
              </div>
            ) : visibleArchived.length === 0 ? (
              <p className="px-2 py-2 text-sm text-fg-3">No archived conversations.</p>
            ) : (
              visibleArchived.map((id) => <ArchivedRow key={id} conversationId={id} />)
            )}
          </div>
        ) : null}
      </div>
      <div className="flex items-center justify-between border-t border-line px-3 py-1.5 text-2xs text-fg-3">
        <button type="button" className="rounded-sm py-1 hover:text-fg" onClick={toggleArchived}>
          {showArchived ? 'Hide archived' : 'Show archived'}
        </button>
        <span className="flex items-center gap-1.5">
          <Kbd combo="Mod+[" subtle />
          <Kbd combo="Mod+]" subtle /> to step through
        </span>
      </div>
    </>
  );
}

const ConversationRow = memo(function ConversationRow({
  conversationId,
  index,
  highlighted,
  onChoose,
  onHover,
}: {
  conversationId: string;
  index: number;
  highlighted: boolean;
  onChoose: (id: string) => void;
  onHover: () => void;
}) {
  const conversation = useKozmo((s) => s.conversations[conversationId]);
  const selected = useKozmo((s) => s.selectedConversationId === conversationId);
  const unread = useKozmo((s) => s.unread[conversationId] === true);
  const working = useKozmo((s) => {
    const state = s.latestTurn[conversationId]?.state;
    return state === 'running' || state === 'queued' || state === 'waiting-approval';
  });
  if (!conversation) return null;
  return (
    <div
      id={`conv-${conversationId}`}
      role="option"
      aria-selected={selected}
      data-index={index}
      onMouseMove={onHover}
      className={cx(
        'group/conv flex h-10 items-center gap-2.5 rounded-md pr-1 pl-2.5',
        highlighted ? 'bg-selected' : '',
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        onClick={() => onChoose(conversationId)}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none"
      >
        <span
          className={cx(
            'size-1.5 shrink-0 rounded-full',
            working ? 'bg-accent' : unread ? 'bg-fg-2' : 'bg-transparent',
          )}
          aria-hidden
        />
        <span
          className={cx(
            'min-w-0 flex-1 truncate text-sm',
            selected ? 'font-medium text-fg' : 'text-fg',
          )}
        >
          {conversation.title}
        </span>
        <span className="shrink-0 text-2xs text-fg-3 tnum">
          {formatRelative(conversation.updatedAt)}
        </span>
      </button>
      <ConversationActions conversationId={conversationId} />
    </div>
  );
});

/** Rename, archive, restore and delete for one conversation, with their dialogs. */
export function useConversationCommands(conversationId: string | null) {
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const toast = useUi((s) => s.toast);
  const title = useKozmo((s) =>
    conversationId ? (s.conversations[conversationId]?.title ?? '') : '',
  );
  const archived = useKozmo((s) =>
    conversationId ? s.conversations[conversationId]?.archivedAt != null : false,
  );
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const fail = (error: unknown): void => toastError(asUserError(error));
  const restore = (): void => {
    if (conversationId) void api.invoke('conversations.restore', { conversationId }).catch(fail);
  };
  const archive = (): void => {
    if (!conversationId) return;
    void api
      .invoke('conversations.archive', { conversationId })
      .then(() =>
        toast({
          tone: 'info',
          title: 'Conversation archived',
          action: { label: 'Undo', run: restore },
        }),
      )
      .catch(fail);
  };
  const dialogs = conversationId ? (
    <>
      <RenameDialog
        key={renaming ? 'open' : 'closed'}
        open={renaming}
        onOpenChange={setRenaming}
        initial={title}
        onSave={(next) => api.invoke('conversations.rename', { conversationId, title: next })}
      />
      <Confirm
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this conversation?"
        description={
          <>
            “{title}” and everything in it will be deleted from Kozmo. Files the bot made on its
            computer stay there.
          </>
        }
        confirmLabel="Delete conversation"
        onConfirm={() => api.invoke('conversations.delete', { conversationId }).catch(fail)}
      />
    </>
  ) : null;
  return {
    title,
    archived,
    rename: () => setRenaming(true),
    archive,
    restore,
    remove: () => setDeleting(true),
    dialogs,
  };
}

export function ConversationActions({ conversationId }: { conversationId: string }) {
  const commands = useConversationCommands(conversationId);
  return (
    <>
      <MenuRoot>
        <MenuTrigger asChild>
          <button
            type="button"
            aria-label={`Actions for ${commands.title}`}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-fg-3 opacity-0 group-hover/conv:opacity-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 data-[state=open]:opacity-100"
          >
            <MoreHorizontal size={15} aria-hidden />
          </button>
        </MenuTrigger>
        <MenuContent>
          <ConversationMenuItems commands={commands} />
        </MenuContent>
      </MenuRoot>
      {commands.dialogs}
    </>
  );
}

export function ConversationMenuItems({
  commands,
}: {
  commands: ReturnType<typeof useConversationCommands>;
}) {
  return (
    <>
      <MenuItem icon={<Pencil size={14} />} onSelect={commands.rename}>
        Rename conversation
      </MenuItem>
      {commands.archived ? (
        <MenuItem icon={<ArchiveRestore size={14} />} onSelect={commands.restore}>
          Restore conversation
        </MenuItem>
      ) : (
        <MenuItem icon={<Archive size={14} />} onSelect={commands.archive}>
          Archive conversation
        </MenuItem>
      )}
      <MenuSeparator />
      <MenuItem tone="danger" icon={<Trash2 size={14} />} onSelect={commands.remove}>
        Delete conversation…
      </MenuItem>
    </>
  );
}

function ArchivedRow({ conversationId }: { conversationId: string }) {
  const conversation = useKozmo((s) => s.conversations[conversationId]);
  const actions = useActions();
  if (!conversation) return null;
  return (
    <div className="group/conv flex h-9 items-center gap-2 rounded-md pr-1 pl-2.5 hover:bg-hover">
      <button
        type="button"
        onClick={() => actions.selectConversation(conversationId)}
        className="min-w-0 flex-1 truncate text-left text-sm text-fg-2"
      >
        {conversation.title}
      </button>
      <ConversationActions conversationId={conversationId} />
    </div>
  );
}

export function RenameDialog({
  open,
  onOpenChange,
  initial,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: string;
  onSave: (title: string) => Promise<unknown>;
}) {
  // Mounted fresh for each opening (see its `key`), so it starts from `initial`.
  const [value, setValue] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    const title = value.trim();
    if (!title) {
      setError('Give it a name.');
      return;
    }
    setPending(true);
    try {
      await onSave(title);
      onOpenChange(false);
    } catch (e) {
      setError(asUserError(e).message);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Rename conversation"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" pending={pending} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Input
          aria-label="Title"
          value={value}
          maxLength={200}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={error ? true : undefined}
          autoFocus
        />
        {error ? <p className="mt-1.5 text-xs text-danger">{error}</p> : null}
      </form>
    </Modal>
  );
}
