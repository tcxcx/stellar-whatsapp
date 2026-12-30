import { progressOf } from '@stellar-whatsapp/nearby';
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedScrollHandler } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { HostSplit } from '../api';
import { Bar, Button, color, Copy, font, Row, Tabs } from '../ui';
import { money, t } from '../words/spoken';
import { type Currency, extrasOf } from './bill';
import { canRequest, type Event, type Hosting, landed, sharesFor } from './machine';
import { type HostSeat, initialsOf } from './people';
import type { Open } from './sheets';
import { type Board, type Box, MARGIN } from './stage';
import { refusal, seatLine, titleOf } from './words';

const MODES = { items: t.table.byItem, equal: t.table.equally };
/** Everyone's face fits beside a dish up to here. A bigger table picks from a sheet. */
const INLINE = 4;

/** One list from the first pick to the last payment. The lava behind it fills the lines that are paid. */
export function ListPage(props: {
  readonly state: Hosting;
  readonly board: Board;
  readonly send: (event: Event) => void;
  readonly onOpen: (open: Open) => void;
}) {
  const { state, board, send, onOpen } = props;
  const { mode, doing, failed } = state;
  const split = useLanded(state.split);
  const { bill, seats, currency } = split;
  const insets = useSafeAreaInsets();
  const { scroll, view, rows } = board;
  const onScroll = useAnimatedScrollHandler((event) => {
    scroll.value = event.contentOffset.y;
  });
  const laid = useRef<Readonly<Record<string, Box>>>({});
  const place = (id: string, box: Box) => {
    laid.current = { ...laid.current, [id]: box };
    rows.value = laid.current;
  };

  const isOpen = split.state === 'gathering';
  const { shares, openCents } = sharesFor(state);
  const shareOf = ({ seatId, shareCents }: HostSeat) =>
    isOpen ? shares[seatId]! : (shareCents ?? 0);
  const asked = seats.reduce((sum, seat) => sum + (seat.via === 'host' ? 0 : shareOf(seat)), 0);
  const { askedCents, backCents, settled } = progressOf(split);
  const letters = lettersOf(seats);
  const problem = refusal(t, failed);
  const [before, after] = t.table.isBack(money(askedCents, currency));
  return (
    <View style={[styles.page, { paddingTop: insets.top }]}>
      <Bar title={titleOf(t, bill)} onClose={() => send({ type: 'cancel' })} />
      <Animated.ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        scrollEventThrottle={1}
        onScroll={onScroll}
        onLayout={({ nativeEvent: { layout } }) => {
          view.value = { top: layout.y, bottom: layout.y + layout.height };
        }}
      >
        {isOpen ? (
          <Tabs
            options={MODES}
            value={mode}
            onChange={(next) => send({ type: 'mode', mode: next })}
          />
        ) : (
          <Copy accessibilityLiveRegion="polite">
            {before}
            <Text style={styles.strong}>{money(backCents, currency)}</Text>
            {after}
          </Copy>
        )}
        <Dishes state={state} letters={letters} send={send} onOpen={onOpen} />
        {seats.map((seat, i) => (
          <SeatRow
            key={seat.seatId}
            seat={seat}
            letter={letters[i]!}
            share={money(shareOf(seat), currency)}
            onPress={() => onOpen({ sheet: 'seat', seatId: seat.seatId })}
            onPlace={(box) => place(seat.seatId, box)}
          />
        ))}
      </Animated.ScrollView>
      <View style={[styles.foot, { paddingBottom: Math.max(insets.bottom, 20) }]}>
        {problem ? (
          <Copy style={styles.warning} accessibilityLiveRegion="polite">
            {problem}
          </Copy>
        ) : null}
        {isOpen ? (
          <Button
            label={
              openCents > 0
                ? t.table.left(money(openCents, currency))
                : asked === 0
                  ? t.table.nobodyOwes
                  : doing === 'request'
                    ? t.table.asking
                    : t.table.request(money(asked, currency))
            }
            disabled={!canRequest(state) || asked === 0}
            onPress={() => send({ type: 'request' })}
          />
        ) : settled || split.state === 'closed' ? (
          <Button kind="quiet" label={t.done} onPress={() => send({ type: 'done' })} />
        ) : (
          <Row>
            <Button
              kind="quiet"
              label={t.table.stop}
              disabled={doing !== null}
              onPress={() => stopAsking(() => send({ type: 'end' }))}
            />
            <Button kind="quiet" label={t.table.leaveOpen} onPress={() => send({ type: 'done' })} />
          </Row>
        )}
      </View>
    </View>
  );
}
function useLanded(split: HostSplit) {
  const [, look] = useState(0);
  const shown = landed(split, Date.now());
  const { next } = shown;
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => look(next), next - Date.now() + 20);
    return () => clearTimeout(timer);
  }, [next]);
  return shown.split;
}
const stopAsking = (onStop: () => void) =>
  Alert.alert(...t.table.reallyStop, [
    { text: t.table.keepAsking, style: 'cancel' },
    { text: t.table.stop, style: 'destructive', onPress: onStop },
  ]);
