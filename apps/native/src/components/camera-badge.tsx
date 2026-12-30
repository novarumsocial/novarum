// Native-only: the web shows a camera over a picture on hover; a phone has no hover, so it sits on the corner
import { Camera } from 'lucide-react-native';
import { View } from 'react-native';
import { cn } from '@/lib/utils';
import { Icon } from './ui/icon';
import { Spinner } from './ui/spinner';

// `className` sets the border to the color of the surface behind the picture
export function CameraBadge({ busy, className }: { busy: boolean; className: string }) {
  return (
    <View
      className={cn(
        'absolute -right-1 -bottom-1 size-8 items-center justify-center rounded-full border-2 bg-secondary',
        className
      )}
    >
      {busy ? <Spinner /> : <Icon as={Camera} size={14} className="text-secondary-foreground" />}
    </View>
  );
}
