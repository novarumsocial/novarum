// Port of apps/frontend/src/lib/formatDate.ts
import { t } from './i18n';
import { settings } from './settings';

const timeOptions = { hour: '2-digit', minute: '2-digit' } as const;

export function formatTime(date: Date): string {
  const { timeFormat } = settings();
  if (timeFormat === 'auto') return date.toLocaleTimeString(undefined, timeOptions);
  return date.toLocaleTimeString('en-US', { ...timeOptions, hour12: timeFormat === '12hr' });
}

export function formatDate(date: Date): string {
  // show today, yesterday or date in their locale
  const now = new Date();
  const yesterday = new Date();
  yesterday.setDate(now.getDate() - 1);

  if (date.toDateString() === now.toDateString()) return t('date.today');
  if (date.toDateString() === yesterday.toDateString()) return t('date.yesterday');
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// Native-only: the short time of a list row, like phone chat apps: "14:05" today, "Yesterday", "Tue" this week,
// "12 Nov" this year, "12 Nov 2025" before that
export function formatShortDate(date: Date, now = new Date()): string {
  const formatted = formatDate(date);
  if (formatted === t('date.today')) return formatTime(date);
  if (formatted === t('date.yesterday')) return formatted;
  const days = (now.getTime() - date.getTime()) / 86_400_000;
  if (days < 7) return date.toLocaleDateString(undefined, { weekday: 'short' });
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
