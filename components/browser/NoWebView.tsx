import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { openWebViewSettings } from 'maglev-engine';
import { EmptyBlock, Screen } from '../ui';
import { noWebView } from '../../constants/copy';

/**
 * The browser's screen on a phone with no working WebView (Chrome and Android System WebView both off or broken): what
 * is missing, that downloads still work, and the system page where the person can turn the WebView's app back on.
 * The WebView is asked again whenever Maglev comes back to the front, but Android often keeps a failed load for the
 * life of the process, so the copy also says to close Maglev and open it again.
 */
export function NoWebView({ inTab = false }: { inTab?: boolean }) {
  const router = useRouter();
  const back = !inTab && router.canGoBack();
  return (
    <Screen edges={inTab ? ['top', 'left', 'right'] : ['top', 'bottom', 'left', 'right']} testID="browser-no-webview">
      <View style={styles.center}>
        <EmptyBlock
          icon="warning"
          title={noWebView.title}
          body={noWebView.body}
          primary={{ label: noWebView.openSettings, onPress: () => void openWebViewSettings() }}
          secondary={back ? { label: noWebView.back, onPress: () => router.back() } : undefined}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({ center: { flex: 1, justifyContent: 'center' } });
