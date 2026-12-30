import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { color } from '../ui';
import { Drop, type DropProps } from './drop';

const Place = createContext<(drop: DropProps | null) => void>(() => {});

/** The lava stays behind the screens as they change, so it never blinks or starts again. */
export function LavaRoom({ children }: { readonly children: ReactNode }) {
  const [drop, place] = useState<DropProps | null>(null);
  return (
    <Place.Provider value={place}>
      <View style={styles.room}>
        {drop ? <Drop {...drop} /> : null}
        {children}
      </View>
    </Place.Provider>
  );
}

/** What a screen wants of the lava. The room draws it. */
export function Lava(props: DropProps) {
  const place = useContext(Place);
  useLayoutEffect(() => place(props));
  useLayoutEffect(() => () => place(null), [place]);
  return null;
}

const styles = StyleSheet.create({ room: { flex: 1, backgroundColor: color.night } });
