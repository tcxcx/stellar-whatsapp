import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  Image,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Api, Overview } from './api';
import { money } from './dots';
import { Drop } from './drop/drop';
import { useMagnet } from './drop/magnet';
import { DROP_RADIUS, homeOf } from './drop/scene';
import { type Event, pullFor, roleOf, type State } from './meeting/machine';
import { newKey, useMeeting } from './meeting/use-meeting';
import { wordsFor } from './meeting/words';
import { Button, color, Copy, font, Keypad, Title } from './ui';

const arrive = () =>
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

type NearbyProps = {
  readonly api: Api;
  readonly overview: Overview;
  readonly onSignedOut: () => void;
  readonly onPaid: () => void;
  readonly onTuning?: () => void;
};
export function Nearby({ api, overview, onSignedOut, onPaid, onTuning }: NearbyProps) {
  const [state, send] = useMeeting(api, onSignedOut);
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const role = roleOf(state);
  // The kit takes its zero when it starts, so it starts while the phones are still apart.
  const inFlow = role !== null && state.at !== 'stopped';
  const { tooClose, ...magnet } = useMagnet(inFlow);

  const joined = state.at === 'choosing' || state.at === 'review' || state.at === 'showing';
  useEffect(() => {
    if (joined) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }, [joined]);
  const paid = state.at === 'sent' || state.at === 'received';
  const refresh = useRef(onPaid);
  refresh.current = onPaid;
  useEffect(() => {
    if (paid) refresh.current();
  }, [paid]);
  useEffect(() => {
    if (state.at === 'home') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      send({ type: 'cancel' });
      return true;
    });
    return () => back.remove();
  }, [send, state.at]);
  const [arrived, setArrived] = useState(false);
  const onArrive = useCallback(() => {
    arrive();
    setArrived(true);
  }, []);
  useEffect(() => {
    if (!paid) setArrived(false);
  }, [paid]);
  // The neck and the crossing drop pass through the space the logo uses.
  const logo = !(state.at === 'approving' || state.at === 'settling' || (paid && !arrived));

  const [title, line] = wordsFor(state);
  const below = height - homeOf(0, height).y - DROP_RADIUS;
  const amount = role === 'sender' || paid ? ('amount' in state ? state.amount : null) : null;

  return (
    <View style={styles.screen}>
      <Drop
        // A new attempt starts from rest. The same attempt keeps one drop from start to finish.
        key={role ?? 'home'}
        role={role === 'receiver' ? 'receiver' : 'sender'}
        amount={amount}
        pull={pullFor(state)}
        landing={role === 'receiver' && !(state.at === 'showing' && state.number !== null)}
        magnet={magnet}
        strained={state.at === 'approving' || state.at === 'settling' || state.at === 'incoming'}
        confirmed={paid}
        onArrive={onArrive}
      />
      <Pressable
        accessibilityRole="image"
        accessibilityLabel="Pasillo"
        onLongPress={onTuning}
        style={[styles.brand, { top: insets.top + 8, opacity: logo ? 1 : 0 }]}
      >
        <Image source={require('../assets/brand.png')} style={styles.lockup} resizeMode="contain" />
      </Pressable>
      {state.at === 'showing' && state.number !== null ? (
        <Text
          style={[styles.number, { top: homeOf(0, height).y - 60 }]}
          accessibilityLabel={`Your number is ${[...String(state.number)].join(' ')}`}
        >
          {state.number}
        </Text>
      ) : null}
      <View style={[styles.panel, { paddingBottom: Math.max(insets.bottom, 20) }]}>
        <View style={styles.words} accessibilityLiveRegion="polite">
          <Title>{title}</Title>
          {line ? <Copy>{line}</Copy> : null}
          {tooClose ? (
            <Copy style={styles.warning}>Move the magnet a little farther away.</Copy>
          ) : null}
        </View>
        <Actions
          state={state}
          send={send}
          overview={overview}
          rowHeight={Math.min(56, Math.max(40, (below - insets.bottom - 200) / 4))}
        />
      </View>
    </View>
  );
}

