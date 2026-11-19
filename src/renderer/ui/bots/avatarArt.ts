/**
 * The geometry of bot avatars: Kozmo's comet, re-drawn as a kit of bodies, faces and
 * accessories in a 256 × 256 box. Everything is one silhouette in the bot's palette colour;
 * faces and accessory details are cut out of it (they show what is behind), so an avatar reads
 * on any surface and in both themes.
 */
import type { Avatar } from '../../../shared/model';

export interface BodyArt {
  label: string;
  /** Filled shapes (union). */
  shapes: readonly string[];
  /** Where the face is drawn: offset from the reference face position (162, 139). */
  face: { dx: number; dy: number };
  /** Offset of the head top from the reference body (y = 70). */
  top: number;
  /** Offset of the head's right edge from the reference body (x = 230). */
  right: number;
}

const cometTail =
  'M28 30 C80 35 134 42 181 69 L150 150 L81 125 L28 84 Q20 78 32 75 L65 70 L23 38 Q15 28 28 30 Z';

export const bodyArt: Readonly<Record<Avatar['body'], BodyArt>> = {
  round: {
    label: 'Comet',
    shapes: [
      'M28 30 C80 35 134 42 181 69 C215 89 234 117 230 151 C225 192 191 220 150 220 C106 220 75 190 75 152 C75 142 78 132 81 125 L28 84 Q20 78 32 75 L65 70 L23 38 Q15 28 28 30 Z',
    ],
    face: { dx: 0, dy: 0 },
    top: 0,
    right: 0,
  },
  wide: {
    label: 'Flare',
    shapes: [
      'M18 23 C68 32 131 34 176 61 C214 81 235 114 230 151 C225 192 191 220 150 220 C106 220 75 190 75 152 C75 142 78 132 81 125 L16 104 Q8 97 23 94 L65 88 L25 67 Q16 61 29 57 L65 55 L13 31 Q7 21 18 23 Z',
    ],
    face: { dx: 0, dy: 0 },
    top: -6,
    right: 0,
  },
  blob: {
    label: 'Orb',
    shapes: [
      'M35 66 C65 73 80 69 104 54 C134 36 176 41 201 68 C224 91 234 120 230 151 C225 192 191 220 150 220 C106 220 76 193 66 151 Q46 136 42 114 L29 105 Q22 97 33 95 L61 92 L30 76 Q21 64 35 66 Z',
    ],
    face: { dx: 0, dy: 2 },
    top: -22,
    right: 0,
  },
  square: {
    label: 'Block',
    shapes: [
      cometTail,
      'M126 72 H182 A48 48 0 0 1 230 120 V172 A48 48 0 0 1 182 220 H126 A48 48 0 0 1 78 172 V120 A48 48 0 0 1 126 72 Z',
    ],
    face: { dx: -2, dy: 4 },
    top: 2,
    right: 0,
  },
  tall: {
    label: 'Drop',
    shapes: [
      cometTail,
      'M157 54 C198 54 224 92 224 140 C224 189 196 224 157 224 C118 224 90 189 90 140 C90 92 116 54 157 54 Z',
    ],
    face: { dx: -2, dy: -2 },
    top: -14,
    right: -6,
  },
};

export interface FaceArt {
  label: string;
  /** Cut-out shapes. */
  fills: readonly string[];
  /** Cut-out strokes (for closed eyes), width 9 with round caps. */
  strokes: readonly string[];
}

export const faceArt: Readonly<Record<Avatar['face'], FaceArt>> = {
  smile: {
    label: 'Bright',
    fills: [
      'M129 129 A12 12 0 0 1 153 129 V149 A12 12 0 0 1 129 149 Z',
      'M171 129 A12 12 0 0 1 195 129 V149 A12 12 0 0 1 171 149 Z',
    ],
    strokes: [],
  },
  focus: {
    label: 'Focus',
    fills: [
      'M140 112 L118 134 L140 156 L151 145 L140 134 L151 123 Z',
      'M176 112 L198 134 L176 156 L165 145 L176 134 L165 123 Z',
    ],
    strokes: [],
  },
  curious: {
    label: 'Curious',
    fills: [
      'M140 116 A19 19 0 1 1 140 154 A19 19 0 1 1 140 116 Z',
      'M184 116 A19 19 0 1 1 184 154 A19 19 0 1 1 184 116 Z',
    ],
    strokes: [],
  },
  cheeky: {
    label: 'Wink',
    fills: [
      'M129 129 A12 12 0 0 1 153 129 V149 A12 12 0 0 1 129 149 Z',
      'M178 132 H193 A7 7 0 0 1 193 146 H178 A7 7 0 0 1 178 132 Z',
    ],
    strokes: [],
  },
  calm: {
    label: 'Calm',
    fills: [],
    strokes: ['M130 145 Q141 127 152 145', 'M172 145 Q183 127 194 145'],
  },
  sleepy: {
    label: 'Sleepy',
    fills: [
      'M128 136 H154 A6 6 0 0 1 154 148 H128 A6 6 0 0 1 128 136 Z',
      'M170 136 H196 A6 6 0 0 1 196 148 H170 A6 6 0 0 1 170 136 Z',
    ],
    strokes: [],
  },
};

