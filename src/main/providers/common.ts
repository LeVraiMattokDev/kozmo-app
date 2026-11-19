import type { AutonomySetup, Command } from '../../shared/model';

/** The auth volume of a provider as its agent sees it; `${authDir}` in commands. */
export const AUTH_DIR_VARIABLE = '${authDir}';

export function command(
  name: string,
  args: string[] = [],
  env: Record<string, string> = {},
): Command {
  return { command: name, args, env };
}

/** Every level, each with no session mode and no extra environment (the agent has no modes). */
export function allLevelsWithoutModes(): AutonomySetup[] {
  return (['ask', 'auto-edit', 'full'] as const).map((level) => ({
    level,
    sessionMode: null,
    env: {},
  }));
}

/**
 * A shell line for sign-in containers: links the agent's credential file to the shared auth
 * volume (writes follow the link), then runs the sign-in program.
 */
export function linkThen(file: string, program: string): Command {
  const target = `${AUTH_DIR_VARIABLE}/${file.split('/').pop() ?? 'auth.json'}`;
  const dir = file.includes('/') ? `"$HOME/${file.slice(0, file.lastIndexOf('/'))}"` : '"$HOME"';
  return command('/bin/sh', [
    '-c',
    `mkdir -p ${dir} && ln -sfn ${target} "$HOME/${file}" && exec ${program}`,
  ]);
}
