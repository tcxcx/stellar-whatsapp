/** The phone of whoever paid the bill, from the camera until everyone is square. */
import { progressOf } from '@stellar-whatsapp/nearby';
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useAnimatedStyle } from 'react-native-reanimated';
import { useLayout } from '../window-regions';
import type { HostSplit } from '../api';
import { Bar, Button, color, font, Keypad, Panel, Row, Tabs } from '../ui';
import { money, t } from '../words/spoken';
import { CameraPage, useCamera, Viewfinder } from './camera';
import { CheckPage } from './check';
import { POURED, unitFor } from './draw';
import { Faces } from './faces';
import { type Act, actFor, clearFor } from './glass';
import { ListPage } from './list';
import type { Event, Hosting, State } from './machine';
import { othersOf } from './people';
import { type Open, Sheets } from './sheets';
import { Stage, useBoard } from './stage';
import type { SplitFlow } from './use-split';
import { refusal, titleOf } from './words';

const joined = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
const released = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
const squared = () =>
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

/** The last share lands and its line fills before everything runs together. */
const LANDS_MS = (POURED + 0.4) * 1000;
/** When the last share of a bill that is all paid was let go. Null while somebody still owes. */
function lastLetGo(split: HostSplit) {
  const moments = othersOf(split).flatMap(({ letGoAt }) => (letGoAt === null ? [] : [letGoAt]));
  return moments.length > 0 && progressOf(split).settled ? Math.max(...moments) : null;
}
function useEnding(state: State) {
  const [from, setFrom] = useState<number | null>(null);
  const last = state.at === 'hosting' ? lastLetGo(state.split) : null;
  useEffect(() => {
    if (last === null) {
      setFrom(null);
      return;
    }
    const timer = setTimeout(
      () => {
        setFrom(Date.now());
        squared();
      },
      Math.max(0, last + LANDS_MS - Date.now())
    );
    return () => clearTimeout(timer);
  }, [last]);
  return [from, setFrom] as const;
}

/** A tap for everyone who sits down, and a heavier one for every share that is let go. */
function useTouch(state: State) {
  const seats = state.at === 'hosting' ? othersOf(state.split) : [];
  const count = seats.length;
  const before = useRef(count);
  useEffect(() => {
    if (count > before.current) joined();
    before.current = count;
  }, [count]);
  const moments = seats.flatMap(({ letGoAt }) => (letGoAt === null ? [] : [letGoAt])).join();
  const felt = useRef(new Set<string>());
  useEffect(() => {
    const timers = moments.split(',').flatMap((moment) => {
      const wait = Number(moment) - Date.now();
      if (!moment || felt.current.has(moment) || wait < -500) return [];
      const timer = setTimeout(
        () => {
          felt.current.add(moment);
          released();
        },
        Math.max(0, wait)
      );
      return [timer];
    });
    return () => timers.forEach(clearTimeout);
  }, [moments]);
}

function amountOn(state: State, act: Act) {
  switch (state.at) {
    case 'typing':
      return { cents: state.cents, currency: state.currency };
    case 'checking':
    case 'opening':
      return { cents: state.bill.totalCents, currency: state.bill.currency };
    case 'hosting': {
      const { totalCents, currency } = state.split;
      if (act.at !== 'square') return { cents: totalCents, currency };
      return { cents: Object.values(act.shares).reduce((sum, share) => sum + share, 0), currency };
    }
    default:
      return null;
  }
}