function Actions(props: {
  readonly state: State;
  readonly send: (event: Event) => void;
  readonly overview: Overview;
  readonly rowHeight: number;
}) {
  const { state, send, overview } = props;
  const cancel = <Button kind="quiet" label="Cancel" onPress={() => send({ type: 'cancel' })} />;
  switch (state.at) {
    case 'home': {
      const currencies = overview.capabilities.sendCurrencies;
      return (
        <>
          <Copy>{have(overview, currencies)}</Copy>
          {currencies.map((currency) => (
            <Button
              key={currency}
              label={currencies.length > 1 ? `Send ${NAMES[currency]}` : 'Send'}
              onPress={() => send({ type: 'send', currency })}
            />
          ))}
          <Button kind="quiet" label="Receive" onPress={() => send({ type: 'receive' })} />
        </>
      );
    }
    case 'amount': {
      const { cents, currency } = state.amount;
      const most = available(overview, currency);
      const tooMuch = most !== null && cents > most;
      return (
        <>
          <Keypad
            cents={cents}
            rowHeight={props.rowHeight}
            onChange={(next) => send({ type: 'pick', cents: next })}
          />
          <View style={styles.row}>
            <View style={styles.grow}>{cancel}</View>
            <View style={styles.grow}>
              <Button
                label={tooMuch ? 'More than you have' : 'Next'}
                disabled={cents === 0 || tooMuch}
                onPress={() => send({ type: 'look' })}
              />
            </View>
          </View>
        </>
      );
    }
    case 'radio_blocked': {
      const { problem } = state;
      const settings = problem === 'off' || problem === 'denied' || problem === 'location_off';
      const canRetry = settings || problem === 'failed';
      return (
        <>
          {canRetry ? (
            <Button label="Try again" onPress={() => send({ type: 'retry_radio' })} />
          ) : null}
          {settings ? (
            <Button kind="quiet" label="Open Settings" onPress={() => openSettings(problem)} />
          ) : null}
          <Button kind="quiet" label="Back" onPress={() => send({ type: 'done' })} />
        </>
      );
    }
    case 'choosing':
      return (
        <>
          <View style={styles.row}>
            {state.choices.map((number) => (
              <Button
                key={number}
                kind="choice"
                label={String(number)}
                disabled={state.answered}
                onPress={() => send({ type: 'answer', number })}
              />
            ))}
          </View>
          <Button
            kind="quiet"
            label="None of these"
            disabled={state.answered}
            onPress={() => send({ type: 'answer', number: null })}
          />
        </>
      );
    case 'review':
      return (
        <>
          <Button
            label={state.payment.kind === 'failed' ? 'Try again' : 'Review and approve'}
            disabled={state.payment.kind === 'preparing'}
            onPress={() => send({ type: 'approve', key: newKey() })}
          />
          {cancel}
        </>
      );
    case 'approving':
      return state.sheetOpen ? null : (
        <>
          <Button label="Open approval again" onPress={() => send({ type: 'reopen' })} />
          <Button kind="quiet" label="Cancel payment" onPress={() => send({ type: 'cancel' })} />
        </>
      );
    case 'settling':
      return null;
    case 'incoming':
      return state.approved ? null : (
        <Button kind="quiet" label="Stop waiting" onPress={() => send({ type: 'cancel' })} />
      );
    case 'sent':
    case 'received':
      return <Button label="Done" onPress={() => send({ type: 'done' })} />;
    case 'stopped':
      return <Button label="Start again" onPress={() => send({ type: 'done' })} />;
    default:
      return cancel;
  }
}

const ANDROID_SETTINGS = {
  off: 'android.settings.BLUETOOTH_SETTINGS',
  location_off: 'android.settings.LOCATION_SOURCE_SETTINGS',
} as const;
function openSettings(problem: 'off' | 'denied' | 'location_off') {
  const opened =
    Platform.OS === 'android' && problem !== 'denied'
      ? Linking.sendIntent(ANDROID_SETTINGS[problem])
      : Linking.openSettings();
  opened.catch(() => {});
}

const NAMES = { USD: 'dollars', EUR: 'euros' } as const;
/** Null while the server has no fresh balance. It checks again when the payment is prepared. */
function available(overview: Overview, currency: 'USD' | 'EUR') {
  const held = overview.balances?.filter((balance) => balance.currency === currency);
  return held ? held.reduce((sum, balance) => sum + balance.availableCents, 0) : null;
}
function have(overview: Overview, currencies: readonly ('USD' | 'EUR')[]) {
  const amounts = currencies.flatMap((currency) => {
    const cents = available(overview, currency);
    return cents === null ? [] : [money(cents, currency)];
  });
  return amounts.length
    ? `You have ${amounts.join(' and ')}.`
    : 'Your balance is not available right now.';
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.night },
  brand: { position: 'absolute', alignSelf: 'center' },
  lockup: { width: 108, height: 45 },
  number: {
    position: 'absolute',
    alignSelf: 'center',
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 104,
    lineHeight: 120,
    letterSpacing: 4,
    fontVariant: ['tabular-nums'],
  },
  panel: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 24, gap: 12 },
  words: { gap: 8, paddingBottom: 12 },
  warning: { color: color.warning },
  row: { flexDirection: 'row', gap: 12 },
  grow: { flex: 1 },
});
