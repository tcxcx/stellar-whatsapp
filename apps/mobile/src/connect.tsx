import { useEffect, useState } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Linking,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type Api, ApiError } from './api';
import { RestingLava } from './lava/room';
import { Button, color, Copy, font, Title } from './ui';
import { language, t } from './words/spoken';

export function Shell(props: {
  readonly title: string;
  readonly line: string;
  readonly onTuning?: () => void;
  readonly isTyping?: boolean;
  readonly children?: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView behavior="padding" style={styles.screen}>
      <RestingLava drained={props.isTyping} />
      <View
        style={[
          styles.page,
          { paddingTop: insets.top + 8, paddingBottom: Math.max(insets.bottom, 20) },
        ]}
      >
        <Pressable
          accessibilityRole="image"
          accessibilityLabel="Pasillo"
          onLongPress={props.onTuning}
        >
          <Image
            source={require('../assets/brand.png')}
            style={styles.lockup}
            resizeMode="contain"
          />
        </Pressable>
        <View style={styles.space} />
        <View style={styles.words}>
          <Title>{props.title}</Title>
          <Copy>{props.line}</Copy>
        </View>
        {props.children}
      </View>
    </KeyboardAvoidingView>
  );
}

/** Pasillo answers this message with a code, in the same language. */
const ASK = `Pasillo login ${language}`;
const { problems } = t.connect;

export function Connect(props: {
  readonly api: Api;
  readonly expired: boolean;
  readonly onConnected: () => void;
  readonly onTuning?: () => void;
}) {
  const { api, expired, onConnected } = props;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [isTyping, setTyping] = useState(false);
  const [problem, setProblem] = useState<keyof typeof problems | null>(null);
  const [number, setNumber] = useState<string | null>();
  useEffect(() => {
    let live = true;
    api.whatsappNumber().then(
      (found) => live && setNumber(found),
      () => live && setNumber(null)
    );
    return () => {
      live = false;
    };
  }, [api]);

  const manual = number === null || problem === 'whatsapp';
  const clean = code.toLowerCase().replace(/[^0-9a-f]/g, '');
  async function connect() {
    setBusy(true);
    setProblem(null);
    try {
      await api.connect(clean);
      onConnected();
    } catch (error) {
      setProblem(error instanceof ApiError && error.status === 401 ? 'code' : 'network');
      setBusy(false);
    }
  }
  function openWhatsApp() {
    Linking.openURL(`https://wa.me/${number}?text=${encodeURIComponent(ASK)}`).catch(() =>
      setProblem('whatsapp')
    );
  }

  return (
    <Shell
      title={expired ? t.connect.again : t.connect.title}
      line={manual ? problems.whatsapp : t.connect.line}
      onTuning={props.onTuning}
      isTyping={isTyping}
    >
      {manual ? (
        <Copy selectable accessibilityLiveRegion="polite">
          {ASK}
        </Copy>
      ) : (
        <Button kind="quiet" label={t.connect.getCode} disabled={!number} onPress={openWhatsApp} />
      )}
      <TextInput
        accessibilityLabel={t.connect.code}
        placeholder={t.connect.code}
        placeholderTextColor="#a49ab9"
        value={code}
        onChangeText={setCode}
        onFocus={() => setTyping(true)}
        onBlur={() => setTyping(false)}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        maxLength={24}
        style={styles.input}
      />
      {problem && problem !== 'whatsapp' ? (
        <Copy style={styles.warning} accessibilityLiveRegion="polite">
          {problems[problem]}
        </Copy>
      ) : null}
      <Button
        label={busy ? t.connect.connecting : t.connect.connect}
        disabled={busy || clean.length !== 16}
        onPress={() => void connect()}
      />
    </Shell>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { flex: 1, paddingHorizontal: 24, gap: 12 },
  lockup: { width: 108, height: 45, alignSelf: 'center' },
  space: { flex: 1 },
  words: { gap: 8, paddingBottom: 12 },
  warning: { color: color.warning },
  input: {
    minHeight: 56,
    borderRadius: 28,
    paddingHorizontal: 24,
    backgroundColor: color.ink,
    borderWidth: 1,
    borderColor: 'rgba(176, 138, 255, 0.35)',
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 18,
    textAlign: 'center',
  },
});
