import { Manrope_500Medium } from '@expo-google-fonts/manrope/500Medium';
import { Manrope_700Bold } from '@expo-google-fonts/manrope/700Bold';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { Component, type ReactNode, useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { type Api, createApi, parseOrigin } from './api';
import { Connect, Shell } from './connect';
import { clearExports, clearPhotos } from './files';
import { LavaRoom } from './lava/room';
import { type PageState, SignedIn } from './signed-in';
import { Button, color } from './ui';
import { WindowRegions } from './window-regions';
import { t } from './words/spoken';

const origin = parseOrigin(process.env.EXPO_PUBLIC_PASILLO_ORIGIN);
const api = origin ? createApi(origin) : null;
/** Development builds only. The bundler drops this branch, and the screen with it, from releases. */
const Tuning = __DEV__ ? (require('./dev/tuning') as typeof import('./dev/tuning')).Tuning : null;
const OPENING_MS = 20_000;

type Session =
  /** Each visit loads the wallet's page again. It is `in` once the page has a wallet to show. */
  | { readonly at: 'opening' | 'in'; readonly visit: number }
  | { readonly at: 'unreachable' }
  | { readonly at: 'out'; readonly expired: boolean };

function Wallet(props: { readonly api: Api; readonly onTuning?: () => void }) {
  const { api, onTuning } = props;
  const [session, setSession] = useState<Session>({ at: 'opening', visit: 0 });
  const open = useCallback(
    () => setSession((now) => ({ at: 'opening', visit: 'visit' in now ? now.visit + 1 : 0 })),
    []
  );
  const lose = useCallback(() => setSession({ at: 'unreachable' }), []);
  const onSignedOut = useCallback(() => setSession({ at: 'out', expired: true }), []);
  const onState = useCallback(
    (state: PageState) =>
      setSession((now) => {
        if (state === 'connected') return 'visit' in now ? { ...now, at: 'in' } : now;
        if (state === 'unavailable') return { at: 'unreachable' };
        return { at: 'out', expired: state === 'expired' };
      }),
    []
  );
  useEffect(() => {
    if (session.at !== 'opening') return;
    const limit = setTimeout(lose, OPENING_MS);
    return () => clearTimeout(limit);
  }, [session, lose]);

  return (
    <LavaRoom>
      {session.at === 'unreachable' ? (
        <Shell title={t.connect.unreachable} line={t.checkConnection} onTuning={onTuning}>
          <Button label={t.tryAgain} onPress={open} />
        </Shell>
      ) : session.at === 'out' ? (
        <Connect api={api} expired={session.expired} onConnected={open} onTuning={onTuning} />
      ) : (
        <SignedIn
          key={session.visit}
          api={api}
          isOpen={session.at === 'in'}
          onState={onState}
          onSignedOut={onSignedOut}
          onUnreachable={lose}
          onGone={open}
          onTuning={onTuning}
        />
      )}
    </LavaRoom>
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
  const onTuning = Tuning ? () => setTuning(true) : undefined;
  useEffect(() => {
    clearExports();
    clearPhotos();
  }, []);
  return (
    <SafeAreaProvider style={{ backgroundColor: color.night }}>
      <WindowRegions>
        <StatusBar style="light" />
        {!ready && !failed ? (
          <View />
        ) : Tuning && tuning ? (
          <Tuning onClose={() => setTuning(false)} />
        ) : (
          <Recover>
            {api ? (
              <Wallet api={api} onTuning={onTuning} />
            ) : (
              <Shell
                title="This build is not set up"
                line="It has no wallet address. Set EXPO_PUBLIC_PASILLO_ORIGIN to the Pasillo site and build again."
                onTuning={onTuning}
              />
            )}
          </Recover>
        )}
      </WindowRegions>
    </SafeAreaProvider>
  );
}
