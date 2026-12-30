import { openBrowserAsync } from 'expo-web-browser';
import { useState } from 'react';
import { type Api, ApiError } from './api';
import { Button, color, Copy, Sheet } from './ui';
import { language, t } from './words/spoken';

export function Account(props: {
  readonly api: Api;
  readonly onClose: () => void;
  readonly onSignedOut: () => void;
}) {
  const { api, onSignedOut } = props;
  const [state, setState] = useState<'ready' | 'busy' | 'failed'>('ready');
  const privacy = api.pageOf(`/privacy?lang=${language}`);
  async function signOut() {
    setState('busy');
    try {
      await api.disconnect();
      onSignedOut();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSignedOut();
      else setState('failed');
    }
  }
  return (
    <Sheet title={t.account.title} line={t.account.line} onClose={props.onClose}>
      {state === 'failed' ? (
        <Copy style={{ color: color.warning }} accessibilityLiveRegion="polite">
          {t.failed}
        </Copy>
      ) : null}
      <Button
        label={state === 'busy' ? t.account.signingOut : t.account.signOut}
        disabled={state === 'busy'}
        onPress={() => void signOut()}
      />
      {privacy ? (
        <Button
          kind="quiet"
          label={t.account.privacy}
          onPress={() => void openBrowserAsync(privacy).catch(() => {})}
        />
      ) : null}
    </Sheet>
  );
}
