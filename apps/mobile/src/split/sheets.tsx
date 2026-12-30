/** The small decisions of whoever paid, on top of the table or the list. */
import { useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, color, font, Sheet } from '../ui';
import { money, t } from '../words/spoken';
import type { Event, Hosting } from './machine';
import { type HostSeat, phoneFrom } from './people';
import { Code } from './qr';

export type Open =
  | { readonly sheet: 'invite' | 'phone' }
  | { readonly sheet: 'seat'; readonly seatId: string }
  | { readonly sheet: 'item'; readonly itemId: string };

const openLink = (url: string) => void Linking.openURL(url).catch(() => {});

export function Sheets(props: {
  readonly state: Hosting;
  readonly open: Open | null;
  readonly onOpen: (open: Open | null) => void;
  readonly send: (event: Event) => void;
}) {
  const { state, open, onOpen, send } = props;
  const close = () => onOpen(null);
  const { split } = state;
  if (!open) return null;
  switch (open.sheet) {
    case 'invite':
      return split.table?.inviteUrl ? (
        <Invite
          title={split.title}
          url={split.table.inviteUrl}
          onPhone={() => onOpen({ sheet: 'phone' })}
          onClose={close}
        />
      ) : null;
    case 'phone':
      return <AddByPhone send={send} onClose={close} />;
    case 'seat': {
      const seat = split.seats.find(({ seatId }) => seatId === open.seatId);
      return seat ? (
        <Seat seat={seat} currency={split.currency} send={send} onClose={close} />
      ) : null;
    }
    case 'item':
      return <Item state={state} itemId={open.itemId} send={send} onClose={close} />;
  }
}

function Invite(props: {
  readonly title: string | null;
  readonly url: string;
  readonly onPhone: () => void;
  readonly onClose: () => void;
}) {
  const text = t.table.invitation(props.title, props.url);
  const [title, line] = t.table.invite;
  return (
    <Sheet title={title} line={line} onClose={props.onClose}>
      <Code text={props.url} label={t.table.codeOpens} />
      <Button
        label={t.table.sendLink}
        onPress={() => openLink(`https://wa.me/?text=${encodeURIComponent(text)}`)}
      />
      <Button kind="quiet" label={t.table.addPerson[0]} onPress={props.onPhone} />
    </Sheet>
  );
}

function AddByPhone(props: {
  readonly send: (event: Event) => void;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [typed, setTyped] = useState('');
  const phone = phoneFrom(typed);
  return (
    <Sheet title={t.table.addPerson[0]} line={t.table.addPerson[1]} onClose={props.onClose}>
      <TextInput
        accessibilityLabel={t.table.theirName}
        placeholder={t.table.theirName}
        placeholderTextColor="#a49ab9"
        value={name}
        onChangeText={setName}
        maxLength={80}
        autoCapitalize="words"
        autoCorrect={false}
        style={styles.input}
      />
      <TextInput
        accessibilityLabel={t.table.theirPhone}
        placeholder="+1 512 555 0100"
        placeholderTextColor="#a49ab9"
        value={typed}
        onChangeText={setTyped}
        keyboardType="phone-pad"
        style={styles.input}
      />
      <Button
        label={t.table.add}
        disabled={!name.trim() || !phone}
        onPress={() => {
          props.send({ type: 'add', name: name.trim(), phone: phone! });
          props.onClose();
        }}
      />
    </Sheet>
  );
}

function Seat(props: {
  readonly seat: HostSeat;
  readonly currency: 'USD' | 'EUR';
  readonly send: (event: Event) => void;
  readonly onClose: () => void;
}) {
  const { seat, currency, send, onClose } = props;
  const { seatId, name, phoneEnding, state, shareCents, messageUrl } = seat;
  const share = money(shareCents ?? 0, currency);
  const cash = () =>
    Alert.alert(...t.table.reallyCash(name, share), [
      { text: t.table.notYet, style: 'cancel' },
      {
        text: t.table.yesCash,
        onPress: () => {
          send({ type: 'cash', seatId });
          onClose();
        },
      },
    ]);
  return (
    <Sheet
      title={name}
      line={[
        state === 'seated' ? null : t.table.askedFor(share),
        phoneEnding && t.table.numberEnds(phoneEnding),
      ]
        .filter(Boolean)
        .join(' ')}
      onClose={onClose}
    >
      {state === 'seated' ? (
        <Button
          kind="quiet"
          label={t.table.removePerson}
          onPress={() => {
            send({ type: 'remove', seatId });
            onClose();
          }}
        />
      ) : (
        <>
          {messageUrl ? (
            <Button label={t.table.sendIt} onPress={() => openLink(messageUrl)} />
          ) : null}
          <Button kind="quiet" label={t.table.paidCash} onPress={cash} />
        </>
      )}
    </Sheet>
  );
}

function Item(props: {
  readonly state: Hosting;
  readonly itemId: string;
  readonly send: (event: Event) => void;
  readonly onClose: () => void;
}) {
  const { state, itemId, send, onClose } = props;
  const { bill, seats } = state.split;
  const item = bill.items.find(({ id }) => id === itemId);
  if (!item) return null;
  const had = state.picks[itemId] ?? [];
  return (
    <Sheet
      title={t.table.whoHad(item.name)}
      line={money(item.cents, bill.currency)}
      onClose={onClose}
    >
      <View style={styles.people}>
        {seats.map(({ seatId, name, isYou }) => {
          const checked = had.includes(seatId);
          return (
            <Pressable
              key={seatId}
              accessibilityRole="checkbox"
              accessibilityLabel={isYou ? t.you : name}
              accessibilityState={{ checked }}
              onPress={() => send({ type: 'toggle', itemId, seatId })}
              style={[styles.person, checked && styles.picked]}
            >
              <Text style={styles.personName} numberOfLines={1}>
                {isYou ? t.you : name}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Button
        kind="quiet"
        label={had.length === seats.length ? t.table.nobodyHadIt : t.table.everyoneHadIt}
        onPress={() => send({ type: 'shared', itemId })}
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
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
  people: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'center' },
  person: {
    minHeight: 48,
    minWidth: 96,
    maxWidth: 160,
    paddingHorizontal: 18,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: 'rgba(176, 138, 255, 0.35)',
  },
  picked: { backgroundColor: color.violet, borderColor: color.violet },
  personName: { color: '#ffffff', fontFamily: font.strong, fontSize: 16 },
});
