import { Image, View } from 'react-native';

const splash = require('../../assets/splash.png');

/**
 * What shows while the app is starting: the same picture as the native splash screen (the welcome painting with
 * the white Ducat logo in the middle, made by brand/build-splash.swift), so the hand-off from it is invisible.
 */
export function Launch() {
  return (
    <View style={{ flex: 1, backgroundColor: '#1E1E1B' }} accessible accessibilityLabel="Ducat, loading">
      <Image
        source={splash}
        resizeMode="cover"
        style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' }}
        accessibilityIgnoresInvertColors
      />
    </View>
  );
}
