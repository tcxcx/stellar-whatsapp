import { Children, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text as NativeText,
  type TextProps,
  View,
} from 'react-native';
import { useLayout } from './window-regions';
import { t } from './words/spoken';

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

/** The words and the buttons under the lava. */
export function Panel(props: {
  readonly title: string;
  readonly line?: string;
  readonly warning?: string | null;
  readonly children?: ReactNode;
}) {
  const { controls, sideBySide, insets, panelTop } = useLayout();
  return (
    <ScrollView
      style={[styles.panel, controls, { top: panelTop }]}
      contentContainerStyle={[
        styles.actions,
        {
          paddingBottom: Math.max(insets.bottom, 20),
          justifyContent: sideBySide ? 'center' : 'flex-end',
        },
      ]}
    >
      <View style={styles.words} accessibilityLiveRegion="polite">
        <Title>{props.title}</Title>
        {props.line ? <Copy>{props.line}</Copy> : null}
        {props.warning ? <Copy style={styles.warning}>{props.warning}</Copy> : null}
      </View>
      {props.children}
    </ScrollView>
  );
}

/** Buttons side by side, all as wide as each other. */
export const Row = ({ children }: { readonly children: ReactNode }) => (
  <View style={styles.row}>
    {Children.map(children, (child) => child && <View style={styles.grow}>{child}</View>)}
  </View>
);

/** The name of the screen and the way out of it. */
export function Bar({ title, onClose }: { readonly title?: string; readonly onClose: () => void }) {
  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t.close}
        hitSlop={8}
        onPress={onClose}
        style={({ pressed }) => [styles.close, pressed && styles.pressed]}
      >
        <NativeText style={styles.cross} allowFontScaling={false}>
          ✕
        </NativeText>
      </Pressable>
      {title ? (
        <NativeText accessibilityRole="header" style={styles.barTitle} numberOfLines={1}>
          {title}
        </NativeText>
      ) : null}
      <View style={styles.close} />
    </View>
  );
}

/** Two or three choices, of which one is on. */
export function Tabs<T extends string>(props: {
  readonly options: Readonly<Record<T, string>>;
  /** Null while nobody has chosen. */
  readonly value: T | null;
  readonly onChange: (value: T) => void;
}) {
  return (
    <View accessibilityRole="tablist" style={styles.tabs}>
      {(Object.entries(props.options) as [T, string][]).map(([value, label]) => {
        const selected = value === props.value;
        return (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            onPress={() => props.onChange(value)}
            style={[styles.tab, selected && styles.tabOn]}
          >
            <NativeText style={[styles.tabLabel, selected && styles.tabLabelOn]}>
              {label}
            </NativeText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Something small to decide without leaving the screen. */
export function Sheet(props: {
  readonly title: string;
  readonly line?: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const { form, insets } = useLayout();
  return (
    <Modal
      transparent
      animationType="fade"
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}
      statusBarTranslucent
      onRequestClose={props.onClose}
    >
      <Pressable
        accessibilityLabel={t.close}
        style={[StyleSheet.absoluteFill, styles.scrim]}
        onPress={props.onClose}
      />
      <KeyboardAvoidingView
        behavior="padding"
        style={[styles.sheetSpace, { paddingTop: insets.top }]}
        pointerEvents="box-none"
      >
        <ScrollView
          style={[styles.sheet, form]}
          contentContainerStyle={[
            styles.sheetContent,
            { paddingBottom: Math.max(insets.bottom, 20) },
          ]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <View style={styles.words}>
            <Title style={styles.sheetTitle}>{props.title}</Title>
            {props.line ? <Copy>{props.line}</Copy> : null}
          </View>
          {props.children}
          <Button kind="quiet" label={t.close} onPress={props.onClose} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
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
          accessibilityLabel={key === 'delete' ? t.deleteKey : key}
          onPress={() => props.onChange(pressKey(props.cents, key))}
          style={({ pressed }) => [
            styles.key,
            { height: props.rowHeight },
            pressed && styles.keyPressed,
          ]}
        >
          <NativeText style={key === 'delete' ? styles.deleteLabel : styles.keyLabel}>
            {key === 'delete' ? t.deleteKey : key}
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
    paddingHorizontal: 12,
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
  label: { color: '#ffffff', fontFamily: font.strong, fontSize: 17, textAlign: 'center' },
  choiceLabel: { fontSize: 27, letterSpacing: 1, fontVariant: ['tabular-nums'] },
  panel: { position: 'absolute', bottom: 0 },
  actions: { flexGrow: 1, paddingHorizontal: 24, gap: 12 },
  words: { gap: 8, paddingBottom: 12 },
  warning: { color: color.warning },
  row: { flexDirection: 'row', gap: 12 },
  grow: { flex: 1 },
  bar: { height: 48, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 12 },
  close: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cross: { color: color.cloud, fontSize: 16 },
  barTitle: {
    flex: 1,
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 17,
    textAlign: 'center',
  },
  tabs: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 24,
    backgroundColor: 'rgba(176, 138, 255, 0.12)',
  },
  tab: {
    flex: 1,
    minHeight: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabOn: { backgroundColor: 'rgba(114, 39, 255, 0.62)' },
  tabLabel: { color: color.soft, fontFamily: font.regular, fontSize: 15 },
  tabLabelOn: { color: '#ffffff', fontFamily: font.strong },
  scrim: { backgroundColor: 'rgba(5, 3, 13, 0.72)' },
  sheetSpace: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    flexGrow: 0,
    backgroundColor: '#160d31',
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
  },
  sheetContent: {
    paddingTop: 28,
    paddingHorizontal: 24,
    gap: 12,
  },
  sheetTitle: { fontSize: 22, lineHeight: 28 },
  keypad: { flexDirection: 'row', flexWrap: 'wrap' },
  key: { width: '33.333%', alignItems: 'center', justifyContent: 'center', borderRadius: 24 },
  keyPressed: { backgroundColor: 'rgba(176, 138, 255, 0.16)' },
  keyLabel: { color: color.cloud, fontFamily: font.strong, fontSize: 25 },
  deleteLabel: { color: color.soft, fontFamily: font.regular, fontSize: 16 },
});
