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
import { Button, color, Copy, font, Title } from './ui';

export function Shell(props: {
  readonly title: string;
  readonly line: string;
  readonly onTuning?: () => void;
  readonly children?: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView behavior="padding" style={styles.screen}>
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

const PROBLEMS = {
  code: 'That code did not work. Ask for a new one in WhatsApp.',
  network: 'We could not reach Pasillo. Check your connection and try again.',
  whatsapp: 'We could not open WhatsApp. Send "Pasillo login en" to Pasillo there.',
} as const;

export function Connect(props: {
  readonly api: Api;
  readonly expired: boolean;
  readonly onConnected: () => void;
  readonly onTuning?: () => void;
}) {
  const { api, expired, onConnected } = props;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<keyof typeof PROBLEMS | null>(null);
  const [number, setNumber] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.whatsappNumber().then(
      (found) => live && setNumber(found),
      () => {}
    );
    return () => {
      live = false;
    };
  }, [api]);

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
    Linking.openURL(`https://wa.me/${number}?text=${encodeURIComponent('Pasillo login en')}`).catch(
      () => setProblem('whatsapp')
    );
  }

  return (
    <Shell
      title={expired ? 'Connect again' : 'Connect your wallet'}
      line="Get a code in WhatsApp and enter it here."
      onTuning={props.onTuning}
    >
      <Button
        kind="quiet"
        label="Get a code in WhatsApp"
        disabled={!number}
        onPress={openWhatsApp}
      />
      <TextInput
        accessibilityLabel="Code from WhatsApp"
        placeholder="Code from WhatsApp"
        placeholderTextColor="#a49ab9"
        value={code}
        onChangeText={setCode}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        maxLength={24}
        style={styles.input}
      />
      {problem ? (
        <Copy style={styles.warning} accessibilityLiveRegion="polite">
          {PROBLEMS[problem]}
        </Copy>
      ) : null}
      <Button
        label={busy ? 'Connecting' : 'Connect'}
        disabled={busy || clean.length !== 16}
        onPress={() => void connect()}
      />
    </Shell>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.night },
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
