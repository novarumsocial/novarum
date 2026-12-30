// Port of apps/frontend/src/lib/components/auth-shell.svelte, plus the card and form fields every page inside it repeats on the web
import type { LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Pressable, TextInput, View, type TextInputProps } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useController, type Control, type FieldValues, type Path } from 'react-hook-form';
import { cn } from '@/lib/utils';
import { Icon } from './ui/icon';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Logo } from './logo';
import { Spinner } from './ui/spinner';
import { Text } from './ui/text';

export function AuthCard({
  title,
  description,
  children,
  footer,
  centered = true,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  centered?: boolean;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View className="flex-1 bg-background">
      <KeyboardAwareScrollView
        keyboardShouldPersistTaps="handled"
        bottomOffset={24}
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          padding: 16,
          paddingTop: insets.top + 72,
          paddingBottom: insets.bottom + 24,
        }}
      >
        <View
          className="absolute left-5 flex-row items-center gap-2.5"
          style={{ top: insets.top + 16 }}
        >
          <Logo size={36} />
          <Text className="text-2xl font-semibold tracking-tight">novarum</Text>
        </View>
        <View className="w-full max-w-md gap-5 self-center rounded-xl border border-foreground/10 bg-card p-5">
          <View className="gap-1">
            <Text
              role="heading"
              className={cn('text-xl font-semibold tracking-tight', centered && 'text-center')}
            >
              {title}
            </Text>
            {description ? (
              <Text className={cn('text-sm text-muted-foreground', centered && 'text-center')}>
                {description}
              </Text>
            ) : null}
          </View>
          {children}
          {footer ? (
            <View className="flex-row flex-wrap items-center justify-center gap-1">{footer}</View>
          ) : null}
        </View>
      </KeyboardAwareScrollView>
    </View>
  );
}

// a form field with a leading icon, wired to react-hook-form; errors show under it like the web's Form.FieldErrors
export function AuthField<T extends FieldValues>({
  control,
  name,
  label,
  icon,
  right,
  labelRight,
  className,
  ...input
}: {
  control: Control<T>;
  name: Path<T>;
  label: ReactNode;
  icon: LucideIcon;
  right?: ReactNode;
  labelRight?: ReactNode;
  className?: string;
} & TextInputProps) {
  const { field, fieldState } = useController({ control, name });
  return (
    <View className="gap-1.5">
      <View className="flex-row items-center justify-between">
        <Label className="text-xs text-muted-foreground">{label}</Label>
        {labelRight}
      </View>
      <View>
        <Input
          ref={field.ref as React.Ref<TextInput>}
          value={field.value}
          onChangeText={field.onChange}
          onBlur={field.onBlur}
          className={cn('pl-9', right ? 'pr-11' : undefined, className)}
          {...input}
        />
        <View pointerEvents="none" className="absolute top-0 left-3 h-11 justify-center">
          <Icon as={icon} size={16} className="text-muted-foreground" />
        </View>
        {right ? <View className="absolute top-0 right-0 h-11 justify-center">{right}</View> : null}
      </View>
      {fieldState.error ? (
        <Text className="text-xs text-destructive">{fieldState.error.message}</Text>
      ) : null}
    </View>
  );
}

// the label inside a primary button: the text, or a spinner + loading text
export function ButtonLabel({
  loading,
  loadingText,
  text,
}: {
  loading: boolean;
  loadingText: string;
  text: string;
}) {
  return loading ? (
    <>
      <Spinner />
      <Text>{loadingText}</Text>
    </>
  ) : (
    <Text>{text}</Text>
  );
}

export const TextLink = ({ onPress, children }: { onPress: () => void; children: ReactNode }) => (
  <Pressable accessibilityRole="link" onPress={onPress} hitSlop={14}>
    <Text className="text-sm font-medium text-link">{children}</Text>
  </Pressable>
);
