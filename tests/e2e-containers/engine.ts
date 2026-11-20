import { spawnSync } from 'node:child_process';

/** Every engine object these tests create is named with this prefix (passed to the app). */
export const E2E_PREFIX = 'kozmo-test-e2e-';

function docker(args: string[]): string {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0)
    throw new Error(`docker ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

function lines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Names of this suite's containers, volumes and images still on the engine. */
export function leftovers(options: { keepTools?: boolean } = {}): string[] {
  const containers = lines(docker(['ps', '-a', '--format', '{{.Names}}'])).filter((n) =>
    n.startsWith(E2E_PREFIX),
  );
  const volumes = lines(docker(['volume', 'ls', '--format', '{{.Name}}'])).filter(
    (n) => n.startsWith(E2E_PREFIX) && !(options.keepTools && n === `${E2E_PREFIX}tools`),
  );
  const images = lines(docker(['images', '--format', '{{.Repository}}:{{.Tag}}'])).filter((n) =>
    n.startsWith(E2E_PREFIX),
  );
  return [...containers, ...volumes, ...images];
}

/** Containers, volumes and images of one installation of the app (its owner label). */
export function objectsOf(owner: string): string[] {
  const filter = `label=app.kozmo.owner=${owner}`;
  return [
    ...lines(docker(['ps', '-a', '--filter', filter, '--format', '{{.Names}}'])),
    ...lines(docker(['volume', 'ls', '--filter', filter, '--format', '{{.Name}}'])),
    ...lines(docker(['images', '--filter', filter, '--format', '{{.Repository}}:{{.Tag}}'])),
  ];
}

/** Removes this suite's objects, and nothing else. */
export function removeLeftovers(options: { keepTools?: boolean } = {}): void {
  for (const name of lines(docker(['ps', '-a', '--format', '{{.Names}}'])))
    if (name.startsWith(E2E_PREFIX)) {
      // The app may be removing it at this very moment.
      const result = spawnSync('docker', ['rm', '-f', '-v', name], { encoding: 'utf8' });
      if (result.status !== 0 && !/already in progress|No such container/.test(result.stderr))
        throw new Error(`docker rm ${name} failed: ${result.stderr.trim()}`);
    }
  for (const name of lines(docker(['images', '--format', '{{.Repository}}:{{.Tag}}'])))
    if (name.startsWith(E2E_PREFIX)) docker(['rmi', '-f', name]);
  for (const name of lines(docker(['volume', 'ls', '--format', '{{.Name}}'])))
    if (name.startsWith(E2E_PREFIX) && !(options.keepTools && name === `${E2E_PREFIX}tools`))
      docker(['volume', 'rm', '-f', name]);
}

export const keepTools = (): boolean => process.env['KOZMO_TEST_KEEP_TOOLS'] === '1';
