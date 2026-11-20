import { Check, Dices } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  avatarAccessories,
  avatarBodies,
  avatarFaces,
  avatarPalettes,
  type Avatar as AvatarLook,
} from '../../../shared/model';
import { cx } from '../../lib/format';
import { Button } from '../primitives/Button';
import { Segmented } from '../primitives/Form';
import { Avatar } from './Avatar';
import { accessoryArt, bodyArt, describeAvatar, faceArt, paletteInfo } from './avatarArt';

function pick<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length)] as T;
}

export function randomAvatar(): AvatarLook {
  return {
    body: pick(avatarBodies),
    face: pick(avatarFaces),
    palette: pick(avatarPalettes),
    accessory: Math.random() < 0.35 ? 'none' : pick(avatarAccessories),
  };
}

type Part = 'body' | 'face' | 'palette' | 'accessory';

const parts: readonly { value: Part; label: string }[] = [
  { value: 'body', label: 'Shape' },
  { value: 'face', label: 'Face' },
  { value: 'palette', label: 'Colour' },
  { value: 'accessory', label: 'Extra' },
];

/**
 * Where a bot gets its look: a stage with the bot on it, alive (it floats, blinks and watches
 * the pointer), and under it every part to choose from, each shown on the bot as it is now.
 */
export function AvatarBuilder({
  value,
  onChange,
  name,
  role = '',
}: {
  value: AvatarLook;
  onChange: (avatar: AvatarLook) => void;
  name: string;
  role?: string;
}) {
  const [part, setPart] = useState<Part>('body');
  const set = <K extends keyof AvatarLook>(key: K, next: AvatarLook[K]): void =>
    onChange({ ...value, [key]: next });
  const color = paletteInfo[value.palette].cssVar;
  return (
    <div className="flex min-w-0 flex-col gap-4" style={{ ['--bot' as string]: color }}>
      <Stage value={value} name={name} role={role} onShuffle={() => onChange(randomAvatar())} />
      <div className="flex flex-col gap-3">
        <Segmented<Part>
          label="Part of the look"
          value={part}
          onChange={setPart}
          options={parts}
          fill
        />
        {part === 'body' ? (
          <Options label="Shape">
            {avatarBodies.map((body) => (
              <Option
                key={body}
                label={bodyArt[body].label}
                checked={value.body === body}
                onSelect={() => set('body', body)}
              >
                <Avatar avatar={{ ...value, body }} size={50} animated={false} />
              </Option>
            ))}
          </Options>
        ) : part === 'face' ? (
          <Options label="Face">
            {avatarFaces.map((face) => (
              <Option
                key={face}
                label={faceArt[face].label}
                checked={value.face === face}
                onSelect={() => set('face', face)}
              >
                <Avatar avatar={{ ...value, face }} size={50} animated={false} />
              </Option>
            ))}
          </Options>
        ) : part === 'palette' ? (
          <Options label="Colour">
            {avatarPalettes.map((palette) => (
              <Option
                key={palette}
                label={paletteInfo[palette].label}
                checked={value.palette === palette}
                onSelect={() => set('palette', palette)}
              >
                <Avatar avatar={{ ...value, palette }} size={50} animated={false} />
              </Option>
            ))}
          </Options>
        ) : (
          <Options label="Extra">
            {avatarAccessories.map((accessory) => (
              <Option
                key={accessory}
                label={accessoryArt[accessory].label}
                checked={value.accessory === accessory}
                onSelect={() => set('accessory', accessory)}
              >
                <Avatar avatar={{ ...value, accessory }} size={50} animated={false} />
              </Option>
            ))}
          </Options>
        )}
      </div>
    </div>
  );
}

/** The bot, large, on a stage lit in its colour. Its eyes follow the pointer. */
function Stage({
  value,
  name,
  role,
  onShuffle,
}: {
  value: AvatarLook;
  name: string;
  role: string;
  onShuffle: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [look, setLook] = useState<{ x: number; y: number } | undefined>(undefined);

  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    let latest: PointerEvent | null = null;
    const apply = (): void => {
      frame = 0;
      const box = stage.current?.getBoundingClientRect();
      if (!box || !latest) return;
      // The direction from the bot to the pointer, eased so nearby moves still show.
      const dx = (latest.clientX - (box.left + box.width / 2)) / 320;
      const dy = (latest.clientY - (box.top + box.height * 0.45)) / 320;
      const ease = (v: number): number => Math.max(-1, Math.min(1, Math.tanh(v * 1.4)));
      setLook({ x: ease(dx), y: ease(dy) });
    };
    const onMove = (event: PointerEvent): void => {
      latest = event;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const onLeave = (): void => setLook(undefined);
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    return () => {
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  const signature = `${value.body}-${value.face}-${value.palette}-${value.accessory}`;
  return (
    <div
      ref={stage}
      className="kz-stage relative flex flex-col items-center overflow-hidden rounded-2xl border border-line px-4 pt-7 pb-4"
      data-testid="avatar-stage"
    >
      <Button
        size="sm"
        variant="ghost"
        className="absolute top-2 right-2"
        icon={<Dices size={15} aria-hidden />}
        onClick={onShuffle}
      >
        Surprise me
      </Button>
      <div className="kz-stage-float">
        {/* Keyed by the look, so every change lands with a small bounce. */}
        <div key={signature} className="kz-stage-pop">
          <Avatar
            avatar={value}
            size={148}
            look={look}
            title={`${name.trim() || 'Bot'}: ${describeAvatar(value)}`}
          />
        </div>
      </div>
      <span aria-hidden className="kz-stage-shadow" />
      <div className="mt-3 flex w-full min-w-0 flex-col items-center gap-0.5 text-center">
        <span
          className={cx(
            'max-w-full truncate text-lg font-semibold tracking-[-0.01em]',
            name.trim() ? 'text-fg' : 'text-fg-3',
          )}
        >
          {name.trim() || 'Your bot'}
        </span>
        <span className="max-w-full truncate text-sm text-fg-2">
          {role.trim() || describeAvatar(value)}
        </span>
      </div>
    </div>
  );
}

function Options({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="grid grid-cols-[repeat(auto-fill,minmax(72px,1fr))] gap-2"
    >
      {children}
    </div>
  );
}

function Option({
  label,
  checked,
  onSelect,
  children,
}: {
  label: string;
  checked: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={label}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        const group = event.currentTarget.parentElement;
        const buttons = [...(group?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
        const index = buttons.indexOf(event.currentTarget);
        const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
        const next = buttons[(index + delta + buttons.length) % buttons.length];
        next?.focus();
        next?.click();
      }}
      tabIndex={checked ? 0 : -1}
      className={cx(
        'kz-look-option group relative flex flex-col items-center gap-1 rounded-xl border px-1 pt-2.5 pb-1.5',
        'transition-[border-color,background-color] duration-(--dur-fast)',
        checked
          ? 'border-accent bg-accent-soft'
          : 'border-line bg-surface hover:border-line-strong hover:bg-hover',
      )}
    >
      {children}
      <span
        className={cx(
          'max-w-full truncate text-2xs',
          checked ? 'font-medium text-fg' : 'text-fg-2',
        )}
      >
        {label}
      </span>
      {checked ? (
        <span
          aria-hidden
          className="absolute top-1 right-1 flex size-4 items-center justify-center rounded-full bg-accent text-accent-fg"
        >
          <Check size={10} strokeWidth={3} />
        </span>
      ) : null}
    </button>
  );
}