export function Host({ flow }: { readonly flow: SplitFlow }) {
  const { state, send, closeness, camera, radioProblem } = flow;
  const board = useBoard();
  const { height, canvasHeight, insets, table, form, panelTop, sideBySide } = useLayout();
  const permission = useCamera(state.at === 'camera');
  const [squareFrom, setSquareFrom] = useEnding(state);
  const act = useMemo(() => actFor(state, squareFrom), [state, squareFrom]);
  const amount = amountOn(state, act);
  const [open, setOpen] = useState<Open | null>(null);
  useTouch(state);
  // The print stays in the lava until it has melted, which is after the bill was read.
  const photo = useRef<string | null>(null);
  if (state.at === 'reading') photo.current = state.photo?.small ?? null;
  if (state.at === 'camera') photo.current = null;

  const page = state.at === 'hosting' ? (act.at === 'square' ? 'square' : state.page) : state.at;
  const { glass } = board;
  const clear = useAnimatedStyle(() => ({ opacity: clearFor(glass.value, act) }));
  const cameraOpen = page === 'camera' || page === 'reading';
  const frame = page === 'list' || cameraOpen ? form : table;
  const size = {
    width: frame.width,
    height: cameraOpen || page === 'list' ? height : canvasHeight,
  };
  const below = height - panelTop;
  return (
    <View style={styles.screen}>
      <View style={[StyleSheet.absoluteFill, frame]} pointerEvents="none">
        {permission?.granted && cameraOpen ? <Viewfinder camera={camera} /> : null}
        <Stage
          {...size}
          act={act}
          photo={photo.current}
          amount={amount}
          closeness={closeness}
          board={board}
        />
      </View>
      <Animated.View
        key={page}
        entering={FadeIn.duration(240).delay(120)}
        exiting={FadeOut.duration(140)}
        style={StyleSheet.absoluteFill}
        pointerEvents="box-none"
      >
        <Animated.View style={[StyleSheet.absoluteFill, clear]} pointerEvents="box-none">
          <Page
            state={state}
            page={page}
            flow={flow}
            board={board}
            permission={permission}
            back={money(amount?.cents ?? 0, amount?.currency ?? 'USD')}
            checkTop={
              sideBySide
                ? insets.top + 12
                : Math.max(insets.top, 220 * unitFor(size.width, size.height))
            }
            insetTop={insets.top}
            rowHeight={Math.min(54, Math.max(44, (below - insets.bottom - 250) / 4))}
            radioWords={
              radioProblem && `${t.table.unfelt[radioProblem]} ${t.table.showCodeInstead}`
            }
            onOpen={setOpen}
            onReview={() => setSquareFrom(null)}
          />
        </Animated.View>
      </Animated.View>
      {state.at === 'hosting' ? (
        <>
          <View style={[StyleSheet.absoluteFill, frame]} pointerEvents="none">
            <Faces
              {...size}
              seats={othersOf(state.split)}
              board={board}
              shown={act.at !== 'square'}
            />
          </View>
          <Sheets state={state} open={open} onOpen={setOpen} send={send} />
        </>
      ) : null}
    </View>
  );
}

/** Says nothing about a short wait, because words that only flash are worse than none. */
function Waiting({ title }: { readonly title: string }) {
  const [isLong, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), 700);
    return () => clearTimeout(timer);
  }, []);
  return isLong ? (
    <Animated.View entering={FadeIn.duration(200)} style={StyleSheet.absoluteFill}>
      <Panel title={title} />
    </Animated.View>
  ) : null;
}

