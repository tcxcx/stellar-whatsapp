import * as Haptics from 'expo-haptics';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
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
import { newKey } from './approval';
import { useAwake } from './awake';
import { useMagnet } from './lava/magnet';
import { Lava } from './lava/room';
import { homeOf, scaleOf } from './lava/scene';
import { RADIUS } from './lava/shape';
import { Logo } from './logo';
import type { Signals } from './meeting/closeness';
import { type Event, holdFor, roleOf, type State } from './meeting/machine';
import { useMeeting } from './meeting/use-meeting';
import { wordsFor } from './meeting/words';
import { NumberPill } from './pill';
import { Button, color, Copy, font, Keypad, Panel, Row, Tabs } from './ui';
import { money, t } from './words/spoken';

const arrive = () =>
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

type NearbyProps = {
  readonly api: Api;
  readonly overview: Overview;
  readonly onSignedOut: () => void;
  readonly onChanged: () => void;
  readonly onTuning?: () => void;
  readonly onSplit: () => void;
  readonly onTables: (heard: Signals, now: number) => void;
  readonly onHistory: () => void;
  readonly onAccount: () => void;
  /** Bills that are still open. They show only while nothing else is going on. */
  readonly children?: ReactNode;
};
export function Nearby(props: NearbyProps) {
  const { api, overview, onSignedOut, onChanged, onTuning } = props;
  const { state, send, closeness } = useMeeting(api, onSignedOut, props.onTables);
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const role = roleOf(state);
  // The kit takes its zero when it starts, so it starts while the phones are still apart.
  const inFlow = role !== null && state.at !== 'stopped';
  const { tooClose, ...magnet } = useMagnet(inFlow);
  useAwake(inFlow);

  const hold = holdFor(state);
  useEffect(() => {
    if (hold > 0) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }, [hold]);
  const paid = state.at === 'sent' || state.at === 'received';
  const refresh = useRef(onChanged);
  refresh.current = onChanged;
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
  const crossing = paid && !arrived;
  const letGoAt = 'letGoAt' in state ? state.letGoAt : null;
  const number = !paid && 'number' in state ? state.number : null;

  const [title, line] = crossing
    ? [role === 'receiver' ? t.nearby.arriving : t.nearby.leaving, '']
    : wordsFor(t, state);
  const below = height - homeOf(0, height).y - RADIUS * scaleOf(height);
  const amount = role === 'sender' || paid ? ('amount' in state ? state.amount : null) : null;

  return (
    <View style={styles.screen}>
      <Lava
        role={role === 'receiver' ? 'receiver' : 'sender'}
        amount={amount}
        closeness={closeness}
        hold={hold}
        landing={role === 'receiver' && state.at !== 'stopped'}
        magnet={magnet}
        letGoAt={letGoAt}
        onArrive={onArrive}
      />
      <Logo closeness={closeness} linked={paid ? !arrived : hold > 0} onLongPress={onTuning} />
      {state.at === 'home' ? (
        <View style={[styles.corners, { top: insets.top + 18 }]} pointerEvents="box-none">
          <Corner label={t.account.open} onPress={props.onAccount} />
          <Corner label={t.home.history} onPress={props.onHistory} />
        </View>
      ) : null}
      {number !== null ? (
        <NumberPill number={number} matched={hold === 1} top={insets.top + 8} />
      ) : null}
      <Panel title={title} line={line} warning={tooClose ? t.moveMagnet : null}>
        {state.at === 'home' ? props.children : null}
        <Actions
          state={state}
          crossing={crossing}
          send={send}
          api={api}
          overview={overview}
          onChanged={onChanged}
          onSplit={props.onSplit}
          rowHeight={Math.min(56, Math.max(40, (below - insets.bottom - 250) / 4))}
        />
      </Panel>
    </View>
  );
}

const Corner = ({ label, onPress }: { readonly label: string; readonly onPress: () => void }) => (
  <Pressable accessibilityRole="button" hitSlop={12} onPress={onPress}>
    <Text style={styles.corner} maxFontSizeMultiplier={1.3}>
      {label}
    </Text>
  </Pressable>
);

