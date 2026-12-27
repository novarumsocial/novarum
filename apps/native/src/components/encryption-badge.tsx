// Port of apps/frontend/src/lib/components/encryption-badge.svelte
// The web's tooltip is the message's long-press sheet here, which shows the same label.
import { Lock, LockOpen, ShieldAlert, ShieldCheck, type LucideIcon } from 'lucide-react-native';
import { View } from 'react-native';
import type { Encryption } from 'anchor/e2ee-client';
import { Icon } from '@/components/ui/icon';

type Badge = { icon: LucideIcon; label: string; warn?: boolean };

export function describeEncryption(encryption: Encryption): Badge | null {
  if (encryption.state === 'none') {
    if (!encryption.missing) return null;
    return { icon: LockOpen, label: 'Not encrypted: the server can read this' };
  }
  if (encryption.state === 'failed') {
    return { icon: ShieldAlert, label: encryption.reason, warn: true };
  }
  if (encryption.trust === 'changed') {
    return {
      icon: ShieldAlert,
      label: 'Encrypted, but their identity changed. Open their profile to check it.',
      warn: true,
    };
  }
  if (encryption.wrongTime) {
    return {
      icon: ShieldAlert,
      label:
        'Encrypted, but the server says it was sent at another time. This is the time its author signed.',
      warn: true,
    };
  }
  const proof = encryption.deniable ? 'Encrypted, deniable' : 'Encrypted and signed';
  return encryption.trust === 'verified'
    ? { icon: ShieldCheck, label: `${proof} by a verified identity` }
    : { icon: Lock, label: proof };
}

export function EncryptionBadge({
  encryption,
  className,
}: {
  encryption: Encryption;
  className?: string;
}) {
  const badge = describeEncryption(encryption);
  if (!badge) return null;
  const { icon, label, warn } = badge;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} className={className}>
      <Icon as={icon} size={12} className={warn ? 'text-amber-500' : 'text-muted-foreground/50'} />
    </View>
  );
}