export interface AccessoryArt {
  label: string;
  /** Anchored to the head top (moves with `BodyArt.top`) or to the eyes (moves with the face). */
  anchor: 'top' | 'face' | 'right';
  /** Filled shapes added to the silhouette, each separated from the body by a cut outline. */
  fills: readonly string[];
  /** Strokes added to the silhouette (width 8), separated by a cut outline. */
  strokes: readonly string[];
  /** Strokes cut out of the silhouette (width 5). */
  cuts: readonly string[];
}

export const accessoryArt: Readonly<Record<Avatar['accessory'], AccessoryArt>> = {
  none: { label: 'None', anchor: 'top', fills: [], strokes: [], cuts: [] },
  glasses: {
    label: 'Glasses',
    anchor: 'face',
    fills: [],
    strokes: [],
    cuts: [
      'M141 117 A22 22 0 1 1 141 161 A22 22 0 1 1 141 117 Z',
      'M183 117 A22 22 0 1 1 183 161 A22 22 0 1 1 183 117 Z',
      'M205 136 L224 128',
    ],
  },
  headset: {
    label: 'Headset',
    anchor: 'right',
    fills: ['M216 126 H232 A10 10 0 0 1 242 136 V164 A10 10 0 0 1 232 174 H216 Z'],
    strokes: ['M224 128 C226 74 182 44 140 50', 'M226 172 C222 196 206 206 186 204'],
    cuts: [],
  },
  cap: {
    label: 'Cap',
    anchor: 'top',
    fills: ['M96 96 C104 52 172 34 212 70 L246 80 Q256 88 244 94 L206 96 C168 88 130 88 96 96 Z'],
    strokes: [],
    cuts: [],
  },
  antenna: {
    label: 'Antenna',
    anchor: 'top',
    fills: ['M188 8 A11 11 0 1 1 188 30 A11 11 0 1 1 188 8 Z'],
    strokes: ['M170 74 L186 26'],
    cuts: [],
  },
  bow: {
    label: 'Bow',
    anchor: 'top',
    fills: [
      'M206 66 L180 50 Q172 66 182 82 Z',
      'M206 66 L232 50 Q240 66 230 82 Z',
      'M206 58 A8 8 0 1 1 206 74 A8 8 0 1 1 206 58 Z',
    ],
    strokes: [],
    cuts: [],
  },
};

export interface PaletteInfo {
  label: string;
  /** CSS variable holding the colour. */
  cssVar: string;
}

export const paletteInfo: Readonly<Record<Avatar['palette'], PaletteInfo>> = {
  ember: { label: 'Ember', cssVar: 'var(--pal-ember)' },
  sun: { label: 'Sun', cssVar: 'var(--pal-sun)' },
  moss: { label: 'Moss', cssVar: 'var(--pal-moss)' },
  ocean: { label: 'Ocean', cssVar: 'var(--pal-ocean)' },
  iris: { label: 'Iris', cssVar: 'var(--pal-iris)' },
  rose: { label: 'Rose', cssVar: 'var(--pal-rose)' },
  slate: { label: 'Slate', cssVar: 'var(--pal-slate)' },
};

export function describeAvatar(avatar: Avatar): string {
  const parts = [
    bodyArt[avatar.body].label,
    faceArt[avatar.face].label,
    paletteInfo[avatar.palette].label,
  ];
  if (avatar.accessory !== 'none') parts.push(accessoryArt[avatar.accessory].label);
  return parts.join(', ');
}
