/**
 * The geometry of bot avatars: Kozmo's comet, re-drawn as a kit of bodies, faces and
 * accessories in a 256 × 256 box. Everything is one silhouette in the bot's colour; faces and
 * accessory details are cut out of it (they show what is behind), so an avatar reads on any
 * surface and in both themes.
 */
import type { Avatar } from '../../../shared/model';

function circle(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
}

function pill(x: number, y: number, w: number, h: number, r: number): string {
  return `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}Z`;
}

function star(cx: number, cy: number, r: number): string {
  const points: string[] = [];
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? r : r * 0.46;
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    points.push(
      `${(cx + radius * Math.cos(angle)).toFixed(1)} ${(cy + radius * Math.sin(angle)).toFixed(1)}`,
    );
  }
  return `M${points.join('L')}Z`;
}

function heart(cx: number, cy: number): string {
  return `M${cx} ${cy + 15}C${cx - 24} ${cy - 1} ${cx - 13} ${cy - 19} ${cx} ${cy - 7}C${cx + 13} ${cy - 19} ${cx + 24} ${cy - 1} ${cx} ${cy + 15}Z`;
}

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

/** The comet's tail, from its lower root on the head round to its upper tip. */
const tail = 'L28 84Q20 78 32 75L65 70L23 38Q15 28 28 30';

export const bodyArt: Readonly<Record<Avatar['body'], BodyArt>> = {
  round: {
    label: 'Comet',
    shapes: [
      `M28 30C80 35 134 42 181 69C215 89 234 117 230 151C225 192 191 220 150 220C106 220 75 190 75 152C75 142 78 132 81 125${tail}Z`,
    ],
    face: { dx: 0, dy: 0 },
    top: 0,
    right: 0,
  },
  wide: {
    label: 'Flare',
    shapes: [
      'M18 23C68 32 131 34 176 61C214 81 235 114 230 151C225 192 191 220 150 220C106 220 75 190 75 152C75 142 78 132 81 125L16 104Q8 97 23 94L65 88L25 67Q16 61 29 57L65 55L13 31Q7 21 18 23Z',
    ],
    face: { dx: 0, dy: 0 },
    top: -6,
    right: 0,
  },
  blob: {
    label: 'Orb',
    shapes: [
      'M35 66C65 73 80 69 104 54C134 36 176 41 201 68C224 91 234 120 230 151C225 192 191 220 150 220C106 220 76 193 66 151Q46 136 42 114L29 105Q22 97 33 95L61 92L30 76Q21 64 35 66Z',
    ],
    face: { dx: 0, dy: 2 },
    top: -22,
    right: 0,
  },
  square: {
    label: 'Block',
    shapes: [
      `M28 30C84 34 138 70 180 70A50 50 0 0 1 230 120V170A50 50 0 0 1 180 220H128A50 50 0 0 1 78 170V123${tail}Z`,
    ],
    face: { dx: -8, dy: 6 },
    top: 0,
    right: 0,
  },
  tall: {
    label: 'Drop',
    shapes: [
      `M28 30C80 33 118 50 158 50C198 50 226 90 226 138C226 188 198 224 158 224C118 224 90 190 90 140C90 135 90 131 91 127${tail}Z`,
    ],
    face: { dx: -4, dy: -1 },
    top: -18,
    right: -4,
  },
  ghost: {
    label: 'Ghost',
    shapes: [
      `M28 30C80 35 134 42 181 69C215 89 230 117 230 151V200A25.83 25.83 0 0 1 178.33 200A25.83 25.83 0 0 1 126.67 200A25.83 25.83 0 0 1 75 200V152C75 142 78 132 81 125${tail}Z`,
    ],
    face: { dx: -8, dy: 0 },
    top: 0,
    right: 0,
  },
  mini: {
    label: 'Sprite',
    shapes: [
      `M28 30C86 36 152 54 190 90C214 112 228 136 224 166C219 200 194 224 160 224C124 224 98 200 98 166C98 156 100 148 104 141${tail}Z`,
    ],
    face: { dx: -1, dy: 26 },
    top: 20,
    right: -6,
  },
};

export interface FaceArt {
  label: string;
  /** Cut-out shapes. */
  fills: readonly string[];
  /** Cut-out strokes (width 9, round caps). */
  strokes: readonly string[];
  /** Filled back in on top of the cut-outs (pupils). */
  dots: readonly string[];
}