function Actions(props: {
  readonly state: State;
  readonly crossing: boolean;
  readonly send: (event: Event) => void;
  readonly api: Api;
  readonly overview: Overview;
  readonly onChanged: () => void;
  readonly onSplit: () => void;
  readonly rowHeight: number;
}) {
  const { state, send, overview } = props;
  const cancel = <Button kind="quiet" label={t.cancel} onPress={() => send({ type: 'cancel' })} />;
  switch (state.at) {
    case 'home': {
      const currencies = overview.capabilities.sendCurrencies;
      // Whatever they have most of is the likeliest thing to send.
      const [first] = [...currencies].sort(
        (a, b) => (available(overview, b) ?? 0) - (available(overview, a) ?? 0)
      );
      const { testMoney } = overview.capabilities;
      const gift = testMoney && first && available(overview, first) === 0 ? testMoney : null;
      const giftAmount = gift ? money(gift.amountCents, 'USD') : '';
      return (
        <>
          <Copy>
            {gift?.state === 'coming' ? t.home.testComing(giftAmount) : have(overview, currencies)}
          </Copy>
          {gift?.state === 'offered' ? (
            <TestMoney api={props.api} amount={giftAmount} onAsked={props.onChanged} />
          ) : first ? (
            <Button
              label={t.home.send}
              disabled={gift !== null}
              onPress={() => send({ type: 'send', currency: first })}
            />
          ) : null}
          <Row>
            <Button kind="quiet" label={t.home.receive} onPress={() => send({ type: 'receive' })} />
            <Button kind="quiet" label={t.home.split} onPress={props.onSplit} />
          </Row>
        </>
      );
    }
    case 'amount': {
      const { cents, currency } = state.amount;
      const most = available(overview, currency);
      const tooMuch = most !== null && cents > most;
      const pick = (amount: typeof state.amount) => send({ type: 'pick', amount });
      return (
        <>
          {overview.capabilities.sendCurrencies.length > 1 ? (
            <Tabs
              options={t.currencies}
              value={currency}
              onChange={(next) => pick({ cents, currency: next })}
            />
          ) : null}
          <Keypad
            cents={cents}
            rowHeight={props.rowHeight}
            onChange={(next) => pick({ cents: next, currency })}
          />
          <Row>
            {cancel}
            <Button
              label={tooMuch ? t.nearby.notEnough : t.next}
              disabled={cents === 0 || tooMuch}
              onPress={() => send({ type: 'look' })}
            />
          </Row>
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
            <Button label={t.tryAgain} onPress={() => send({ type: 'retry_radio' })} />
          ) : null}
          {settings ? (
            <Button kind="quiet" label={t.openSettings} onPress={() => openSettings(problem)} />
          ) : null}
          <Button kind="quiet" label={t.back} onPress={() => send({ type: 'done' })} />
        </>
      );
    }
    case 'choosing':
      return (
        <>
          <Row>
            {state.choices.map((number) => (
              <Button
                key={number}
                kind="choice"
                label={String(number)}
                disabled={state.answer !== null}
                onPress={() => send({ type: 'answer', number })}
              />
            ))}
          </Row>
          <Button
            kind="quiet"
            label={t.noneOfThese}
            disabled={state.answer !== null}
            onPress={() => send({ type: 'answer', number: null })}
          />
        </>
      );
    case 'review':
      return (
        <>
          <Button
            label={state.payment.kind === 'failed' ? t.tryAgain : t.approve}
            disabled={state.payment.kind === 'preparing'}
            onPress={() => send({ type: 'approve', key: newKey() })}
          />
          {cancel}
        </>
      );
    case 'approving':
      return state.sheetOpen ? null : (
        <>
          <Button label={t.reopen} onPress={() => send({ type: 'reopen' })} />
          <Button
            kind="quiet"
            label={t.nearby.cancelPayment}
            onPress={() => send({ type: 'cancel' })}
          />
        </>
      );
    case 'settling':
      return <Button kind="quiet" label={t.close} onPress={() => send({ type: 'cancel' })} />;
    case 'incoming':
      return (
        <Button
          kind="quiet"
          label={state.approved ? t.close : t.nearby.stopWaiting}
          onPress={() => send({ type: 'cancel' })}
        />
      );
    case 'sent':
    case 'received':
      return props.crossing ? (
        <Button kind="quiet" label={t.close} onPress={() => send({ type: 'done' })} />
      ) : (
        <Button label={t.done} onPress={() => send({ type: 'done' })} />
      );
    case 'stopped':
      return <Button label={t.nearby.startAgain} onPress={() => send({ type: 'done' })} />;
    default:
      return cancel;
  }
}

function TestMoney(props: {
  readonly api: Api;
  readonly amount: string;
  readonly onAsked: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const ask = () => {
    setAsking(true);
    props.api.askForTestMoney(newKey()).then(props.onAsked, () => setAsking(false));
  };
  return <Button label={t.home.getTest(props.amount)} disabled={asking} onPress={ask} />;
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

/** Null while the server has no fresh balance. It checks again when the payment is prepared. */
function available(overview: Overview, currency: 'USD' | 'EUR') {
  const held = overview.balances?.filter((balance) => balance.currency === currency);
  return held ? held.reduce((sum, balance) => sum + balance.availableCents, 0) : null;
}
function have(overview: Overview, currencies: readonly ('USD' | 'EUR')[]) {
  const held = currencies.flatMap((currency) => {
    const cents = available(overview, currency);
    return cents === null ? [] : [{ cents, currency }];
  });
  const some = held.filter(({ cents }) => cents > 0);
  const amounts = (some.length ? some : held.slice(0, 1)).map((held) =>
    money(held.cents, held.currency)
  );
  return amounts.length ? t.home.have(amounts) : t.home.noBalance;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  corners: {
    position: 'absolute',
    left: 24,
    right: 24,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  corner: { color: color.iris, fontFamily: font.strong, fontSize: 15, lineHeight: 24 },
});
