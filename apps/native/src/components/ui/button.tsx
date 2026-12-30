// Port of apps/frontend/src/lib/components/ui/button (shadcn-svelte -> react-native-reusables style)
import { cva, type VariantProps } from 'class-variance-authority';
import { Pressable, type PressableProps } from 'react-native';
import { cn } from '@/lib/utils';
import { TextClassContext } from './text';

const buttonVariants = cva(
  'flex-row items-center justify-center gap-2 rounded-lg active:scale-[0.97]',
  {
    variants: {
      variant: {
        default: 'bg-primary active:opacity-90',
        destructive:
          'bg-destructive/10 active:bg-destructive/20 dark:bg-destructive/20 dark:active:bg-destructive/30',
        outline:
          'border border-border bg-background active:bg-muted dark:border-input dark:bg-input/30',
        secondary: 'bg-secondary active:opacity-80',
        ghost: 'active:bg-muted',
        link: '',
      },
      size: {
        default: 'min-h-11 px-4',
        sm: 'min-h-10 px-3',
        lg: 'min-h-12 rounded-xl px-6',
        icon: 'min-h-11 min-w-11',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  }
);

const buttonTextVariants = cva('text-sm font-medium', {
  variants: {
    variant: {
      default: 'font-semibold text-primary-foreground',
      destructive: 'text-destructive',
      outline: 'text-foreground',
      secondary: 'text-secondary-foreground',
      ghost: 'text-foreground',
      link: 'text-link underline',
    },
  },
  defaultVariants: { variant: 'default' },
});

type ButtonProps = PressableProps & VariantProps<typeof buttonVariants> & { className?: string };

export function Button({ className, variant, size, disabled, ...props }: ButtonProps) {
  return (
    <TextClassContext.Provider value={buttonTextVariants({ variant })}>
      <Pressable
        role="button"
        disabled={disabled}
        className={cn(buttonVariants({ variant, size }), disabled && 'opacity-50', className)}
        // small and icon buttons still take a finger-sized (48dp) tap
        hitSlop={size === 'sm' || size === 'icon' ? 4 : undefined}
        {...props}
      />
    </TextClassContext.Provider>
  );
}