const eyeL = 'M129 129A12 12 0 0 1 153 129V149A12 12 0 0 1 129 149Z';
const eyeR = 'M171 129A12 12 0 0 1 195 129V149A12 12 0 0 1 171 149Z';

export const faceArt: Readonly<Record<Avatar['face'], FaceArt>> = {
  smile: { label: 'Bright', fills: [eyeL, eyeR], strokes: [], dots: [] },
  happy: {
    label: 'Happy',
    fills: [pill(131, 114, 22, 34, 11), pill(171, 114, 22, 34, 11)],
    strokes: ['M146 164Q162 178 178 164'],
    dots: [],
  },
  curious: {
    label: 'Curious',
    fills: [circle(140, 135, 19), circle(184, 135, 19)],
    strokes: [],
    dots: [],
  },
  look: {
    label: 'Looking',
    fills: [circle(140, 135, 20), circle(184, 135, 20)],
    strokes: [],
    dots: [circle(146, 139, 9), circle(190, 139, 9)],
  },
  cheeky: {
    label: 'Wink',
    fills: [eyeL, 'M178 132H193A7 7 0 0 1 193 146H178A7 7 0 0 1 178 132Z'],
    strokes: [],
    dots: [],
  },
  calm: {
    label: 'Calm',
    fills: [],
    strokes: ['M130 145Q141 127 152 145', 'M172 145Q183 127 194 145'],
    dots: [],
  },
  sleepy: {
    label: 'Sleepy',
    fills: [
      'M128 136H154A6 6 0 0 1 154 148H128A6 6 0 0 1 128 136Z',
      'M170 136H196A6 6 0 0 1 196 148H170A6 6 0 0 1 170 136Z',
    ],
    strokes: [],
    dots: [],
  },
  focus: {
    label: 'Focus',
    fills: [
      'M140 112L118 134L140 156L151 145L140 134L151 123Z',
      'M176 112L198 134L176 156L165 145L176 134L165 123Z',
    ],
    strokes: [],
    dots: [],
  },
  grumpy: {
    label: 'Grumpy',
    fills: [
      'M122 122L156 134V140A14 14 0 0 1 128 144Q122 138 122 122Z',
      'M202 122L168 134V140A14 14 0 0 0 196 144Q202 138 202 122Z',
    ],
    strokes: [],
    dots: [],
  },
  wow: {
    label: 'Wow',
    fills: [
      circle(140, 126, 13),
      circle(184, 126, 13),
      'M151 162a11 13 0 1 0 22 0a11 13 0 1 0 -22 0Z',
    ],
    strokes: [],
    dots: [],
  },
  stars: {
    label: 'Starry',
    fills: [star(139, 136, 21), star(185, 136, 21)],
    strokes: [],
    dots: [],
  },
  hearts: {
    label: 'Smitten',
    fills: [heart(139, 136), heart(185, 136)],
    strokes: [],
    dots: [],
  },
  shades: {
    label: 'Shades',
    fills: [
      'M114 122H210V130H206V138A18 18 0 0 1 170 138V132H154V138A18 18 0 0 1 118 138V130H114Z',
    ],
    strokes: [],
    dots: [],
  },
  dizzy: {
    label: 'Dizzy',
    fills: [],
    strokes: ['M129 125L151 147', 'M151 125L129 147', 'M173 125L195 147', 'M195 125L173 147'],
    dots: [],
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
  /** Shapes cut out of the silhouette. */
  holes: readonly string[];
}

const nothing = { fills: [], strokes: [], cuts: [], holes: [] } as const;

export const accessoryArt: Readonly<Record<Avatar['accessory'], AccessoryArt>> = {
  none: { label: 'None', anchor: 'top', ...nothing },
  glasses: {
    label: 'Glasses',
    anchor: 'face',
    ...nothing,
    cuts: [
      'M141 117A22 22 0 1 1 141 161A22 22 0 1 1 141 117Z',
      'M183 117A22 22 0 1 1 183 161A22 22 0 1 1 183 117Z',
      'M205 136L224 128',
    ],
  },
  monocle: {
    label: 'Monocle',
    anchor: 'face',
    ...nothing,
    cuts: ['M183 115A24 24 0 1 1 183 163A24 24 0 1 1 183 115Z', 'M201 155Q214 176 204 198'],
  },
  mustache: {
    label: 'Moustache',
    anchor: 'face',
    ...nothing,
    holes: [
      'M162 168C152 158 136 160 128 172C140 176 152 180 162 174C172 180 184 176 196 172C188 160 172 158 162 168Z',
    ],
  },
  headset: {
    label: 'Headset',
    anchor: 'right',
    ...nothing,
    fills: ['M216 126H232A10 10 0 0 1 242 136V164A10 10 0 0 1 232 174H216Z'],
    strokes: ['M224 128C226 74 182 44 140 50', 'M226 172C222 196 206 206 186 204'],
  },
  antenna: {
    label: 'Antenna',
    anchor: 'top',
    ...nothing,
    fills: ['M188 8A11 11 0 1 1 188 30A11 11 0 1 1 188 8Z'],
    strokes: ['M170 74L186 26'],
  },
  cap: {
    label: 'Cap',
    anchor: 'top',
    ...nothing,
    fills: ['M96 96C104 52 172 34 212 70L246 80Q256 88 244 94L206 96C168 88 130 88 96 96Z'],
  },
  tophat: {
    label: 'Top hat',
    anchor: 'top',
    ...nothing,
    fills: [
      'M142 22H206Q212 22 212 28V70H228Q236 70 236 78Q236 86 228 86H120Q112 86 112 78Q112 70 120 70H136V28Q136 22 142 22Z',
    ],
    cuts: ['M138 58H210'],
  },
  crown: {
    label: 'Crown',
    anchor: 'top',
    ...nothing,
    fills: ['M130 84L122 34L148 56L172 24L196 56L222 34L214 84Z'],
  },
  halo: {
    label: 'Halo',
    anchor: 'top',
    ...nothing,
    strokes: ['M126 40A46 12 0 1 0 218 40A46 12 0 1 0 126 40Z'],
  },
  horns: {
    label: 'Horns',
    anchor: 'top',
    ...nothing,
    fills: [
      'M160 80C156 60 160 44 170 30C180 44 188 60 192 84Z',
      'M200 92C206 74 216 62 232 54C234 72 232 90 226 110Z',
    ],
  },
  sprout: {
    label: 'Sprout',
    anchor: 'top',
    ...nothing,
    fills: [
      'M176 52C166 28 140 22 126 30C132 52 156 62 176 52Z',
      'M176 52C182 30 204 22 220 28C216 50 196 60 176 52Z',
    ],
    strokes: ['M176 78V52'],
  },
  flower: {
    label: 'Flower',
    anchor: 'top',
    ...nothing,
    fills: [
      circle(204, 44, 12),
      circle(222, 57, 12),
      circle(215, 78, 12),
      circle(193, 78, 12),
      circle(186, 57, 12),
    ],
    holes: [circle(204, 63, 8)],
  },
  bow: {
    label: 'Bow',
    anchor: 'top',
    ...nothing,
    fills: [
      'M206 66L180 50Q172 66 182 82Z',
      'M206 66L232 50Q240 66 230 82Z',
      'M206 58A8 8 0 1 1 206 74A8 8 0 1 1 206 58Z',
    ],
  },
};

export interface PaletteInfo {
  label: string;
  /** CSS variable holding the colour. */
  cssVar: string;
}

export const paletteInfo: Readonly<Record<Avatar['palette'], PaletteInfo>> = {
  ruby: { label: 'Ruby', cssVar: 'var(--pal-ruby)' },
  ember: { label: 'Ember', cssVar: 'var(--pal-ember)' },
  sun: { label: 'Sun', cssVar: 'var(--pal-sun)' },
  lime: { label: 'Lime', cssVar: 'var(--pal-lime)' },
  moss: { label: 'Moss', cssVar: 'var(--pal-moss)' },
  mint: { label: 'Mint', cssVar: 'var(--pal-mint)' },
  ocean: { label: 'Ocean', cssVar: 'var(--pal-ocean)' },
  cobalt: { label: 'Cobalt', cssVar: 'var(--pal-cobalt)' },
  iris: { label: 'Iris', cssVar: 'var(--pal-iris)' },
  grape: { label: 'Grape', cssVar: 'var(--pal-grape)' },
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
