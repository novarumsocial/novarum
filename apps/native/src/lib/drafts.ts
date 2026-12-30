// Native-only: the half-typed message of each channel survives leaving it, a call or the app being killed.
// The text is stored; picked files only last for this run (their cache copies can be gone after a restart).
import { create } from 'zustand';
import { useAnchor } from './anchor';
import { maxMessageLength, type PickedFile } from './chat-state';
import { t } from './i18n';
import { storage } from './storage';
import { toast } from './toast';

export const maxFiles = 5;

const key = (channelId: string) => `draft:${channelId}`;
const files = new Map<string, PickedFile[]>();

// goes up when a share changes a channel's draft, for a composer that is already open to read it again
export const useDraftVersions = create<Record<string, number>>(() => ({}));

export const drafts = {
  text: (channelId: string) => storage.getString(key(channelId)) ?? '',
  setText: (channelId: string, text: string) =>
    text.trim() ? storage.set(key(channelId), text) : storage.remove(key(channelId)),
  files: (channelId: string) => files.get(channelId) ?? [],
  setFiles: (channelId: string, list: PickedFile[]) =>
    list.length ? files.set(channelId, list) : files.delete(channelId),
  // something shared from another app joins what is already there
  addShared(channelId: string, shared: { text: string; files: PickedFile[] }) {
    if (shared.text) {
      const text = [drafts.text(channelId), shared.text].filter(Boolean).join('\n');
      drafts.setText(channelId, text.slice(0, maxMessageLength));
      if (text.length > maxMessageLength)
        toast(t('share.textCut', { max: maxMessageLength }), { tone: 'error' });
    }
    drafts.setFiles(channelId, withNewFiles(drafts.files(channelId), shared.files));
    useDraftVersions.setState((s) => ({ [channelId]: (s[channelId] ?? 0) + 1 }));
  },
};

// adds the files that fit and says which ones didn't, instead of dropping the whole pick
export function withNewFiles(current: PickedFile[], next: PickedFile[]) {
  const { maxFileSize } = useAnchor.getState();
  const limit = maxFileSize * 1024 * 1024;
  const existing = new Set(current.map((file) => `${file.name}:${file.size}`));
  const unique = next.filter((file) => !existing.has(`${file.name}:${file.size}`));
  const oversized = unique.filter((file) => file.size > limit);
  const fitting = unique.filter((file) => file.size <= limit);
  const room = Math.max(0, maxFiles - current.length);

  const problems = [
    oversized.length &&
      t('chat.input.overLimit', {
        count: oversized.length,
        name: oversized[0]!.name,
        max: maxFileSize,
      }),
    fitting.length > room && t('chat.input.onlyFit', { max: maxFiles }),
  ].filter(Boolean);
  if (problems.length)
    toast(t('chat.input.notAdded', { problems: problems.join('; ') }), { tone: 'error' });

  return [...current, ...fitting.slice(0, room)];
}
