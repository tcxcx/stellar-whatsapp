import { Manrope_500Medium } from '@expo-google-fonts/manrope/500Medium';
import { Manrope_700Bold } from '@expo-google-fonts/manrope/700Bold';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { type Api, ApiError, createApi, type Overview, parseOrigin } from './api';
import { Connect, Shell } from './connect';
import { HistoryScreen } from './history';
import { LavaRoom } from './lava/room';
import { Nearby } from './nearby';
import { OpenSplits, SplitScreen, useSplit } from './split';
import { Button, color } from './ui';

const origin = parseOrigin(process.env.EXPO_PUBLIC_PASILLO_ORIGIN);
const api = origin ? createApi(origin) : null;
/** Development builds only. The bundler drops this branch, and the screen with it, from releases. */
const Tuning = __DEV__ ? (require('./dev/tuning') as typeof import('./dev/tuning')).Tuning : null;

type Session =
  | { readonly at: 'loading' | 'unreachable' }
  | { readonly at: 'out'; readonly expired: boolean }
  | { readonly at: 'in'; readonly overview: Overview };

function Wallet({ onTuning }: { readonly onTuning?: () => void }) {
  const [session, setSession] = useState<Session>({ at: 'loading' });
  const load = useCallback(async () => {
    try {
      const overview = await api!.overview();
      setSession({ at: 'in', overview });
    } catch (error) {
      const out = error instanceof ApiError && error.status === 401;
      setSession((now) =>
        out
          ? { at: 'out', expired: now.at === 'in' }
          : now.at === 'in'
            ? now
            : { at: 'unreachable' }
      );
    }
  }, []);
  useEffect(() => {
    if (api) void load();
  }, [load]);
  const onSignedOut = useCallback(() => setSession({ at: 'out', expired: true }), []);

  if (!api)
    return (
      <Shell
        title="This build is not set up"
        line="It has no wallet address. Set EXPO_PUBLIC_PASILLO_ORIGIN to the Pasillo site and build again."
        onTuning={onTuning}
      />
    );
  switch (session.at) {
    case 'loading':
      return <Shell title="Opening your wallet" line="One moment." onTuning={onTuning} />;
    case 'unreachable':
      return (
        <Shell
          title="We could not reach Pasillo"
          line="Check your connection and try again."
          onTuning={onTuning}
        >
          <Button label="Try again" onPress={() => void load()} />
        </Shell>
      );
    case 'out':
      return (
        <Connect
          api={api}
          expired={session.expired}
          onConnected={() => void load()}
          onTuning={onTuning}
        />
      );
    case 'in':
      return (
        <LavaRoom>
          <SignedIn
            api={api}
            overview={session.overview}
            onSignedOut={onSignedOut}
            onPaid={() => void load()}
            onTuning={onTuning}
          />
        </LavaRoom>
      );
  }
}

function SignedIn(props: {
  readonly api: Api;
  readonly overview: Overview;
  readonly onSignedOut: () => void;
  readonly onPaid: () => void;
  readonly onTuning?: () => void;
}) {
  const { api, onSignedOut, onPaid } = props;
  const split = useSplit(api, onSignedOut);
  const isSplitting = split.state.at !== 'home';
  const [isReading, setIsReading] = useState(false);
  const { run } = split.state;
  useEffect(() => {
    if (!isSplitting && run > 0) onPaid();
    // Only leaving a bill can have changed the balance.
  }, [isSplitting, run]);
  if (isSplitting) return <SplitScreen flow={split} />;
  return isReading ? (
    <HistoryScreen
      api={api}
      onClose={() => setIsReading(false)}
      onSignedOut={onSignedOut}
      onSplit={(splitId) => split.send({ type: 'resume', splitId })}
    />
  ) : (
    <Nearby
      {...props}
      onSplit={() => split.send({ type: 'scan' })}
      onTables={split.sense}
      onHistory={() => setIsReading(true)}
    >
      <OpenSplits api={api} send={split.send} onSignedOut={onSignedOut} />
    </Nearby>
  );
}

export function App() {
  const [ready, failed] = useFonts({ Manrope_500Medium, Manrope_700Bold });
  const [tuning, setTuning] = useState(false);
  return (
    <SafeAreaProvider style={{ backgroundColor: color.night }}>
      <StatusBar style="light" />
      {!ready && !failed ? (
        <View />
      ) : Tuning && tuning ? (
        <Tuning onClose={() => setTuning(false)} />
      ) : (
        <Wallet onTuning={Tuning ? () => setTuning(true) : undefined} />
      )}
    </SafeAreaProvider>
  );
}
