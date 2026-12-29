import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text as NativeText, type TextProps, View } from 'react-native';

export const color = {
  night: '#05030d',
  ink: '#0b071b',
  violet: '#7227ff',
  iris: '#b08aff',
  lavender: '#e7defc',
  cloud: '#f4f1fa',
  soft: '#cdc7de',
  warning: '#ffbda4',
} as const;
export const font = {
  regular: 'Manrope_500Medium',
  strong: 'Manrope_700Bold',
} as const;

export function Title(props: TextProps) {
  return <NativeText accessibilityRole="header" {...props} style={[styles.title, props.style]} />;
}
export function Copy(props: TextProps) {
  return <NativeText {...props} style={[styles.copy, props.style]} />;
}

type ButtonProps = {
  readonly label: string;
  readonly onPress: () => void;
  readonly kind?: 'primary' | 'quiet' | 'choice';
  readonly disabled?: boolean;
  readonly children?: ReactNode;
};
export function Button({ label, onPress, kind = 'primary', disabled, children }: ButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        styles[kind],
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      {children ?? (
        <NativeText style={[styles.label, kind === 'choice' && styles.choiceLabel]}>
          {label}
        </NativeText>
      )}
    </Pressable>
  );
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0', 'delete'] as const;
const LARGEST_CENTS = 999_999;
/** Types cents from the right, the way a card terminal does. */
export function pressKey(cents: number, key: (typeof KEYS)[number]) {
  if (key === 'delete') return Math.floor(cents / 10);
  const next = key === '00' ? cents * 100 : cents * 10 + Number(key);
  return next > LARGEST_CENTS ? cents : next;
}
export function Keypad(props: {
  readonly cents: number;
  readonly rowHeight: number;
  readonly onChange: (cents: number) => void;
}) {
  return (
    <View style={styles.keypad}>
      {KEYS.map((key) => (
        <Pressable
          key={key}
          accessibilityRole="button"
          accessibilityLabel={key === 'delete' ? 'Delete' : key}
          onPress={() => props.onChange(pressKey(props.cents, key))}
          style={({ pressed }) => [
            styles.key,
            { height: props.rowHeight },
            pressed && styles.keyPressed,
          ]}
        >
          <NativeText style={key === 'delete' ? styles.deleteLabel : styles.keyLabel}>
            {key === 'delete' ? 'Delete' : key}
          </NativeText>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  title: {
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.6,
    textAlign: 'center',
  },
  copy: {
    color: color.soft,
    fontFamily: font.regular,
    fontSize: 16,
    lineHeight: 23,
    textAlign: 'center',
  },
  button: {
    minHeight: 56,
    borderRadius: 28,
    paddingHorizontal: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: color.violet },
  quiet: { backgroundColor: 'rgba(176, 138, 255, 0.14)' },
  choice: {
    flex: 1,
    minHeight: 72,
    backgroundColor: 'rgba(176, 138, 255, 0.2)',
    paddingHorizontal: 8,
  },
  pressed: { transform: [{ scale: 0.966 }] },
  disabled: { opacity: 0.4 },
  label: { color: '#ffffff', fontFamily: font.strong, fontSize: 17 },
  choiceLabel: { fontSize: 27, letterSpacing: 1, fontVariant: ['tabular-nums'] },
  keypad: { flexDirection: 'row', flexWrap: 'wrap' },
  key: { width: '33.333%', alignItems: 'center', justifyContent: 'center', borderRadius: 24 },
  keyPressed: { backgroundColor: 'rgba(176, 138, 255, 0.16)' },
  keyLabel: { color: color.cloud, fontFamily: font.strong, fontSize: 25 },
  deleteLabel: { color: color.soft, fontFamily: font.regular, fontSize: 16 },
});
