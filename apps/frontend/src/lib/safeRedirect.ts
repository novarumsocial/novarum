import { goto } from '$app/navigation';

export function safeRedirect(value: string | null) {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/guilds';

  return value;
}

// goto rejects paths that match no route, so a made-up ?redirect= can't strand the user
export const gotoRedirect = (value: string | null) =>
  goto(safeRedirect(value)).catch(() => goto('/guilds'));
