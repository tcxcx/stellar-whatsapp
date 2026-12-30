import * as Haptics from 'expo-haptics';
import type { Fund } from '@stellar-whatsapp/nearby';
import { useCallback, useEffect, useState } from 'react';
import {
  BackHandler,
  Linking,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { newKey } from './approval';
import { useAwake } from './awake';
import { useMagnet } from './lava/magnet';
import { Lava } from './lava/room';
import { homeOf, scaleOf } from './lava/scene';
import { type Point, RADIUS } from './lava/shape';
import { Logo } from './logo';
import { type Event, holdFor, roleOf, type State } from './meeting/machine';
import type { MeetingFlow } from './meeting/use-meeting';
import { wordsFor } from './meeting/words';
import { NumberPill } from './pill';
import { Bar, Button, Copy, Keypad, Panel, Row, Tabs } from './ui';
import { money, t } from './words/spoken';

export const arrive = () =>
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

export const richest = (funds: readonly Fund[]) =>
  [...funds].sort((a, b) => (b.availableCents ?? 0) - (a.availableCents ?? 0));

export function Nearby(props: {
  readonly meeting: MeetingFlow;
  readonly funds: readonly Fund[];
  /** Where the drop was on the page that led here. */
  readonly drop: Point | null;
  readonly onSplit: () => void;
  readonly onClose: () => void;
  readonly onTuning?: () => void;
}) {
  const { meeting, funds, drop, onClose, onTuning } = props;
  const { state, send, closeness } = meeting;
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
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (state.at === 'home') onClose();
      else send({ type: 'cancel' });
      return true;
    });
    return () => back.remove();
  }, [send, onClose, state.at]);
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
        from={drop}
        letGoAt={letGoAt}
        onArrive={onArrive}
      />
      <Logo closeness={closeness} linked={paid ? !arrived : hold > 0} onLongPress={onTuning} />
      {state.at === 'home' ? (
        <View style={[styles.bar, { top: insets.top }]}>
          <Bar onClose={onClose} />
        </View>
      ) : null}
      {number !== null ? (
        <NumberPill number={number} matched={hold === 1} top={insets.top + 8} />
      ) : null}
      <Panel title={title} line={line} warning={tooClose ? t.moveMagnet : null}>
        <Actions
          state={state}
          crossing={crossing}
          send={send}
          funds={funds}
          onSplit={props.onSplit}
          rowHeight={Math.min(56, Math.max(40, (below - insets.bottom - 250) / 4))}
        />
      </Panel>
    </View>
  );
}

function Actions(props: {
  readonly state: State;
  readonly crossing: boolean;
  readonly send: (event: Event) => void;
  readonly funds: readonly Fund[];
  readonly onSplit: () => void;
  readonly rowHeight: number;
}) {
  const { state, send, funds } = props;
  const cancel = <Button kind="quiet" label={t.cancel} onPress={() => send({ type: 'cancel' })} />;
  switch (state.at) {
    case 'home': {
      const [first] = richest(funds);
      const amounts = richest(funds).flatMap(({ availableCents, currency }) =>
        availableCents ? [money(availableCents, currency)] : []
      );
      return (
        <>
          {amounts.length ? <Copy>{t.home.have(amounts)}</Copy> : null}
          {first ? (
            <Button
              label={t.home.send}
              onPress={() => send({ type: 'send', currency: first.currency })}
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
      const most = funds.find((fund) => fund.currency === currency)?.availableCents;
      const tooMuch = most != null && cents > most;
      const pick = (amount: typeof state.amount) => send({ type: 'pick', amount });
      return (
        <>
          {funds.length > 1 ? (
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

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: { position: 'absolute', left: 0, right: 0 },
});