function Page(props: {
  readonly state: State;
  readonly page: string;
  readonly flow: SplitFlow;
  readonly board: ReturnType<typeof useBoard>;
  readonly permission: ReturnType<typeof useCamera>;
  readonly back: string;
  readonly checkTop: number;
  readonly insetTop: number;
  readonly rowHeight: number;
  readonly radioWords: string | null;
  readonly onOpen: (open: Open) => void;
  readonly onReview: () => void;
}) {
  const { state, page, board, onOpen } = props;
  const { send } = props.flow;
  const { form, scene } = useLayout();
  const cancel = <Button kind="quiet" label={t.cancel} onPress={() => send({ type: 'cancel' })} />;
  switch (state.at) {
    case 'camera':
      return <CameraPage permission={props.permission} problem={state.problem} send={send} />;
    case 'reading':
      return (
        <>
          <View style={[form, { paddingTop: props.insetTop }]}>
            <Bar onClose={() => send({ type: 'cancel' })} />
          </View>
          <Text style={styles.reading} accessibilityLiveRegion="polite">
            {t.bill.reading}
          </Text>
        </>
      );
    case 'typing': {
      const { cents, currency } = state;
      return (
        <Panel title={t.bill.howMuch}>
          <Tabs
            options={t.currencies}
            value={currency}
            onChange={(next) => send({ type: 'total', cents, currency: next })}
          />
          <Keypad
            cents={cents}
            rowHeight={props.rowHeight}
            onChange={(next) => send({ type: 'total', cents: next, currency })}
          />
          <Row>
            {cancel}
            <Button
              label={t.next}
              disabled={cents === 0}
              onPress={() => send({ type: 'typed', name: t.bill.everything })}
            />
          </Row>
        </Panel>
      );
    }
    case 'checking':
      return (
        <CheckPage
          bill={state.bill}
          currencyIsKnown={state.currencyIsKnown}
          top={props.checkTop}
          send={send}
        />
      );
    case 'opening':
    case 'loading':
      return state.failed ? (
        <Panel
          title={state.at === 'opening' ? t.table.notOpened : t.table.billNotOpened}
          line={t.checkConnection}
        >
          <Button
            label={t.tryAgain}
            onPress={() =>
              send(
                state.at === 'opening'
                  ? { type: 'accept' }
                  : { type: 'resume', splitId: state.splitId }
              )
            }
          />
          {cancel}
        </Panel>
      ) : (
        <Waiting title={state.at === 'opening' ? t.table.opening : t.table.openingBill} />
      );
    case 'hosting':
      if (page === 'square') {
        const [title, line] = t.table.square(props.back, state.split.title);
        return (
          <Panel title={title} line={line}>
            <Button label={t.done} onPress={() => send({ type: 'done' })} />
            <Button kind="quiet" label={t.table.whoPaid} onPress={props.onReview} />
          </Panel>
        );
      }
      return page === 'list' ? (
        <ListPage state={state} board={board} send={send} onOpen={onOpen} />
      ) : (
        <>
          <View style={[scene, { paddingTop: props.insetTop }]}>
            <Bar title={titleOf(t, state.split)} onClose={() => leaveBill(send)} />
          </View>
          <TablePage state={state} radioWords={props.radioWords} send={send} onOpen={onOpen} />
        </>
      );
    default:
      return null;
  }
}

const leaveBill = (send: (event: Event) => void) =>
  Alert.alert(...t.table.later, [
    { text: t.table.discard, style: 'destructive', onPress: () => send({ type: 'end' }) },
    { text: t.table.keep, isPreferred: true, onPress: () => send({ type: 'cancel' }) },
  ]);

/** Who is splitting it. Phones that come close join with the number, and everyone else by invitation. */
function TablePage(props: {
  readonly state: Hosting;
  readonly radioWords: string | null;
  readonly send: (event: Event) => void;
  readonly onOpen: (open: Open) => void;
}) {
  const { state, radioWords, send, onOpen } = props;
  const { split, failed } = state;
  const { table } = split;
  const count = split.seats.length;
  return (
    <Panel
      title={table ? t.table.number(table.number) : t.table.closed[0]}
      line={table ? (radioWords ?? t.table.hold) : t.table.closed[1]}
      warning={refusal(t, failed)}
    >
      {table ? (
        <Row>
          {table.inviteUrl ? (
            <Button
              kind="quiet"
              label={t.table.showCode}
              onPress={() => onOpen({ sheet: 'invite' })}
            />
          ) : null}
          <Button
            kind="quiet"
            label={t.table.addByNumber}
            onPress={() => onOpen({ sheet: 'phone' })}
          />
        </Row>
      ) : null}
      <Button
        label={count > 1 ? t.table.splitBetween(count) : t.table.waiting}
        disabled={count === 1}
        onPress={() => send({ type: 'page', page: 'list' })}
      />
    </Panel>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.night },
  reading: {
    position: 'absolute',
    bottom: 62,
    alignSelf: 'center',
    paddingVertical: 8,
    paddingHorizontal: 18,
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: 'rgba(11, 7, 27, 0.6)',
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 15,
  },
});
