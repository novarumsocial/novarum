// Native-only: one tappable row inside a <Sheet>, like a dropdown-menu item on the web
import { Check, type LucideIcon } from 'lucide-react-native';
import { Pressable } from 'react-native';
import { cn } from '@/lib/utils';
import { Icon } from './icon';
import { Text } from './text';

export function SheetItem({
  icon,
  label,
  onPress,
  destructive,
  disabled,
  selected,
}: {
  icon?: LucideIcon;
  label: string;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  // a choice in a list of options: shows a check on the right when it is the current one
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole={selected === undefined ? 'button' : 'radio'}
      accessibilityState={{ disabled, checked: selected }}
      onPress={onPress}
      disabled={disabled}
      className={cn(
        'mx-2 min-h-12 flex-row items-center gap-3 rounded-xl px-3',
        destructive ? 'active:bg-destructive/15' : 'active:bg-accent',
        disabled && 'opacity-50'
      )}
    >
      {icon && (
        <Icon
          as={icon}
          size={18}
          className={destructive ? 'text-destructive' : 'text-muted-foreground'}
        />
      )}
      <Text className={cn('flex-1 text-base', destructive && 'text-destructive')}>{label}</Text>
      {selected && <Icon as={Check} size={18} className="text-link" />}
    </Pressable>
  );
}
