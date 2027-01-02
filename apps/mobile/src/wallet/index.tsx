import type { AppMessage, PageMessage } from '@stellar-whatsapp/nearby';
import { type Ref, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { PixelRatio, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { color } from '../ui';
import { pageGeometry } from '../window';
import { useDivision } from '../window-regions';
import { language } from '../words/spoken';
import { heard } from './rules';

export type Page = { readonly tell: (message: AppMessage) => void };
const LARGEST_TEXT = 1.3;

export function WalletPage(props: {
  readonly ref: Ref<Page>;
  readonly origin: string;
  readonly onMessage: (message: PageMessage) => void;
  readonly onUnreachable: () => void;
  /** The system took the page's memory back, and the page with it. */
  readonly onGone: () => void;
}) {
  const { origin, onMessage, onUnreachable, onGone } = props;
  const insets = useSafeAreaInsets();
  const fold = useDivision();
  const view = useRef<WebView<object>>(null);
  // A changed source reloads the wallet and discards the user's draft.
  const [uri] = useState(() => {
    const { top, bottom } = insets;
    const about = { lang: language, top: String(top), bottom: String(bottom) };
    return `${origin}/wallet/phone?${new URLSearchParams(about)}`;
  });
  const resize = useCallback(() => {
    const { division, lengths } = pageGeometry(insets, fold);
    view.current?.injectJavaScript(`(() => {
      const root = document.documentElement;
      root.dataset.division = ${JSON.stringify(division)};
      for (const [name, value] of Object.entries(${JSON.stringify(lengths)}))
        root.style.setProperty(name, value);
    })();true;`);
  }, [insets, fold]);
  useEffect(resize, [resize]);
  useImperativeHandle(props.ref, () => ({
    tell: (message) =>
      view.current?.injectJavaScript(`window.pasilloPage?.(${JSON.stringify(message)});true;`),
  }));
  return (
    <WebView<object>
      ref={view}
      source={{ uri }}
      onLoad={resize}
      style={styles.page}
      // The session was opened by the app, and the page is signed in with it.
      sharedCookiesEnabled
      // An address outside this list would be handed to the system, so the next line decides instead.
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={({ url }) => url === uri}
      onMessage={({ nativeEvent: { url, data } }) => {
        const message = heard(origin, url, data);
        if (message) onMessage(message);
      }}
      onError={onUnreachable}
      onHttpError={({ nativeEvent }) => nativeEvent.url === uri && onUnreachable()}
      onContentProcessDidTerminate={onGone}
      onRenderProcessGone={onGone}
      setSupportMultipleWindows={false}
      allowFileAccess={false}
      mixedContentMode="never"
      bounces={false}
      overScrollMode="never"
      scrollEnabled={false}
      contentInsetAdjustmentBehavior="never"
      automaticallyAdjustContentInsets={false}
      hideKeyboardAccessoryView
      keyboardDisplayRequiresUserAction={false}
      allowsLinkPreview={false}
      // Android's web view reads a list here, and a plain word crashes it.
      dataDetectorTypes={['none']}
      textZoom={100 * Math.min(PixelRatio.getFontScale(), LARGEST_TEXT)}
      webviewDebuggingEnabled={__DEV__}
    />
  );
}

const styles = StyleSheet.create({ page: { flex: 1, backgroundColor: color.night } });