const lettersOf = (seats: readonly HostSeat[]) => {
  const others = initialsOf(seats.slice(1).map(({ name }) => name));
  return [initialsOf([seats[0]!.name])[0]!, ...others];
};

function Dishes(props: {
  readonly state: Hosting;
  readonly letters: readonly string[];
  readonly send: (event: Event) => void;
  readonly onOpen: (open: Open) => void;
}) {
  const { state, letters, send, onOpen } = props;
  const { split, mode, picks } = state;
  const { bill, seats } = split;
  const canPick = split.state === 'gathering' && mode === 'items';
  const isBig = seats.length > INLINE;
  const extra = extrasOf(bill);
  return (
    <View style={styles.card}>
      {bill.items.map((item) => {
        const had = picks[item.id] ?? [];
        return (
          <View key={item.id} style={styles.dish}>
            <Pressable
              disabled={!canPick}
              accessibilityRole="button"
              accessibilityLabel={
                isBig ? t.table.whoHad(item.name) : t.table.everyoneHad(item.name)
              }
              onPress={() =>
                isBig
                  ? onOpen({ sheet: 'item', itemId: item.id })
                  : send({ type: 'shared', itemId: item.id })
              }
              style={styles.dishName}
            >
              <Text style={styles.text} numberOfLines={2}>
                {item.name}
                {item.quantity > 1 ? (
                  <Text style={styles.small}>{` ×${item.quantity}`}</Text>
                ) : null}
              </Text>
            </Pressable>
            {mode === 'items' && isBig ? (
              <Text style={[styles.small, had.length === 0 && canPick && styles.open]}>
                {had.length === 0 ? t.table.nobodyYet : t.table.people(had.length)}
              </Text>
            ) : null}
            {mode === 'items' && !isBig
              ? seats.map(({ seatId, name, isYou }, i) => {
                  const checked = had.includes(seatId);
                  return canPick || checked ? (
                    <Pressable
                      key={seatId}
                      disabled={!canPick}
                      hitSlop={{ top: 9, bottom: 9, left: 3, right: 3 }}
                      accessibilityRole="checkbox"
                      accessibilityLabel={
                        isYou ? t.table.youHad(item.name) : t.table.had(name, item.name)
                      }
                      accessibilityState={{ checked }}
                      onPress={() => send({ type: 'toggle', itemId: item.id, seatId })}
                      style={[styles.face, checked && styles.picked]}
                    >
                      <Text
                        style={[styles.letter, !checked && styles.faint]}
                        allowFontScaling={false}
                      >
                        {letters[i]}
                      </Text>
                    </Pressable>
                  ) : null;
                })
              : null}
            <Price currency={bill.currency} cents={item.cents} />
          </View>
        );
      })}
      {extra ? (
        <View style={styles.sum}>
          <Text style={[styles.small, styles.dishName]}>{t.bill.taxAndExtras}</Text>
          <Price currency={bill.currency} cents={extra} />
        </View>
      ) : null}
      <View style={styles.sum}>
        <Text style={[styles.total, styles.dishName]}>{t.bill.total}</Text>
        <Text style={styles.total}>{money(bill.totalCents, bill.currency)}</Text>
      </View>
    </View>
  );
}
const Price = ({ currency, cents }: { readonly currency: Currency; readonly cents: number }) => (
  <Text style={styles.price}>
    {cents < 0 ? '-' : ''}
    {money(Math.abs(cents), currency)}
  </Text>
);

