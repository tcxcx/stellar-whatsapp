import type { Bill } from '@stellar-whatsapp/nearby';
import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { newKey } from '../approval';
import { money } from '../dots';
import { Button, color, Copy, CURRENCIES, font, Tabs, Title } from '../ui';
import { centsFrom, type Extra, EXTRAS, isComplete, sumOf } from './bill';
import type { Event } from './machine';

/** What the photo said, for a person to correct. The small drop above it holds the total. */
export function CheckPage(props: {
  readonly bill: Bill;
  readonly currencyIsKnown: boolean;
  readonly top: number;
  readonly send: (event: Event) => void;
}) {
  const { bill, currencyIsKnown, top, send } = props;
  const insets = useSafeAreaInsets();
  const change = (next: Partial<Bill>) =>
    send({
      type: 'fix',
      bill: { ...bill, ...next },
      currencyIsKnown: currencyIsKnown || next.currency !== undefined,
    });
  const sum = sumOf(bill);
  const adds = sum === bill.totalCents;
  const [title, line] = !adds
    ? [
        'Check the lines',
        `They add up to ${money(sum, bill.currency)}. The bill says ${money(bill.totalCents, bill.currency)}.`,
      ]
    : currencyIsKnown
      ? ['Does this look right?', bill.title ?? 'Compare it with the paper.']
      : ['Which currency is it?', 'The bill does not say.'];
  const extras = (Object.keys(EXTRAS) as Extra[]).filter(
    (key) => key === 'taxCents' || key === 'tipCents' || bill[key] > 0
  );
  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.page, { paddingTop: top }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <View style={styles.words} accessibilityLiveRegion="polite">
          <Title>{title}</Title>
          <Copy>{line}</Copy>
        </View>
        <Tabs
          options={CURRENCIES}
          value={currencyIsKnown ? bill.currency : null}
          onChange={(currency) => change({ currency })}
        />
        <View style={styles.card}>
          {bill.items.map((item) => (
            <View key={item.id} style={styles.line}>
              <TextInput
                accessibilityLabel="Name"
                value={item.name}
                maxLength={80}
                onChangeText={(name) =>
                  change({
                    items: bill.items.map((other) =>
                      other.id === item.id ? { ...item, name } : other
                    ),
                  })
                }
                style={[styles.text, styles.name]}
              />
              <Price
                label={`Price of ${item.name}`}
                cents={item.cents}
                onChange={(cents) =>
                  change({
                    items: bill.items.map((other) =>
                      other.id === item.id ? { ...item, cents } : other
                    ),
                  })
                }
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${item.name}`}
                hitSlop={8}
                disabled={bill.items.length === 1}
                onPress={() =>
                  change({ items: bill.items.filter((other) => other.id !== item.id) })
                }
                style={styles.remove}
              >
                <Text style={styles.cross} allowFontScaling={false}>
                  ✕
                </Text>
              </Pressable>
            </View>
          ))}
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              change({
                items: [
                  ...bill.items,
                  { id: newKey(), name: 'Something else', quantity: 1, cents: 100 },
                ],
              })
            }
            style={styles.line}
          >
            <Text style={styles.add}>Add a line</Text>
          </Pressable>
          {extras.map((key) => (
            <Fixed
              key={key}
              label={EXTRAS[key]}
              cents={bill[key]}
              onChange={(cents) => change({ [key]: cents })}
            />
          ))}
          <Fixed
            label="Total"
            cents={bill.totalCents}
            onChange={(totalCents) => change({ totalCents })}
          />
        </View>
      </ScrollView>
      <View style={[styles.foot, { paddingBottom: Math.max(insets.bottom, 20) }]}>
        {!adds && sum > 0 ? (
          <Button
            kind="quiet"
            label={`The total is ${money(sum, bill.currency)}`}
            onPress={() => change({ totalCents: sum })}
          />
        ) : null}
        <Button
          label={adds ? 'It is right' : `Split ${money(bill.totalCents, bill.currency)}`}
          disabled={!currencyIsKnown || !isComplete(bill)}
          onPress={() => send({ type: 'accept' })}
        />
        <Button kind="quiet" label="Take another photo" onPress={() => send({ type: 'cancel' })} />
      </View>
    </KeyboardAvoidingView>
  );
}

const Fixed = (props: {
  readonly label: string;
  readonly cents: number;
  readonly onChange: (cents: number) => void;
}) => (
  <View style={styles.line}>
    <Text style={[styles.text, styles.name, styles.label]}>{props.label}</Text>
    <Price {...props} />
    <View style={styles.remove} />
  </View>
);

/** Keeps what the person types until they leave the field, and passes on only real amounts. */
function Price(props: {
  readonly label: string;
  readonly cents: number;
  readonly onChange: (cents: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <TextInput
      accessibilityLabel={props.label}
      value={typed ?? (props.cents / 100).toFixed(2)}
      keyboardType="decimal-pad"
      selectTextOnFocus
      onChangeText={(text) => {
        setTyped(text);
        const cents = centsFrom(text);
        if (cents !== null) props.onChange(cents);
      }}
      onBlur={() => setTyped(null)}
      style={[styles.text, styles.price]}
    />
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 16, gap: 12 },
  words: { gap: 6 },
  card: {
    borderRadius: 24,
    paddingVertical: 8,
    paddingHorizontal: 16,
    backgroundColor: 'rgba(176, 138, 255, 0.1)',
  },
  line: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 8 },
  text: { color: color.cloud, fontFamily: font.regular, fontSize: 16, paddingVertical: 8 },
  name: { flex: 1 },
  label: { color: color.soft },
  price: { width: 92, textAlign: 'right', fontVariant: ['tabular-nums'] },
  remove: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  cross: { color: color.soft, fontSize: 13 },
  add: { color: color.iris, fontFamily: font.strong, fontSize: 15 },
  foot: { paddingHorizontal: 24, paddingTop: 8, gap: 10 },
});
