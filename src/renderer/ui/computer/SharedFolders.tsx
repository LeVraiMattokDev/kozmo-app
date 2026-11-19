import { FolderPlus, FolderSymlink, Lock, LockOpen, RotateCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { SharedFolderNameSchema, type Computer } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { useApi, useKozmo } from '../../store/store';
import { useUi } from '../../store/ui';
import { Button, IconButton } from '../primitives/Button';
import { Field, Input, Switch } from '../primitives/Form';
import { Confirm } from '../primitives/Overlay';
import { Callout, EmptyState, Pill } from '../primitives/States';

/**
 * Folders of this machine the bot can reach, under /shared in its computer. Folders are picked
 * with the system dialog by the core; the interface never handles a host path itself.
 */
export function SharedFolders({ computer }: { computer: Computer }) {
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const toast = useUi((s) => s.toast);
  const botName = useKozmo((s) => s.bots[computer.botId]?.name ?? 'The bot');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [readOnly, setReadOnly] = useState(true);
  const [nameError, setNameError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);

  const setReadOnlyOf = async (folderName: string, next: boolean): Promise<void> => {
    setSwitching(folderName);
    try {
      await api.invoke('computers.setSharedFolderReadOnly', {
        computerId: computer.id,
        name: folderName,
        readOnly: next,
      });
      setChanged(true);
    } catch (error) {
      toastError(asUserError(error));
    } finally {
      setSwitching(null);
    }
  };

  const add = async (): Promise<void> => {
    const trimmed = name.trim();
    const parsed = SharedFolderNameSchema.safeParse(trimmed);
    if (!parsed.success) {
      setNameError(
        'Use letters, digits, dots, dashes and underscores, starting with a letter or digit.',
      );
      return;
    }
    if (computer.sharedFolders.some((f) => f.name === trimmed)) {
      setNameError('Another shared folder already uses this name.');
      return;
    }
    setPending(true);
    try {
      const result = await api.invoke('computers.shareFolder', {
        computerId: computer.id,
        name: trimmed,
        readOnly,
      });
      if (result) {
        setAdding(false);
        setName('');
        setChanged(true);
        toast({ tone: 'success', title: `Shared as /shared/${trimmed}` });
      }
    } catch (error) {
      toastError(asUserError(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-3">
      <p className="px-1 text-xs text-fg-2">
        {botName} can only reach folders of this machine that you share here. Each appears inside
        its computer under <span className="font-mono text-fg">/shared</span>.
      </p>
      {changed && computer.state === 'running' ? (
        <Callout
          tone="accent"
          title="Restart to apply"
          action={
            <Button
              size="sm"
              icon={<RotateCw size={14} aria-hidden />}
              onClick={() =>
                void api
                  .invoke('computers.stop', { computerId: computer.id })
                  .then(() => api.invoke('computers.start', { computerId: computer.id }))
                  .then(() => setChanged(false))
                  .catch((e: unknown) => toastError(asUserError(e)))
              }
            >
              Restart
            </Button>
          }
        >
          Shared folders change the next time the computer starts.
        </Callout>
      ) : null}
      {computer.sharedFolders.length === 0 && !adding ? (
        <EmptyState
          size="sm"
          icon={<FolderSymlink size={22} aria-hidden />}
          title="Nothing shared"
          action={
            <Button
              size="sm"
              icon={<FolderPlus size={14} aria-hidden />}
              onClick={() => setAdding(true)}
            >
              Share a folder
            </Button>
          }
        >
          Share a project folder to let {botName} work on it.
        </EmptyState>
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label="Shared folders">
          {computer.sharedFolders.map((folder) => (
            <li
              key={folder.name}
              className="flex items-start gap-3 rounded-lg border border-line bg-surface px-3 py-2.5"
            >
              <FolderSymlink size={16} className="mt-0.5 shrink-0 text-accent-text" aria-hidden />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-2">
                  <span className="truncate font-mono text-xs text-fg">/shared/{folder.name}</span>
                  <Pill
                    tone={folder.readOnly ? 'neutral' : 'warning'}
                    icon={
                      folder.readOnly ? (
                        <Lock size={10} aria-hidden />
                      ) : (
                        <LockOpen size={10} aria-hidden />
                      )
                    }
                  >
                    {folder.readOnly ? 'Read only' : 'Can change files'}
                  </Pill>
                </span>
                <span className="truncate text-2xs text-fg-3" title={folder.hostPath}>
                  {folder.hostPath}
                </span>
                <div className="mt-1.5" data-testid="read-only-switch">
                  <Switch
                    checked={folder.readOnly}
                    disabled={switching === folder.name}
                    onCheckedChange={(next) => void setReadOnlyOf(folder.name, next)}
                    label={
                      <span className="text-xs font-normal text-fg-2">
                        Read only<span className="sr-only"> for /shared/{folder.name}</span>
                      </span>
                    }
                  />
                </div>
              </div>
              <IconButton
                label={`Stop sharing ${folder.name}`}
                size="sm"
                tone="danger"
                onClick={() => setRemoving(folder.name)}
              >
                <Trash2 size={14} aria-hidden />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form
          className="anim-slide-up flex flex-col gap-3 rounded-lg border border-line bg-surface p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Field
            label="Name inside the computer"
            error={nameError}
            hint={name ? `/shared/${name.trim()}` : 'For example: website'}
          >
            {(props) => (
              <Input
                {...props}
                value={name}
                autoFocus
                spellCheck={false}
                placeholder="website"
                onChange={(e) => {
                  setName(e.target.value);
                  setNameError(null);
                }}
              />
            )}
          </Field>
          <Switch
            checked={readOnly}
            onCheckedChange={setReadOnly}
            label="Read only"
            description={
              readOnly
                ? `${botName} can read the files but not change them.`
                : `${botName} can change and delete files in it.`
            }
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" type="submit" pending={pending}>
              Choose folder…
            </Button>
          </div>
        </form>
      ) : computer.sharedFolders.length > 0 ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          icon={<FolderPlus size={14} aria-hidden />}
          onClick={() => setAdding(true)}
        >
          Share another folder
        </Button>
      ) : null}
      <Confirm
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        tone="primary"
        title={`Stop sharing ${removing ?? ''}?`}
        description={`${botName} will no longer reach this folder after its computer restarts. The folder on this machine is not touched.`}
        confirmLabel="Stop sharing"
        onConfirm={async () => {
          if (!removing) return;
          try {
            await api.invoke('computers.unshareFolder', {
              computerId: computer.id,
              name: removing,
            });
            setChanged(true);
          } catch (error) {
            toastError(asUserError(error));
          }
        }}
      />
    </div>
  );
}
