import {
  ArrowLeft,
  ChevronRight,
  Download,
  File,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Link2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { UserError } from '../../../shared/errors';
import type { Computer, FileContent, FileEntry } from '../../../shared/model';
import { asUserError, errorAction } from '../../lib/errors';
import {
  baseName,
  cx,
  extension,
  formatBytes,
  formatRelative,
  joinPath,
  parentPath,
} from '../../lib/format';
import { languageForPath } from '../../lib/highlight/protocol';
import { useHighlight } from '../../lib/highlight/client';
import { useApi } from '../../store/store';
import { useUi } from '../../store/ui';
import { HighlightedLines } from '../conversation/Markdown';
import { Button, IconButton, Spinner } from '../primitives/Button';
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

interface FolderState {
  entries: FileEntry[] | null;
  error: UserError | null;
  loading: boolean;
}

const imageTypes: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
};

/**
 * The files of the bot's computer as a tree, with preview, upload, download, new folder,
 * rename and delete. Everything goes through the core; no host path is ever involved.
 */
export function FileBrowser({ computer }: { computer: Computer }) {
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const toast = useUi((s) => s.toast);
  const roots = useMemo(() => {
    const list = [computer.homePath];
    if (computer.kind === 'container' && computer.sharedFolders.length > 0) list.push('/shared');
    return list;
  }, [computer.homePath, computer.kind, computer.sharedFolders.length]);
  const [folders, setFolders] = useState<Record<string, FolderState>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(roots.slice(0, 1)));
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<FileEntry | null>(null);
  const [dialog, setDialog] = useState<
    | { kind: 'mkdir'; directory: string }
    | { kind: 'rename'; entry: FileEntry }
    | { kind: 'delete'; entry: FileEntry }
    | null
  >(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const fail = useCallback((error: unknown) => toastError(asUserError(error)), [toastError]);

  const load = useCallback(
    async (path: string) => {
      setFolders((f) => ({
        ...f,
        [path]: { entries: f[path]?.entries ?? null, error: null, loading: true },
      }));
      try {
        const entries = await api.invoke('computers.files.list', { computerId: computer.id, path });
        setFolders((f) => ({ ...f, [path]: { entries, error: null, loading: false } }));
      } catch (error) {
        setFolders((f) => ({
          ...f,
          [path]: { entries: null, error: asUserError(error), loading: false },
        }));
      }
    },
    [api, computer.id],
  );

  useEffect(() => {
    for (const path of expanded) if (!folders[path]) void load(path);
  }, [expanded, folders, load]);

  // Reload what is open when the computer comes back.
  const running = computer.state === 'running';
  useEffect(() => {
    if (!running) return;
    for (const path of Object.keys(folders)) if (folders[path]?.error) void load(path);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on state change.
  }, [running]);

  const refresh = (): void => {
    for (const path of expanded) void load(path);
  };

  const toggle = (path: string): void => {
    setExpanded((set) => {
      const next = new Set(set);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  // The visible rows of the tree, flattened.
  const rows = useMemo(() => {
    const out: { entry: FileEntry; depth: number }[] = [];
    const walk = (path: string, depth: number): void => {
      const state = folders[path];
      for (const entry of state?.entries ?? []) {
        out.push({ entry, depth });
        if (entry.type === 'directory' && expanded.has(entry.path)) walk(entry.path, depth + 1);
      }
    };
    for (const root of roots) {
      out.push({
        entry: {
          name: root === '/shared' ? 'Shared folders' : 'Home',
          path: root,
          type: 'directory',
          sizeBytes: 0,
          modifiedAt: 0,
        },
        depth: 0,
      });
      if (expanded.has(root)) walk(root, 1);
    }
    return out;
  }, [folders, expanded, roots]);

  const currentDirectory = (): string => {
    const entry = rows.find((r) => r.entry.path === selected)?.entry;
    if (!entry) return computer.homePath;
    return entry.type === 'directory' ? entry.path : parentPath(entry.path);
  };

  const upload = async (): Promise<void> => {
    const directory = currentDirectory();
    try {
      const written = await api.invoke('computers.files.upload', {
        computerId: computer.id,
        directory,
      });
      if (written.length > 0) {
        toast({
          tone: 'success',
          title:
            written.length === 1
              ? `Uploaded ${baseName(written[0] ?? '')}`
              : `Uploaded ${written.length} files`,
        });
        setExpanded((set) => new Set(set).add(directory));
        void load(directory);
      }
    } catch (error) {
      fail(error);
    }
  };

  const download = async (entry: FileEntry): Promise<void> => {
    try {
      const result = await api.invoke('computers.files.download', {
        computerId: computer.id,
        path: entry.path,
      });
      if (result.saved) toast({ tone: 'success', title: `Saved ${entry.name}` });
    } catch (error) {
      fail(error);
    }
  };

  const open = (entry: FileEntry): void => {
    setSelected(entry.path);
    if (entry.type === 'directory') toggle(entry.path);
    else setPreview(entry);
  };

  const onTreeKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = rows.findIndex((r) => r.entry.path === selected);
    const focusRow = (i: number): void => {
      const row = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (!row) return;
      setSelected(row.entry.path);
      requestAnimationFrame(() =>
        treeRef.current
          ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(row.entry.path)}"]`)
          ?.focus(),
      );
    };
    const row = rows[index];
    switch (event.key) {
      case 'ArrowDown':
        focusRow(index + 1);
        break;
      case 'ArrowUp':
        focusRow(index - 1);
        break;
      case 'Home':
        focusRow(0);
        break;
      case 'End':
        focusRow(rows.length - 1);
        break;
      case 'ArrowRight':
        if (row?.entry.type === 'directory' && !expanded.has(row.entry.path))
          toggle(row.entry.path);
        else focusRow(index + 1);
        break;
      case 'ArrowLeft':
        if (row?.entry.type === 'directory' && expanded.has(row.entry.path)) toggle(row.entry.path);
        else if (row) {
          const parent = rows.findIndex((r) => r.entry.path === parentPath(row.entry.path));
          if (parent !== -1) focusRow(parent);
        }
        break;
      case 'Enter':
        if (row) open(row.entry);
        break;
      case 'Delete':
        if (row && row.depth > 0) setDialog({ kind: 'delete', entry: row.entry });
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  if (preview) {
    return (
      <FilePreview
        computer={computer}
        entry={preview}
        onBack={() => setPreview(null)}
        onDownload={() => void download(preview)}
      />
    );
  }

  const rootState = folders[computer.homePath];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 pt-2.5 pb-2">
        <span
          className="min-w-0 flex-1 truncate font-mono text-2xs text-fg-3"
          title={currentDirectory()}
        >
          {currentDirectory()}
        </span>
        <IconButton label="Upload files here" size="sm" onClick={() => void upload()}>
          <Upload size={15} aria-hidden />
        </IconButton>
        <IconButton
          label="New folder"
          size="sm"
          onClick={() => setDialog({ kind: 'mkdir', directory: currentDirectory() })}
        >
          <FolderPlus size={15} aria-hidden />
        </IconButton>
        <IconButton label="Refresh" size="sm" onClick={refresh}>
          <RefreshCw size={14} aria-hidden />
        </IconButton>
      </div>
      {rootState?.error && !rootState.entries ? (
        <FilesError
          error={rootState.error}
          computer={computer}
          onRetry={() => load(computer.homePath)}
        />
      ) : !rootState?.entries ? (
        <ListSkeleton rows={6} label="Loading files" />
      ) : (
        <div
          ref={treeRef}
          role="tree"
          aria-label="Files"
          onKeyDown={onTreeKey}
          className="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
        >
          {rows.map(({ entry, depth }) => (
            <TreeRow
              key={entry.path}
              entry={entry}
              depth={depth}
              expanded={expanded.has(entry.path)}
              loading={folders[entry.path]?.loading === true && !folders[entry.path]?.entries}
              empty={folders[entry.path]?.entries?.length === 0}
              selected={selected === entry.path}
              tabbable={
                selected === entry.path ||
                (selected === null && depth === 0 && entry.path === computer.homePath)
              }
              onSelect={() => setSelected(entry.path)}
              onOpen={() => open(entry)}
              onDownload={() => void download(entry)}
              onRename={() => setDialog({ kind: 'rename', entry })}
              onDelete={() => setDialog({ kind: 'delete', entry })}
              onNewFolder={() => setDialog({ kind: 'mkdir', directory: entry.path })}
            />
          ))}
          {rootState.entries.length === 0 ? (
            <EmptyState size="sm" title="No files yet">
              Files the bot makes appear here. You can also upload some.
            </EmptyState>
          ) : null}
        </div>
      )}
      <NameDialog
        key={
          dialog?.kind === 'rename'
            ? `rename:${dialog.entry.path}`
            : dialog?.kind === 'mkdir'
              ? `mkdir:${dialog.directory}`
              : 'closed'
        }
        open={dialog?.kind === 'mkdir' || dialog?.kind === 'rename'}
        title={dialog?.kind === 'rename' ? `Rename ${dialog.entry.name}` : 'New folder'}
        initial={dialog?.kind === 'rename' ? dialog.entry.name : ''}
        action={dialog?.kind === 'rename' ? 'Rename' : 'Create folder'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        onSubmit={async (name) => {
          if (dialog?.kind === 'mkdir') {
            await api.invoke('computers.files.mkdir', {
              computerId: computer.id,
              path: joinPath(dialog.directory, name),
            });
            setExpanded((set) => new Set(set).add(dialog.directory));
            await load(dialog.directory);
          } else if (dialog?.kind === 'rename') {
            await api.invoke('computers.files.rename', {
              computerId: computer.id,
              path: dialog.entry.path,
              newName: name,
            });
            await load(parentPath(dialog.entry.path));
          }
        }}
      />
      <Confirm
        open={dialog?.kind === 'delete'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={dialog?.kind === 'delete' ? `Delete ${dialog.entry.name}?` : 'Delete?'}
        description={
          dialog?.kind === 'delete' && dialog.entry.type === 'directory'
            ? 'The folder and everything in it are deleted from the bot’s computer. This cannot be undone.'
            : 'The file is deleted from the bot’s computer. This cannot be undone.'
        }
        confirmLabel="Delete"
        onConfirm={async () => {
          if (dialog?.kind !== 'delete') return;
          try {
            await api.invoke('computers.files.remove', {
              computerId: computer.id,
              path: dialog.entry.path,
            });
            if (selected === dialog.entry.path) setSelected(null);
            await load(parentPath(dialog.entry.path));
          } catch (error) {
            fail(error);
          }
        }}
      />
    </div>
  );
}

function FilesError({
  error,
  computer,
  onRetry,
}: {
  error: UserError;
  computer: Computer;
  onRetry: () => Promise<void>;
}) {
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const [pending, setPending] = useState(false);
  if (
    errorAction(error.code) === 'start-computer' ||
    computer.state === 'stopped' ||
    computer.state === 'missing'
  ) {
    return (
      <EmptyState
        size="sm"
        title="The computer is not running"
        action={
          <Button
            size="sm"
            variant="primary"
            pending={pending}
            onClick={() => {
              setPending(true);
              api
                .invoke('computers.start', { computerId: computer.id })
                .then(() => onRetry())
                .catch((e: unknown) => toastError(asUserError(e)))
                .finally(() => setPending(false));
            }}
          >
            Start it
          </Button>
        }
      >
        Start the computer to see its files.
      </EmptyState>
    );
  }
  return <ErrorState size="sm" error={error} title="Files did not load" onRetry={onRetry} />;
}

function EntryIcon({ entry, open }: { entry: FileEntry; open: boolean }) {
  const props = { size: 14, 'aria-hidden': true, className: 'shrink-0 text-fg-3' } as const;
  if (entry.type === 'directory')
    return open ? (
      <FolderOpen {...props} className="shrink-0 text-accent-text" />
    ) : (
      <Folder {...props} className="shrink-0 text-accent-text" />
    );
  if (entry.type === 'symlink') return <Link2 {...props} />;
  const ext = extension(entry.name);
  if (ext in imageTypes) return <FileImage {...props} />;
  if (languageForPath(entry.name)) return <FileCode2 {...props} />;
  if (['md', 'txt', 'log', 'csv'].includes(ext)) return <FileText {...props} />;
  return <File {...props} />;
}

const TreeRow = memo(function TreeRow({
  entry,
  depth,
  expanded,
  loading,
  empty,
  selected,
  tabbable,
  onSelect,
  onOpen,
  onDownload,
  onRename,
  onDelete,
  onNewFolder,
}: {
  entry: FileEntry;
  depth: number;
  expanded: boolean;
  loading: boolean;
  empty: boolean;
  selected: boolean;
  tabbable: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onDownload: () => void;
  onRename: () => void;
  onDelete: () => void;
  onNewFolder: () => void;
}) {
  const isDir = entry.type === 'directory';
  const isRoot = depth === 0;
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={isDir ? expanded : undefined}
      aria-selected={selected}
      tabIndex={tabbable ? 0 : -1}
      data-path={entry.path}
      onClick={() => {
        onSelect();
        onOpen();
      }}
      onFocus={onSelect}
      className={cx(
        'group/file flex h-7 items-center gap-1.5 rounded-md pr-1 text-sm focus-visible:outline-offset-[-2px]',
        selected ? 'bg-selected text-fg' : 'text-fg hover:bg-hover',
      )}
      style={{ paddingLeft: 6 + depth * 14 }}
    >
      <span className="flex w-3.5 shrink-0 justify-center text-fg-3">
        {isDir ? (
          loading ? (
            <Spinner size={11} />
          ) : (
            <ChevronRight
              size={12}
              className={cx('transition-transform duration-(--dur-fast)', expanded && 'rotate-90')}
              aria-hidden
            />
          )
        ) : null}
      </span>
      <EntryIcon entry={entry} open={expanded} />
      <span className={cx('min-w-0 flex-1 truncate', isRoot && 'font-medium')}>{entry.name}</span>
      {isDir && expanded && empty ? <span className="text-2xs text-fg-3">Empty</span> : null}
      {!isDir ? (
        <span className="shrink-0 text-2xs text-fg-3 tnum group-hover/file:hidden">
          {formatBytes(entry.sizeBytes)}
        </span>
      ) : null}
      {isRoot ? null : (
        <span
          className="hidden group-hover/file:flex group-focus-within/file:flex has-[[data-state=open]]:flex"
          onClick={(e) => e.stopPropagation()}
        >
          <MenuRoot>
            <MenuTrigger asChild>
              <IconButton label={`Actions for ${entry.name}`} size="xs" tabIndex={-1}>
                <MoreHorizontal size={14} aria-hidden />
              </IconButton>
            </MenuTrigger>
            <MenuContent>
              {isDir ? (
                <MenuItem icon={<FolderPlus size={14} />} onSelect={onNewFolder}>
                  New folder inside
                </MenuItem>
              ) : (
                <MenuItem icon={<FileText size={14} />} onSelect={onOpen}>
                  Preview
                </MenuItem>
              )}
              <MenuItem icon={<Download size={14} />} onSelect={onDownload}>
                Download
              </MenuItem>
              <MenuItem icon={<Pencil size={14} />} onSelect={onRename}>
                Rename
              </MenuItem>
              <MenuSeparator />
              <MenuItem tone="danger" icon={<Trash2 size={14} />} onSelect={onDelete}>
                Delete…
              </MenuItem>
            </MenuContent>
          </MenuRoot>
        </span>
      )}
      {!isDir && entry.modifiedAt > 0 ? (
        <span className="sr-only">Modified {formatRelative(entry.modifiedAt)}</span>
      ) : null}
    </div>
  );
});

const PREVIEW_BYTES = 512 * 1024;
const IMAGE_BYTES = 5 * 1024 * 1024;

function FilePreview({
  computer,
  entry,
  onBack,
  onDownload,
}: {
  computer: Computer;
  entry: FileEntry;
  onBack: () => void;
  onDownload: () => void;
}) {
  const api = useApi();
  const [content, setContent] = useState<FileContent | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const ext = extension(entry.name);
  const imageType = imageTypes[ext];
  const load = useCallback(async () => {
    try {
      const read = await api.invoke('computers.files.read', {
        computerId: computer.id,
        path: entry.path,
        maxBytes: imageType ? IMAGE_BYTES : PREVIEW_BYTES,
      });
      setError(null);
      setContent(read);
    } catch (e) {
      setError(asUserError(e));
    }
  }, [api, computer.id, entry.path, imageType]);
  useEffect(() => {
    // Loads once; state is only set after the response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-2">
        <IconButton label="Back to files" size="sm" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden />
        </IconButton>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-fg">{entry.name}</span>
        </div>
        <span className="text-2xs text-fg-3 tnum">{formatBytes(entry.sizeBytes)}</span>
        <IconButton label={`Download ${entry.name}`} size="sm" onClick={onDownload}>
          <Download size={15} aria-hidden />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {error ? (
          <ErrorState size="sm" error={error} title="This file did not open" onRetry={load} />
        ) : !content ? (
          <ListSkeleton rows={3} label="Opening the file" />
        ) : imageType && (content.encoding === 'base64' || ext === 'svg') && !content.truncated ? (
          <div className="flex min-h-full items-center justify-center bg-[repeating-conic-gradient(var(--hover)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-4">
            <img
              alt={entry.name}
              className="max-h-full max-w-full rounded-sm"
              src={
                content.encoding === 'base64'
                  ? `data:${imageType};base64,${content.content}`
                  : `data:${imageType};charset=utf-8,${encodeURIComponent(content.content)}`
              }
            />
          </div>
        ) : content.encoding === 'base64' ? (
          <EmptyState
            size="sm"
            icon={<File size={22} aria-hidden />}
            title="No preview for this kind of file"
            action={
              <Button size="sm" icon={<Download size={14} aria-hidden />} onClick={onDownload}>
                Download
              </Button>
            }
          >
            Download it to open it with a program on this machine.
          </EmptyState>
        ) : (
          <TextPreview path={entry.path} text={content.content} truncated={content.truncated} />
        )}
      </div>
    </div>
  );
}

function TextPreview({
  path,
  text,
  truncated,
}: {
  path: string;
  text: string;
  truncated: boolean;
}) {
  const language = languageForPath(path);
  const lines = useHighlight(text, language);
  const count = useMemo(() => text.split('\n').length, [text]);
  return (
    <div className="flex min-w-max">
      <pre
        aria-hidden
        className="code-kz sticky left-0 shrink-0 border-r border-line bg-rail px-3 py-2.5 text-right text-fg-3 select-none"
      >
        {Array.from({ length: count }, (_, i) => i + 1).join('\n')}
      </pre>
      <pre className="code-kz selectable px-3 py-2.5 text-fg">
        <code>{lines ? <HighlightedLines lines={lines} /> : text}</code>
      </pre>
      {truncated ? (
        <p className="sticky right-0 bottom-0 self-end bg-rail px-3 py-1.5 text-2xs text-fg-3">
          Only the start of this file is shown.
        </p>
      ) : null}
    </div>
  );
}

function NameDialog({
  open,
  title,
  initial,
  action,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  title: string;
  initial: string;
  action: string;
  onOpenChange: (open: boolean) => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  // Mounted fresh for each opening (see its `key`), so it starts from `initial`.
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submit = async (): Promise<void> => {
    const name = value.trim();
    if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) {
      setError('Use a name without slashes.');
      return;
    }
    setPending(true);
    try {
      await onSubmit(name);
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
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" pending={pending} onClick={() => void submit()}>
            {action}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Input
          aria-label="Name"
          value={value}
          autoFocus
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={error ? true : undefined}
        />
        {error ? <p className="mt-1.5 text-xs text-danger">{error}</p> : null}
      </form>
    </Modal>
  );
}
