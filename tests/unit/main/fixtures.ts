import type { Bot, Conversation } from '../../../src/shared/model';
import type { StoredComputer } from '../../../src/main/storage/store';

let counter = 0;
const nextId = (prefix: string): string => `${prefix}${++counter}`;

export function makeComputer(overrides: Partial<StoredComputer> = {}): StoredComputer {
  return {
    id: nextId('c'),
    botId: 'pending',
    kind: 'local',
    state: 'missing',
    image: null,
    localPath: '/tmp/somewhere',
    localPathOwned: true,
    homePath: '/',
    sharedFolders: [],
    error: null,
    createdAt: 1,
    ...overrides,
  };
}

export function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: nextId('b'),
    name: 'Ada',
    avatar: { body: 'round', face: 'smile', palette: 'ocean', accessory: 'none' },
    role: 'Researcher',
    instructions: 'Be helpful.',
    providerId: 'fake',
    model: null,
    autonomy: 'ask',
    computerId: 'c0',
    agentCommand: null,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    position: 0,
    ...overrides,
  };
}

export function makeConversation(
  botId: string,
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id: nextId('v'),
    botId,
    origin: null,
    title: 'New conversation',
    titleIsCustom: false,
    agentSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ...overrides,
  };
}
