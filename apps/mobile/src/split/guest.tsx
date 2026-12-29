/** The phone of someone who shares a bill that another person paid. */
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { GuestSplit } from '../api';
import { newKey } from '../approval';
import { money } from '../dots';
import { Drop } from '../lava/drop';
import { useMagnet } from '../lava/magnet';
import { crossingWords } from '../meeting/words';
import { Button, color, font, Panel, Row } from '../ui';
import type { Event, State } from './machine';
import type { SplitFlow } from './use-split';
import { guestHold, guestWords } from './words';

const landed = () =>
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

export function GuestScreen({ flow }: { readonly flow: SplitFlow }) {
  const { state, send, closeness } = flow;
  const insets = useSafeAreaInsets();
  const { tooClose, ...magnet } = useMagnet(state.at !== 'stopped');
  const split = state.at === 'guest' ? state.split : null;
  const seat = split?.seat ?? null;
  const paid = seat?.state === 'paid';
  const owes = paid || seat?.state === 'asked' || seat?.state === 'submitted';
  const [arrived, setArrived] = useState(false);
  const onArrive = useCallback(() => {
    landed();
    setArrived(true);
  }, []);
  useEffect(() => {
    if (!paid) setArrived(false);
  }, [paid]);
  const crossing = paid && seat.letGoAt !== null && !arrived;
  const hold = state.at === 'guest' ? guestHold(state) : 0;
  const [title, line] = crossing ? crossingWords.sender : guestWords(state);
  return (
    <View style={styles.screen}>
      <Drop
        role="sender"
        amount={
          split && owes && seat?.shareCents
            ? { cents: seat.shareCents, currency: split.currency }
            : null
        }
        closeness={closeness}
        hold={hold}
        landing={false}
        magnet={magnet}
        letGoAt={seat?.letGoAt ?? null}
        onArrive={onArrive}
      />
      <Image
        source={require('../../assets/brand.png')}
        accessibilityLabel="Pasillo"
        style={[styles.brand, { top: insets.top + 8, opacity: hold > 0 && !arrived ? 0 : 1 }]}
        resizeMode="contain"
      />
      <Panel
        title={title}
        line={line}
        warning={tooClose ? 'Move the magnet a little farther away.' : null}
      >
        {split && seat?.state === 'asked' ? <Had split={split} /> : null}
        <Actions state={state} crossing={crossing} send={send} />
      </Panel>
    </View>
  );
}

const SHOWN = 4;
/** What this person had. An equal split has nothing to list. */
function Had({ split: { items, seat, currency } }: { readonly split: GuestSplit }) {
  if (!items.length) return null;
  const more = items.length - SHOWN;
  const rest = (seat?.shareCents ?? 0) - items.reduce((sum, { cents }) => sum + cents, 0);
  return (
    <View style={styles.had}>
      {items.slice(0, more === 1 ? SHOWN + 1 : SHOWN).map(({ name, cents }, i) => (
        <View key={i} style={styles.item}>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
          <Text style={styles.price}>{money(cents, currency)}</Text>
        </View>
      ))}
      {more > 1 ? <Text style={styles.name}>{`and ${more} more`}</Text> : null}
      {rest ? (
        <View style={styles.item}>
          <Text style={styles.name}>Tax and extras</Text>
          <Text style={styles.price}>
            {(rest < 0 ? '-' : '') + money(Math.abs(rest), currency)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function Actions(props: {
  readonly state: State;
  readonly crossing: boolean;
  readonly send: (event: Event) => void;
}) {
  const { state, send } = props;
  const close = <Button kind="quiet" label="Close" onPress={() => send({ type: 'cancel' })} />;
  if (state.at === 'stopped') return <Button label="Done" onPress={() => send({ type: 'done' })} />;
  if (state.at !== 'guest') return close;
  const { split, answer, payment } = state;
  if (split.state === 'matching' && split.choices)
    return (
      <>
        <Row>
          {split.choices.map((number) => (
            <Button
              key={number}
              kind="choice"
              label={String(number)}
              disabled={answer !== null}
              onPress={() => send({ type: 'answer', number })}
            />
          ))}
        </Row>
        <Button
          kind="quiet"
          label="None of these"
          disabled={answer !== null}
          onPress={() => send({ type: 'answer', number: null })}
        />
      </>
    );
  const { seat } = split;
  if (seat?.state === 'asked' && payment.kind === 'approving')
    return payment.sheetOpen ? null : (
      <>
        <Button label="Open approval again" onPress={() => send({ type: 'reopen' })} />
        <Button kind="quiet" label="Not now" onPress={() => send({ type: 'cancel' })} />
      </>
    );
  if (seat?.state === 'asked')
    return (
      <>
        <Button
          label={payment.kind === 'failed' ? 'Try again' : 'Review and approve'}
          disabled={payment.kind === 'preparing'}
          onPress={() => send({ type: 'approve', key: newKey() })}
        />
        <Button kind="quiet" label="Not now" onPress={() => send({ type: 'cancel' })} />
      </>
    );
  if (seat?.state === 'paid' && !props.crossing)
    return (
      <>
        <Button
          label="Start your own table"
          onPress={() => {
            send({ type: 'done' });
            send({ type: 'scan' });
          }}
        />
        <Button kind="quiet" label="Done" onPress={() => send({ type: 'done' })} />
      </>
    );
  return close;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.night },
  brand: { position: 'absolute', alignSelf: 'center', width: 108, height: 45 },
  had: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    gap: 6,
    borderRadius: 20,
    backgroundColor: 'rgba(176, 138, 255, 0.1)',
  },
  item: { flexDirection: 'row', gap: 12 },
  name: { flex: 1, color: color.soft, fontFamily: font.regular, fontSize: 15 },
  price: {
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 15,
    fontVariant: ['tabular-nums'],
  },
});
