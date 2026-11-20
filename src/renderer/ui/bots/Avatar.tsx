import { memo, useEffect, useId, useRef } from 'react';
import type { Avatar as AvatarLook } from '../../../shared/model';
import { accessoryArt, bodyArt, faceArt, paletteInfo } from './avatarArt';

export type AvatarMood = 'idle' | 'working' | 'waiting' | 'error';

// One observer for every avatar: animations run only while an avatar is on screen.
let observer: IntersectionObserver | null = null;
const reducedMotion =
  typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

function getObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const element = entry.target as SVGSVGElement;
      element.dataset['live'] = String(entry.isIntersecting && !reducedMotion?.matches);
    }
  });
  return observer;
}

let blinkSeed = 0;

/**
 * A bot's face. Pure SVG; its only motion is a blink and, while the bot works, a small bob —
 * both CSS animations on transforms that stop off screen and under reduced motion.
 */
export const Avatar = memo(function Avatar({
  avatar,
  size = 32,
  mood = 'idle',
  title,
  className,
  animated = true,
  look,
}: {
  avatar: AvatarLook;
  size?: number;
  mood?: AvatarMood;
  /** Accessible name. Without one the avatar is decorative. */
  title?: string;
  className?: string;
  animated?: boolean;
  /** Where the eyes look, each between -1 and 1 (the creator's stage follows the pointer). */
  look?: { x: number; y: number } | undefined;
}) {
  const rawId = useId();
  const id = `av${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const ref = useRef<SVGSVGElement>(null);
  const delay = useRef(`${(blinkSeed++ * 1.37) % 5}s`);

  useEffect(() => {
    const element = ref.current;
    const io = animated ? getObserver() : null;
    if (!element || !io) return;
    io.observe(element);
    return () => io.unobserve(element);
  }, [animated]);

  const body = bodyArt[avatar.body];
  const face = faceArt[avatar.face];
  const accessory = accessoryArt[avatar.accessory];
  const accessoryOffset =
    accessory.anchor === 'face'
      ? `translate(${body.face.dx} ${body.face.dy})`
      : accessory.anchor === 'right'
        ? `translate(${body.right} ${body.face.dy})`
        : `translate(0 ${body.top})`;

  return (
    <svg
      ref={ref}
      className={`kz-avatar shrink-0 ${className ?? ''}`}
      data-mood={mood}
      data-live="false"
      width={size}
      height={size}
      viewBox="0 0 256 256"
      // Tall bodies carry their accessories a little above the box.
      overflow="visible"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
      style={{
        ['--blink-delay' as string]: delay.current,
        ...(look
          ? {
              ['--look-x' as string]: `${(look.x * 7).toFixed(2)}px`,
              ['--look-y' as string]: `${(look.y * 5).toFixed(2)}px`,
            }
          : {}),
      }}
    >
      <defs>
        <mask id={id} maskUnits="userSpaceOnUse" x="-16" y="-40" width="288" height="312">
          {body.shapes.map((d) => (
            <path key={d} d={d} fill="white" />
          ))}
          <g transform={accessoryOffset}>
            {accessory.fills.map((d) => (
              <path
                key={`o${d}`}
                d={d}
                fill="black"
                stroke="black"
                strokeWidth={14}
                strokeLinejoin="round"
              />
            ))}
            {accessory.strokes.map((d) => (
              <path
                key={`o${d}`}
                d={d}
                fill="none"
                stroke="black"
                strokeWidth={20}
                strokeLinecap="round"
              />
            ))}
            {accessory.fills.map((d) => (
              <path key={d} d={d} fill="white" />
            ))}
            {accessory.strokes.map((d) => (
              <path
                key={d}
                d={d}
                fill="none"
                stroke="white"
                strokeWidth={8}
                strokeLinecap="round"
              />
            ))}
          </g>
          <g transform={`translate(${body.face.dx} ${body.face.dy})`}>
            <g className="kz-avatar-look">
              <g className="kz-avatar-eyes">
                {face.fills.map((d) => (
                  <path key={d} d={d} fill="black" />
                ))}
                {face.strokes.map((d) => (
                  <path
                    key={d}
                    d={d}
                    fill="none"
                    stroke="black"
                    strokeWidth={9}
                    strokeLinecap="round"
                  />
                ))}
                {face.dots.map((d) => (
                  <path key={d} d={d} fill="white" />
                ))}
              </g>
            </g>
          </g>
          {accessory.cuts.length > 0 || accessory.holes.length > 0 ? (
            <g transform={accessoryOffset}>
              {accessory.holes.map((d) => (
                <path key={d} d={d} fill="black" />
              ))}
              {accessory.cuts.map((d) => (
                <path
                  key={d}
                  d={d}
                  fill="none"
                  stroke="black"
                  strokeWidth={5}
                  strokeLinecap="round"
                />
              ))}
            </g>
          ) : null}
        </mask>
      </defs>
      <rect
        x="-16"
        y="-40"
        width="288"
        height="312"
        fill={paletteInfo[avatar.palette].cssVar}
        mask={`url(#${id})`}
      />
    </svg>
  );
});

/** The palette colour of a bot, as a CSS value, for tints and accents. */
export function botColor(avatar: AvatarLook): string {
  return paletteInfo[avatar.palette].cssVar;
}
