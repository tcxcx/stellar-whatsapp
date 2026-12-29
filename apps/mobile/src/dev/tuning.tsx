import { useEffect, useRef, useState } from 'react';
import { ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { uuidToSignal } from '@stellar-whatsapp/nearby';
import * as Bluetooth from '../../modules/nearby-beacon';
import { hasMagnetKit, listenToMagnet } from '../lava/magnet';
import { FEEL } from '../lava/tuning';
import { GUESS, hear, type Signals } from '../meeting/closeness';
import { Button, color, font, Title } from '../ui';
import { createTrace } from './trace';

type Live = {
  readonly frame: Readonly<Record<string, unknown>> | null;
  readonly raw: number | null;
  readonly smooth: number | null;
  readonly access: string;
  readonly gesture: string;
};
const write = (value: unknown): string => {
  if (typeof value === 'number') return value.toFixed(2);
  if (typeof value !== 'object' || value === null) return String(value ?? 'none');
  return Object.values(value).map(write).join(', ');
};

/** Raw sensor values for choosing the numbers in tuning.ts and closeness.ts. Never in a release. */
export function Tuning({ onClose }: { readonly onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const [trace] = useState(createTrace);
  const latest = useRef<Live>({
    frame: null,
    raw: null,
    smooth: null,
    access: 'asking',
    gesture: '',
  });
  const [live, show] = useState(latest.current);
  const [recording, setRecording] = useState(false);
  const saving = useRef(false);
  saving.current = recording;

  useEffect(() => {
    const change = (next: Partial<Live>) => {
      latest.current = { ...latest.current, ...next };
    };
    const redraw = setInterval(() => show(latest.current), 100);
    const stopMagnet = listenToMagnet(
      (frame) => {
        change({ frame });
        if (frame && saving.current) trace.magnet(Date.now(), frame);
      },
      ({ kind, speed }) => {
        change({ gesture: `${kind} ${speed.toFixed(0)} cm/s` });
        if (saving.current) trace.gesture(Date.now(), kind, speed);
      }
    );
    let signals: Signals = {};
    const sightings = Bluetooth.addSightingListener(({ uuid, rssi }) => {
      const beacon = uuidToSignal(uuid)?.beacon;
      if (!beacon) return;
      const now = Date.now();
      signals = hear(signals, beacon, rssi, now);
      const smooth = signals[beacon]?.dbm;
      if (smooth === undefined) return;
      change({ raw: rssi, smooth });
      if (saving.current) trace.bluetooth(now, rssi, smooth);
    });
    Bluetooth.requestAccess().then(
      (access) => {
        change({ access });
        if (access === 'ready') Bluetooth.startScanning().catch(() => change({ access: 'failed' }));
      },
      () => change({ access: 'failed' })
    );
    return () => {
      clearInterval(redraw);
      stopMagnet();
      sightings.remove();
      void Bluetooth.stopScanning();
    };
  }, [trace]);

  const { frame } = live;
  const rows: [string, unknown][] = [
    [
      'Magnet kit',
      hasMagnetKit ? (frame?.calibrating ? 'taking zero' : 'in this build') : 'not in this build',
    ],
    ['Field µT', frame?.strength],
    ['Pull', frame?.pull],
    ['Presence', frame?.presence],
    ['Position', frame?.pos],
    ['Spread', frame?.spread],
    ['Toward', frame?.toward],
    ['Approach cm/s', frame?.approachSpeed],
    ['Last gesture', live.gesture],
    ['Bluetooth', live.access],
    ['Strength, raw', live.raw],
    ['Strength, smoothed', live.smooth],
  ];
  const share = () => void Share.share({ message: trace.json({ FEEL, GUESS }) }).catch(() => {});
  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.body, { paddingTop: insets.top + 16, paddingBottom: 40 }]}
    >
      <Title>Sensor tuning</Title>
      {rows.map(([name, value]) => (
        <View key={name} style={styles.row}>
          <Text style={styles.name}>{name}</Text>
          <Text style={styles.value}>{write(value)}</Text>
        </View>
      ))}
      <Text style={styles.name}>Closeness {JSON.stringify(GUESS)}</Text>
      <Text style={styles.name}>Feel {JSON.stringify(FEEL)}</Text>
      <Button
        label={recording ? `Stop recording (${trace.size()})` : 'Record'}
        onPress={() => {
          if (!recording) trace.clear();
          setRecording(!recording);
        }}
      />
      <Button
        kind="quiet"
        label="Share recording"
        disabled={recording || trace.size() === 0}
        onPress={share}
      />
      <Button kind="quiet" label="Close" onPress={onClose} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.night },
  body: { paddingHorizontal: 24, gap: 10 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 16 },
  name: { color: color.soft, fontFamily: font.regular, fontSize: 14 },
  value: {
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 14,
    fontVariant: ['tabular-nums'],
  },
});