function SeatRow(props: {
  readonly seat: HostSeat;
  readonly letter: string;
  readonly share: string;
  readonly onPress: () => void;
  readonly onPlace: (box: Box) => void;
}) {
  const { seat, share } = props;
  const { isYou, state, name } = seat;
  const isDone = state === 'paid' || state === 'cash';
  const canOpen = !isYou && (state === 'seated' || state === 'asked');
  const line = isYou ? t.table.yourPart : seatLine(t, seat);
  return (
    <Pressable
      accessibilityRole={canOpen ? 'button' : 'text'}
      accessibilityLabel={`${isYou ? t.you : name}. ${share}. ${line}`}
      disabled={!canOpen}
      onPress={props.onPress}
      onLayout={({ nativeEvent: { layout } }) => {
        if (!isYou) props.onPlace({ y: layout.y, height: layout.height });
      }}
      style={({ pressed }) => [
        styles.row,
        !isYou && !isDone && styles.waiting,
        pressed && styles.pressed,
      ]}
    >
      <View style={[styles.ball, isYou && styles.you]}>
        {isYou ? (
          <Text style={styles.letter} allowFontScaling={false}>
            {props.letter}
          </Text>
        ) : null}
      </View>
      <View style={styles.dishName}>
        <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={1.3}>
          {isYou ? t.you : name}
        </Text>
        <Text
          style={[styles.line, state === 'paid' && styles.onLava]}
          numberOfLines={1}
          maxFontSizeMultiplier={1.3}
        >
          {line}
        </Text>
      </View>
      {isDone ? (
        <Text style={styles.check} allowFontScaling={false}>
          ✓
        </Text>
      ) : null}
      <Text style={styles.share} maxFontSizeMultiplier={1.3}>
        {share}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  scroll: { flex: 1 },
  content: { paddingHorizontal: MARGIN, paddingTop: 8, paddingBottom: 20, gap: 10 },
  strong: { color: color.cloud, fontFamily: font.strong },
  card: {
    marginVertical: 4,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 24,
    backgroundColor: 'rgba(176, 138, 255, 0.1)',
  },
  dish: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6 },
  dishName: { flex: 1 },
  sum: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 6 },
  text: { color: color.cloud, fontFamily: font.regular, fontSize: 16, lineHeight: 21 },
  small: { color: color.soft, fontFamily: font.regular, fontSize: 14 },
  open: { color: color.iris },
  price: {
    minWidth: 62,
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 15,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  total: {
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 20,
    fontVariant: ['tabular-nums'],
  },
  face: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: 'rgba(176, 138, 255, 0.3)',
  },
  picked: { backgroundColor: color.violet, borderColor: color.violet },
  letter: { color: '#ffffff', fontFamily: font.strong, fontSize: 13 },
  faint: { opacity: 0.5 },
  row: {
    minHeight: 60,
    borderRadius: 30,
    borderWidth: 1.5,
    borderColor: 'transparent',
    paddingLeft: 8,
    paddingRight: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  waiting: { borderColor: 'rgba(176, 138, 255, 0.34)', borderStyle: 'dashed' },
  pressed: { opacity: 0.7 },
  ball: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  you: { backgroundColor: color.violet },
  name: { color: '#ffffff', fontFamily: font.strong, fontSize: 16, lineHeight: 21 },
  line: { color: color.soft, fontFamily: font.regular, fontSize: 13, lineHeight: 17 },
  onLava: { color: '#ffffff' },
  check: { color: '#ffffff', fontSize: 18 },
  share: {
    color: '#ffffff',
    fontFamily: font.strong,
    fontSize: 17,
    fontVariant: ['tabular-nums'],
  },
  foot: { paddingHorizontal: 24, paddingTop: 8, gap: 10 },
  warning: { color: color.warning },
});
