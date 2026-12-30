import { useEffect } from 'react';
import { BackHandler } from 'react-native';
import { useAwake } from '../awake';
import { clearPhotos } from '../files';
import { GuestScreen } from './guest';
import { Host } from './host';
import type { SplitFlow } from './use-split';

export { useSplit } from './use-split';

/** The whole screen while this phone is busy with a shared bill. */
export function SplitScreen({ flow }: { readonly flow: SplitFlow }) {
  const { state, send } = flow;
  useAwake(true);
  useEffect(() => clearPhotos, []);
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
