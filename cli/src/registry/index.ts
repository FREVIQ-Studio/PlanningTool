import { accountCommands } from '../commands/account';
import { adminCommands } from '../commands/admin';
import { buildCommands } from '../commands/build';
import { chatCommands } from '../commands/chat';
import { collabCommands } from '../commands/collab';
import { docCommands } from '../commands/doc';
import { storyCommands } from '../commands/story';
import { knowledgeCommands } from '../commands/knowledge';
import { issueCommands } from '../commands/issue';
import { metaCommands } from '../commands/meta';
import { playtestCommands } from '../commands/playtest';
import type { Cmd } from './types';

export const commands: Cmd[] = [];
commands.push(...accountCommands, ...buildCommands, ...docCommands, ...issueCommands, ...playtestCommands, ...collabCommands, ...chatCommands, ...storyCommands, ...knowledgeCommands, ...adminCommands, ...metaCommands(() => commands));

const seen = new Set<string>();
for (const c of commands) {
  if (seen.has(c.name)) throw new Error(`명령 이름 중복: ${c.name}`);
  seen.add(c.name);
}

export function findCommand(name: string): Cmd | undefined {
  return commands.find((c) => c.name === name);
}
