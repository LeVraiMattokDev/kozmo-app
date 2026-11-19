import type * as acp from '@agentclientprotocol/sdk';
import type { Autonomy, ToolKind } from '../../shared/model';

const editKinds: readonly ToolKind[] = ['edit', 'delete', 'move'];
const safeKinds: readonly ToolKind[] = ['read', 'search', 'think', 'switch-mode'];

/**
 * Whether a permission request must be shown to the person, given the bot's autonomy:
 * - `ask`: everything except reading, searching and thinking.
 * - `auto-edit`: commands, network and unknown tools; edits are allowed.
 * - `full`: nothing.
 */
export function needsApproval(autonomy: Autonomy, kind: ToolKind): boolean {
  if (autonomy === 'full') return false;
  if (safeKinds.includes(kind)) return false;
  if (autonomy === 'auto-edit' && editKinds.includes(kind)) return false;
  return true;
}

/** The option to pick when the bot's autonomy allows the tool: a one-time allow if offered. */
export function automaticAllowOption(
  options: readonly acp.PermissionOption[],
): acp.PermissionOption | null {
  return (
    options.find((o) => o.kind === 'allow_once') ??
    options.find((o) => o.kind === 'allow_always') ??
    null
  );
}
