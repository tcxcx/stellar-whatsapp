import { Manrope_500Medium } from '@expo-google-fonts/manrope/500Medium';
import { Manrope_700Bold } from '@expo-google-fonts/manrope/700Bold';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { Component, type ReactNode, useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Account } from './account';
import { type Api, ApiError, createApi, type Overview, parseOrigin } from './api';
import { Connect, Shell } from './connect';
import { clearExports, clearPhotos } from './files';
import { HistoryScreen } from './history';
import { LavaRoom } from './lava/room';
import { Nearby } from './nearby';
import { OpenSplits, SplitScreen, useSplit } from './split';
import { Button, color } from './ui';
import { t } from './words/spoken';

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
      return <Shell title={t.connect.opening} line={t.oneMoment} onTuning={onTuning} />;
    case 'unreachable':
      return (
        <Shell title={t.connect.unreachable} line={t.checkConnection} onTuning={onTuning}>
          <Button label={t.tryAgain} onPress={() => void load()} />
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
            onSignOut={() => setSession({ at: 'out', expired: false })}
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
  /** The server ended the session. */
  readonly onSignedOut: () => void;
  /** The person did. */
  readonly onSignOut: () => void;
  readonly onPaid: () => void;
  readonly onTuning?: () => void;
}) {
  const { api, onSignedOut, onPaid } = props;
  const split = useSplit(api, onSignedOut);
  const isSplitting = split.state.at !== 'home';
  const [page, setPage] = useState<'home' | 'history' | 'account'>('home');
  const { run } = split.state;
  useEffect(() => {
    if (!isSplitting && run > 0) onPaid();
    // Only leaving a bill can have changed the balance.
  }, [isSplitting, run]);
  if (isSplitting) return <SplitScreen flow={split} />;
  return page === 'history' ? (
    <HistoryScreen
      api={api}
      onClose={() => setPage('home')}
      onSignedOut={onSignedOut}
      onSplit={(splitId) => split.send({ type: 'resume', splitId })}
    />
  ) : (
    <Nearby
      {...props}
      onSplit={() => split.send({ type: 'scan' })}
      onTables={split.sense}
      onHistory={() => setPage('history')}
      onAccount={() => setPage('account')}
    >
      <OpenSplits api={api} send={split.send} onSignedOut={onSignedOut} />
      {page === 'account' ? (
        <Account api={api} onClose={() => setPage('home')} onSignedOut={props.onSignOut} />
      ) : null}
    </Nearby>
  );
}

/** A screen that fails must not leave an empty phone. What was approved goes on at the server. */
class Recover extends Component<{ readonly children: ReactNode }, { readonly broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override render() {
    return this.state.broken ? (
      <Shell title={t.broken[0]} line={t.broken[1]}>
        <Button label={t.tryAgain} onPress={() => this.setState({ broken: false })} />
      </Shell>
    ) : (
      this.props.children
    );
  }
}

export function App() {
  const [ready, failed] = useFonts({ Manrope_500Medium, Manrope_700Bold });
  const [tuning, setTuning] = useState(false);
  useEffect(() => {
    clearExports();
    clearPhotos();
  }, []);
  return (
    <SafeAreaProvider style={{ backgroundColor: color.night }}>
      <StatusBar style="light" />
      {!ready && !failed ? (
        <View />
      ) : Tuning && tuning ? (
        <Tuning onClose={() => setTuning(false)} />
      ) : (
        <Recover>
          <Wallet onTuning={Tuning ? () => setTuning(true) : undefined} />
        </Recover>
      )}
    </SafeAreaProvider>
  );
}
