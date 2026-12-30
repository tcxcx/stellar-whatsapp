import { progressOf } from '@stellar-whatsapp/nearby';
import { useEffect, useState } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import type { Api, Split } from '../api';
import { useAwake } from '../awake';
import { money } from '../dots';
import { color, font } from '../ui';
import { useWatch } from '../watch';
import { GuestScreen } from './guest';
import { Host } from './host';
import { type Event, isWaiting } from './machine';
import type { SplitFlow } from './use-split';
import { titleOf } from './words';

export { useSplit } from './use-split';

/** The whole screen while this phone is busy with a shared bill. */
export function SplitScreen({ flow }: { readonly flow: SplitFlow }) {
  const { state, send } = flow;
  useAwake(true);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      send({ type: 'cancel' });
      return true;
    });
    return () => back.remove();
  }, [send]);
  switch (state.at) {
    case 'searching':
    case 'joining':
    case 'guest':
    case 'stopped':
      return <GuestScreen flow={flow} />;
    default:
      return <Host flow={flow} />;
  }
}

const SHOWN = 2;
/** Bills that are waiting for somebody, on the home screen. */
export function OpenSplits(props: {
  readonly api: Api;
  readonly send: (event: Event) => void;
  readonly onSignedOut: () => void;
}) {
  const { api, send, onSignedOut } = props;
  const [splits, setSplits] = useState<readonly Split[]>([]);
  useWatch({
    api,
    key: 'splits',
    read: () => api.splits(),
    onRead: setSplits,
    until: () => Date.now() + 60_000,
    onSignedOut,
  });
  return splits
    .filter(isWaiting)
    .slice(0, SHOWN)
    .map((split) => {
      const [title, line] = cardWords(split);
      return (
        <Pressable
          key={split.splitId}
          accessibilityRole="button"
          accessibilityLabel={`${title}. ${line}`}
          onPress={() => send({ type: 'resume', splitId: split.splitId })}
          style={({ pressed }) => [styles.card, pressed && styles.pressed]}
        >
          <View style={styles.words}>
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            <Text style={styles.line} numberOfLines={1}>
              {line}
            </Text>
          </View>
          <Text style={styles.arrow} allowFontScaling={false}>
            ›
          </Text>
        </Pressable>
      );
    });
}
function cardWords(split: Split): readonly [string, string] {
  const title = titleOf(split);
  if (split.role === 'host') {
    if (split.state === 'gathering')
      return [title, `${money(split.totalCents, split.currency)} to split`];
    const { backCents, askedCents } = progressOf(split);
    return [
      title,
      `${money(backCents, split.currency)} of ${money(askedCents, split.currency)} is back`,
    ];
  }
  const share = split.seat?.shareCents;
  return share
    ? [title, `Your share is ${money(share, split.currency)}`]
    : [title, `You're at ${split.host.name}'s table`];
}

const styles = StyleSheet.create({
  card: {
    minHeight: 64,
    borderRadius: 24,
    paddingLeft: 20,
    paddingRight: 16,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(176, 138, 255, 0.12)',
  },
  pressed: { transform: [{ scale: 0.98 }] },
  words: { flex: 1 },
  title: { color: color.cloud, fontFamily: font.strong, fontSize: 16, lineHeight: 22 },
  line: { color: color.soft, fontFamily: font.regular, fontSize: 14, lineHeight: 19 },
  arrow: { color: color.iris, fontSize: 26 },
});
