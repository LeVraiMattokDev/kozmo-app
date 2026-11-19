// Escape sequences (colours, cursor moves, titles) removed for plain display.
const pattern =
  // eslint-disable-next-line no-control-regex -- matching control characters is the point.
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]|\r(?!\n)/g;

export function stripAnsi(text: string): string {
  return text.replace(pattern, '');
}
