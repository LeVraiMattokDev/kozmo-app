// Escape sequences (colours, cursor moves, window titles) and control characters, removed for
// plain display: a bot's text and tool output are shown as data, never interpreted.
const sequences =
  // eslint-disable-next-line no-control-regex -- matching control characters is the point.
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-Z\\-_]?/g;
// eslint-disable-next-line no-control-regex -- C0 controls but tab and newline, and DEL.
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
// Bidirectional overrides and isolates, which can make text read differently from what it is.
const bidi = /[‪-‮⁦-⁩]/g;

/** Text as a terminal would leave it on screen: a carriage return starts its line again. */
function overprint(text: string): string {
  if (!text.includes('\r')) return text;
  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line;
      const cut = trimmed.lastIndexOf('\r');
      return cut === -1 ? trimmed : trimmed.slice(cut + 1);
    })
    .join('\n');
}

/** Output of a program, for plain display. */
export function stripAnsi(text: string): string {
  return overprint(text.replace(sequences, '')).replace(controls, '').replace(bidi, '');
}

/** A short label from a bot (a tool title, a file name): one line of plain text. */
export function cleanLabel(text: string): string {
  return stripAnsi(text).replace(/\s*\n\s*/g, ' ');
}
