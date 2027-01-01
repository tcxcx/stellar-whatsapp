import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { type NativeSyntheticEvent, Platform, StyleSheet, type ViewProps } from 'react-native';
import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';
import { type Division, flat, layout } from './window';

type RegionsProps = ViewProps & {
  onDivisionChange: (event: NativeSyntheticEvent<Division>) => void;
};
const Regions =
  Platform.OS === 'ios' && requireOptionalNativeModule('WindowRegions')
    ? requireNativeView<RegionsProps>('WindowRegions')
    : null;
const Fold = createContext(flat);

export function WindowRegions({ children }: { children: ReactNode }) {
  const [fold, setFold] = useState(flat);
  return (
    <Fold.Provider value={fold}>
      {Regions ? (
        <Regions
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
          onDivisionChange={({ nativeEvent: { x, y, width, height } }) =>
            setFold({ x, y, width, height })
          }
        />
      ) : null}
      {children}
    </Fold.Provider>
  );
}

export const useDivision = () => useContext(Fold);
export const useLayout = () => layout(useSafeAreaFrame(), useSafeAreaInsets(), useDivision());
