import type { PageMessage } from '@stellar-whatsapp/nearby';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Alert, BackHandler, StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import type { Api } from './api';
import { Shell } from './connect';
import { useMeeting } from './meeting/use-meeting';
import { arrive, Nearby, richest } from './nearby';
import { SplitScreen, useSplit } from './split';
import { type Page, WalletPage } from './wallet';
import { leave, shareHistory } from './wallet/leave';
import { t } from './words/spoken';

const FADE_MS = 240;

/** Stays as it was until the wallet has covered it. The phone would go dark in between. */
function Lingering({ children }: { readonly children: ReactNode }) {
  const last = useRef(children);
  const [, setCovered] = useState(0);
  if (children) last.current = children;
  useEffect(() => {
    if (children) return;
    const covered = setTimeout(() => {
      last.current = null;
      setCovered((times) => times + 1);
    }, FADE_MS);
    return () => clearTimeout(covered);
  }, [children]);
  return last.current;
}

export type PageState = Extract<PageMessage, { type: 'state' }>['state'];
type Asked = Extract<PageMessage, { type: 'nearby' }>;

export function SignedIn(props: {
  readonly api: Api;
  readonly isOpen: boolean;
  readonly onState: (state: PageState) => void;
  readonly onSignedOut: () => void;
  readonly onUnreachable: () => void;
  readonly onGone: () => void;
  readonly onTuning?: () => void;
}) {
  const { api, isOpen, onSignedOut, onTuning } = props;
  const page = useRef<Page>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [isChoosing, setChoosing] = useState(false);
  const split = useSplit(api, onSignedOut);
  const isSplitting = split.state.at !== 'home';
  const meeting = useMeeting(api, onSignedOut, isOpen && !isSplitting ? split.sense : null);
  const { at } = meeting.state;
  const isAway = isSplitting || isChoosing || at !== 'home';
  const isCovered = isAway || !isOpen;

  const isDone = isSplitting || at === 'sent' || at === 'received';
  useEffect(() => {
    if (isDone) setChoosing(false);
  }, [isDone]);
  useEffect(() => {
    if (!isAway) return;
    return () => page.current?.tell('refresh');
  }, [isAway]);
  useEffect(() => {
    if (isCovered) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      page.current?.tell('back');
      return true;
    });
    return () => back.remove();
  }, [isCovered]);

  function onNearby(message: Asked) {
    setAsked(message);
    const [first] = richest(message.funds);
    if (message.to === 'receive') meeting.send({ type: 'receive' });
    else if (message.to === 'send' && first)
      meeting.send({ type: 'send', currency: first.currency });
    else setChoosing(true);
  }
  function onMessage(message: PageMessage) {
    switch (message.type) {
      case 'state':
        return props.onState(message.state);
      case 'open':
        leave(api.origin, message.url).then(
          (next) => next && page.current?.tell(next),
          () => Alert.alert(t.failed)
        );
        return;
      case 'history':
        shareHistory(message.csv).catch(() => Alert.alert(t.failed));
        return;
      case 'nearby':
        return onNearby(message);
      case 'split':
        return split.send(
          message.splitId ? { type: 'resume', splitId: message.splitId } : { type: 'scan' }
        );
      case 'arrived':
        return arrive();
      case 'exit':
        return BackHandler.exitApp();
    }
  }

  const recede = useAnimatedStyle(() => ({
    opacity: withTiming(isCovered ? 0 : 1, { duration: FADE_MS }),
    transform: [{ scale: withTiming(isCovered ? 0.96 : 1, { duration: FADE_MS }) }],
  }));
  return (
    <>
      <Lingering>
        {!isOpen ? (
          <Shell title={t.connect.opening} line={t.oneMoment} onTuning={onTuning} />
        ) : isSplitting ? (
          <SplitScreen flow={split} />
        ) : isAway ? (
          <Nearby
            meeting={meeting}
            funds={asked?.funds ?? []}
            drop={asked?.drop ?? null}
            onSplit={() => split.send({ type: 'scan' })}
            onClose={() => setChoosing(false)}
            onTuning={onTuning}
          />
        ) : null}
      </Lingering>
      <Animated.View
        style={[StyleSheet.absoluteFill, recede]}
        pointerEvents={isCovered ? 'none' : 'auto'}
        accessibilityElementsHidden={isCovered}
        importantForAccessibility={isCovered ? 'no-hide-descendants' : 'auto'}
      >
        <WalletPage
          ref={page}
          origin={api.origin}
          onMessage={onMessage}
          onUnreachable={props.onUnreachable}
          onGone={props.onGone}
        />
      </Animated.View>
    </>
  );
}
