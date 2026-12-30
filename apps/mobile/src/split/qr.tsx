import { Canvas, Path } from '@shopify/react-native-skia';
import { encodeQrMatrix } from '@stellar-whatsapp/harness/qr';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

const SIZE = 208;
/** Empty squares around a code, which a camera needs to find it. */
const QUIET = 4;

export function Code({ text, label }: { readonly text: string; readonly label: string }) {
  const { path, scale } = useMemo(() => {
    const { size, modules } = encodeQrMatrix(text);
    const dark = modules.flatMap((row, y) =>
      row.flatMap((on, x) => (on ? [`M${x + QUIET} ${y + QUIET}h1v1h-1z`] : []))
    );
    return { path: dark.join(''), scale: SIZE / (size + QUIET * 2) };
  }, [text]);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={styles.code}>
      <Canvas style={styles.canvas}>
        <Path path={path} color="#0b071b" transform={[{ scale }]} antiAlias={false} />
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  code: { alignSelf: 'center', borderRadius: 24, overflow: 'hidden', backgroundColor: '#ffffff' },
  canvas: { width: SIZE, height: SIZE },
});
