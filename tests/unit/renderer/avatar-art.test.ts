import { describe, expect, it } from 'vitest';
import {
  AvatarSchema,
  avatarAccessories,
  avatarBodies,
  avatarFaces,
  avatarPalettes,
} from '../../../src/shared/model';
import {
  accessoryArt,
  bodyArt,
  describeAvatar,
  faceArt,
  paletteInfo,
} from '../../../src/renderer/ui/bots/avatarArt';

describe('the avatar kit', () => {
  it('draws every part an avatar can name', () => {
    for (const body of avatarBodies) expect(bodyArt[body].shapes.length).toBeGreaterThan(0);
    for (const face of avatarFaces) {
      const art = faceArt[face];
      expect(art.fills.length + art.strokes.length).toBeGreaterThan(0);
    }
    for (const accessory of avatarAccessories) {
      const art = accessoryArt[accessory];
      const drawn = art.fills.length + art.strokes.length + art.cuts.length + art.holes.length;
      expect(drawn > 0).toBe(accessory !== 'none');
    }
    for (const palette of avatarPalettes)
      expect(paletteInfo[palette].cssVar).toBe(`var(--pal-${palette})`);
  });

  it('gives every part its own name', () => {
    const unique = (labels: string[]): boolean => new Set(labels).size === labels.length;
    expect(unique(avatarBodies.map((b) => bodyArt[b].label))).toBe(true);
    expect(unique(avatarFaces.map((f) => faceArt[f].label))).toBe(true);
    expect(unique(avatarAccessories.map((a) => accessoryArt[a].label))).toBe(true);
    expect(unique(avatarPalettes.map((p) => paletteInfo[p].label))).toBe(true);
  });

  it('only uses well-formed paths', () => {
    const paths = [
      ...avatarBodies.flatMap((b) => bodyArt[b].shapes),
      ...avatarFaces.flatMap((f) => [
        ...faceArt[f].fills,
        ...faceArt[f].strokes,
        ...faceArt[f].dots,
      ]),
      ...avatarAccessories.flatMap((a) => {
        const art = accessoryArt[a];
        return [...art.fills, ...art.strokes, ...art.cuts, ...art.holes];
      }),
    ];
    for (const d of paths) {
      expect(d).toMatch(/^M[-\d.]/);
      expect(d).toMatch(/^[MLHVCQAZmlhvcqaz\d\s.,-]+$/);
      expect(d).not.toMatch(/NaN|undefined/);
    }
  });

  it('still accepts every avatar the first version stored', () => {
    for (const body of ['round', 'square', 'tall', 'wide', 'blob'])
      for (const face of ['smile', 'focus', 'calm', 'curious', 'sleepy', 'cheeky'])
        for (const palette of ['ember', 'ocean', 'moss', 'iris', 'sun', 'slate', 'rose'])
          for (const accessory of ['none', 'glasses', 'headset', 'cap', 'antenna', 'bow'])
            expect(AvatarSchema.safeParse({ body, face, palette, accessory }).success).toBe(true);
  });

  it('describes an avatar in words', () => {
    expect(
      describeAvatar({ body: 'round', face: 'happy', palette: 'iris', accessory: 'crown' }),
    ).toBe('Comet, Happy, Iris, Crown');
  });
});
