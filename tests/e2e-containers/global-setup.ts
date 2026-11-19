import { keepTools, removeLeftovers } from './engine';

/** Starts from a clean engine (this suite's objects only). */
export default function setup(): void {
  removeLeftovers({ keepTools: keepTools() });
}
