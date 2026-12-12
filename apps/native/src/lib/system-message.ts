// Port of apps/frontend/src/lib/system-message.ts
import type { SystemMessage } from 'anchor/system-message';
import { t } from '@/lib/i18n';

type Person = { displayName?: string | null; username: string };
const nameOf = (person: Person) => person.displayName || person.username;
const list = (targets: Person[]) => {
  const names = targets.map(nameOf);
  return names.length > 1
    ? t('systemMessage.listAnd', { names: names.slice(0, -1).join(', '), last: names.at(-1)! })
    : names[0];
};

export function formatDuration(seconds: number) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

/** "Ana added Leo", "Missed call from Ana"... for a message the homeserver wrote. */
export function systemText(system: SystemMessage, author: Person) {
  const who = nameOf(author);
  switch (system.type) {
    case 'group.created':
      return t('systemMessage.groupCreated', { who });
    case 'member.added':
      return t('systemMessage.memberAdded', { who, targets: list(system.targets) });
    case 'member.removed':
      return t('systemMessage.memberRemoved', { who, targets: list(system.targets) });
    case 'member.left':
      return t('systemMessage.memberLeft', { who });
    case 'bot.added':
      return t('systemMessage.botAdded', { who, targets: list(system.targets) });
    case 'bot.removed':
      return t('systemMessage.botRemoved', { who, targets: list(system.targets) });
    case 'owner.changed':
      return t('systemMessage.ownerChanged', { who, targets: list(system.targets) });
    case 'group.renamed':
      return system.name
        ? t('systemMessage.groupRenamed', { who, name: system.name })
        : t('systemMessage.groupNameRemoved', { who });
    case 'group.icon':
      return t('systemMessage.groupIcon', { who });
    case 'call':
      if (system.missed) return t('systemMessage.callMissed', { who });
      return system.durationSeconds === null
        ? t('systemMessage.callStarted', { who })
        : t('systemMessage.callLasted', { who, duration: formatDuration(system.durationSeconds) });
  }
}
