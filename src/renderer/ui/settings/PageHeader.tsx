import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { useKozmo } from '../../store/store';
import { useUi } from '../../store/ui';
import { IconButton } from '../primitives/Button';

/** The header of a full page (Connections, Settings), with a way back to the conversation. */
export function PageHeader({ title, aside }: { title: string; aside?: ReactNode }) {
  const setView = useUi((s) => s.setView);
  const hasBot = useKozmo((s) => s.selectedBotId !== null);
  return (
    <header className="drag-region flex h-header shrink-0 items-center gap-2 border-b border-line px-3">
      {hasBot ? (
        <IconButton label="Back to the conversation" onClick={() => setView('chat')}>
          <ArrowLeft size={16} aria-hidden />
        </IconButton>
      ) : null}
      <h1 className="px-1 text-sm font-semibold text-fg">{title}</h1>
      <div className="flex-1" />
      {aside}
    </header>
  );
}
