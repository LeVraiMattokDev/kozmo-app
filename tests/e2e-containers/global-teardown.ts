import { keepTools, leftovers, removeLeftovers } from './engine';

/** Removes everything this suite created, whatever happened, and checks nothing is left. */
export default function teardown(): void {
  removeLeftovers({ keepTools: keepTools() });
  const left = leftovers({ keepTools: keepTools() });
  if (left.length > 0) throw new Error(`Test objects left on the engine: ${left.join(', ')}`);
}
