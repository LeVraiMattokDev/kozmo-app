import type { ChildProcess } from 'node:child_process';
import {
  TEST_PREFIX,
  engineAnswers,
  engineName,
  leftoverTestObjects,
  removeTestObjects,
  startPodmanService,
  stopPodmanServices,
} from './engine';

let podman: ChildProcess | null = null;

/** Makes sure the engine answers (starting a Podman API service when needed) and starts clean. */
export async function setup(): Promise<void> {
  if (!(await engineAnswers())) {
    if (engineName() !== 'podman')
      throw new Error('Docker does not answer; start it or set DOCKER_HOST');
    podman = await startPodmanService();
  }
  await removeTestObjects({ keepTools: process.env['KOZMO_TEST_KEEP_TOOLS'] === '1' });
}

/** Removes every object with the test prefix, whatever happened, and stops the Podman service it started. */
export async function teardown(): Promise<void> {
  try {
    const keepTools = process.env['KOZMO_TEST_KEEP_TOOLS'] === '1';
    await removeTestObjects({ keepTools });
    const left = (await leftoverTestObjects()).filter(
      (n) => !(keepTools && n === `${TEST_PREFIX}tools`),
    );
    if (left.length > 0) throw new Error(`Test objects left on the engine: ${left.join(', ')}`);
  } finally {
    if (podman) {
      podman.kill('SIGTERM');
      podman = null;
      // A test may have restarted the service on the same socket.
      stopPodmanServices();
    }
  }
}
