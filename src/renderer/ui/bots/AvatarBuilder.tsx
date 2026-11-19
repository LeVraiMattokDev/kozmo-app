import { Shuffle } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import {
  avatarAccessories,
  avatarBodies,
  avatarFaces,
  avatarPalettes,
  type Avatar as AvatarLook,
} from '../../../shared/model';
import { cx } from '../../lib/format';
import { Button } from '../primitives/Button';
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
    accessory: Math.random() < 0.45 ? 'none' : pick(avatarAccessories),
  };
}

/** Builds a bot's face from a body, a face, a palette and an accessory. */
export function AvatarBuilder({
  value,
  onChange,
  name,
}: {
  value: AvatarLook;
  onChange: (avatar: AvatarLook) => void;
  name: string;
}) {
  const set = <K extends keyof AvatarLook>(key: K, next: AvatarLook[K]): void =>
    onChange({ ...value, [key]: next });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-4">
        <div
          className="bot-tint flex size-24 shrink-0 items-center justify-center rounded-2xl border border-line"
          style={{ ['--bot' as string]: paletteInfo[value.palette].cssVar }}
        >
          <Avatar avatar={value} size={72} title={`${name || 'Bot'}: ${describeAvatar(value)}`} />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-xs text-fg-2">{describeAvatar(value)}</p>
          <Button
            size="sm"
            icon={<Shuffle size={14} aria-hidden />}
            onClick={() => onChange(randomAvatar())}
            className="self-start"
          >
            Surprise me
          </Button>
        </div>
      </div>
      <OptionRow label="Shape">
        {avatarBodies.map((body) => (
          <Swatch
            key={body}
            label={bodyArt[body].label}
            checked={value.body === body}
            onSelect={() => set('body', body)}
          >
            <Avatar avatar={{ ...value, body, accessory: 'none' }} size={30} animated={false} />
          </Swatch>
        ))}
      </OptionRow>
      <OptionRow label="Face">
        {avatarFaces.map((face) => (
          <Swatch
            key={face}
            label={faceArt[face].label}
            checked={value.face === face}
            onSelect={() => set('face', face)}
          >
            <Avatar avatar={{ ...value, face, accessory: 'none' }} size={30} animated={false} />
          </Swatch>
        ))}
      </OptionRow>
      <OptionRow label="Colour">
        {avatarPalettes.map((palette) => (
          <Swatch
            key={palette}
            label={paletteInfo[palette].label}
            checked={value.palette === palette}
            onSelect={() => set('palette', palette)}
            round
          >
            <span
              className="size-5 rounded-full"
              style={{ background: paletteInfo[palette].cssVar }}
            />
          </Swatch>
        ))}
      </OptionRow>
      <OptionRow label="Extra">
        {avatarAccessories.map((accessory) => (
          <Swatch
            key={accessory}
            label={accessoryArt[accessory].label}
            checked={value.accessory === accessory}
            onSelect={() => set('accessory', accessory)}
          >
            {accessory === 'none' ? (
              <span className="text-2xs text-fg-3">None</span>
            ) : (
              <Avatar avatar={{ ...value, accessory }} size={30} animated={false} />
            )}
          </Swatch>
        ))}
      </OptionRow>
    </div>
  );
}

function OptionRow({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="radiogroup" aria-labelledby={id} className="flex flex-col gap-1.5">
      <span id={id} className="text-xs font-medium text-fg-2">
        {label}
      </span>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

function Swatch({
  label,
  checked,
  onSelect,
  children,
  round = false,
}: {
  label: string;
  checked: boolean;
  onSelect: () => void;
  children: ReactNode;
  round?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={label}
      title={label}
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
        'flex size-10 items-center justify-center border transition-colors duration-(--dur-fast)',
        round ? 'rounded-full' : 'rounded-lg',
        checked
          ? 'border-accent bg-accent-soft'
          : 'border-line bg-surface hover:border-line-strong',
      )}
    >
      {children}
    </button>
  );
}
