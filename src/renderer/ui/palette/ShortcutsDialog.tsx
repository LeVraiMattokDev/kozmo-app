import { isMac, shortcuts, type Shortcut } from '../../lib/shortcuts';
import { useUi } from '../../store/ui';
import { Kbd } from '../primitives/Button';
import { Modal } from '../primitives/Overlay';

const groups: Shortcut['group'][] = [
  'General',
  'Bots and conversations',
  'Conversation',
  'Computer',
];

const extra: Record<Shortcut['group'], { keys: string; label: string }[]> = {
  General: [],
  'Bots and conversations': [
    { keys: 'Alt+Shift+ArrowUp', label: 'Move the focused bot up or down' },
  ],
  Conversation: [
    { keys: 'Enter', label: 'Send' },
    { keys: 'Shift+Enter', label: 'New line' },
    { keys: 'Y', label: 'Allow once, when asked' },
    { keys: 'A', label: 'Always allow, when asked' },
    { keys: 'N', label: 'Deny, when asked' },
  ],
  Computer: isMac
    ? []
    : [
        {
          keys: 'Ctrl+Shift+J',
          label: 'From the terminal: computer, search (K), team (B), message (L)',
        },
      ],
};

/** Every shortcut, from the same list the app uses. */
export function ShortcutsDialog() {
  const open = useUi((s) => s.shortcutsOpen);
  const setOpen = useUi((s) => s.setShortcutsOpen);
  return (
    <Modal open={open} onOpenChange={setOpen} title="Keyboard shortcuts" size="lg">
      <div className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
        {groups.map((group) => (
          <section key={group} aria-labelledby={`keys-${group}`}>
            <h3
              id={`keys-${group}`}
              className="mb-2 text-xs font-semibold tracking-[0.06em] text-fg-3 uppercase"
            >
              {group}
            </h3>
            <dl className="flex flex-col">
              {shortcuts
                .filter((s) => s.group === group)
                .map((s) => ({ keys: s.display ?? s.combo, label: s.label }))
                .concat(extra[group])
                .map((row) => (
                  <div
                    key={row.label}
                    className="flex h-8 items-center justify-between gap-4 border-b border-line/60 text-sm"
                  >
                    <dt className="text-fg-2">{row.label}</dt>
                    <dd>
                      <Kbd combo={row.keys} />
                    </dd>
                  </div>
                ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
