/** Messages between the interface and the highlighting worker. Plain data only. */

/** One run of text with an optional token class (for example `hl-keyword`). */
export type Segment = readonly [className: string | null, text: string];
export type Line = readonly Segment[];

export type DiffRowKind = 'context' | 'add' | 'del' | 'gap';

export interface DiffRow {
  kind: DiffRowKind;
  oldLine: number | null;
  newLine: number | null;
  /** Highlighted text of the line; for a gap, empty. */
  segments: Line;
  /** For a gap: how many unchanged lines are hidden. */
  hidden?: number;
}

export interface DiffResult {
  rows: DiffRow[];
  added: number;
  removed: number;
}

export type WorkerRequest =
  | { id: number; kind: 'highlight'; code: string; language: string | null }
  | {
      id: number;
      kind: 'diff';
      oldText: string;
      newText: string;
      language: string | null;
      context: number;
    };

export type WorkerResponse =
  | { id: number; kind: 'highlight'; lines: Line[] }
  | { id: number; kind: 'diff'; result: DiffResult }
  | { id: number; kind: 'error' };

const extensions: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'xml',
  xml: 'xml',
  svg: 'xml',
  md: 'markdown',
  markdown: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  sql: 'sql',
  lua: 'lua',
  pl: 'perl',
  r: 'r',
  diff: 'diff',
  patch: 'diff',
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  graphql: 'graphql',
};

/** Language for a file name, or `null` when unknown. */
export function languageForPath(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (name === 'dockerfile') return 'dockerfile';
  if (name === 'makefile') return 'makefile';
  const dot = name.lastIndexOf('.');
  if (dot === -1) return null;
  return extensions[name.slice(dot + 1)] ?? null;
}

/** Normalises a code fence's info string ("ts", "TypeScript", "shell session"). */
export function languageForFence(info: string | undefined): string | null {
  const word = (info ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!word) return null;
  const aliases: Record<string, string> = {
    sh: 'bash',
    shell: 'bash',
    console: 'bash',
    zsh: 'bash',
    js: 'javascript',
    ts: 'typescript',
    py: 'python',
    yml: 'yaml',
    html: 'xml',
    rs: 'rust',
    'c++': 'cpp',
    'c#': 'csharp',
    text: 'plaintext',
    txt: 'plaintext',
  };
  return aliases[word] ?? extensions[word] ?? word;
}
