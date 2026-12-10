import React from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { openWebViewSettings, restartMaglev, webViewRestartState, type WebViewRestartState } from 'maglev-engine';
import { EmptyBlock, Screen } from '../ui';
import { noWebView } from '../../constants/copy';

/** How often the screen asks again whether Maglev can restart now (downloads start and end while it is open). */
const RESTART_STATE_MS = 3000;

/**
 * The browser's screen on a phone with no working WebView (Chrome and Android System WebView both off or broken): what
 * is missing, that downloads still work, and the system page where the person can turn the WebView's app back on.
 * The WebView is asked again whenever Maglev comes back to the front. When a WebView part broke for the life of this
 * process (it was asked for while no WebView was on), turning the WebView on is not enough: the screen offers Restart
 * Maglev while nothing is downloading or seeding, and asks to pause downloads first otherwise.
 */
export function NoWebView({ inTab = false }: { inTab?: boolean }) {
  const router = useRouter();
  const back = !inTab && router.canGoBack();
  const [restart, setRestart] = React.useState<WebViewRestartState>(webViewRestartState);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    const read = () => setRestart(webViewRestartState());
    const timer = setInterval(read, RESTART_STATE_MS);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') read();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);

  const onRestart = async () => {
    const r = await restartMaglev();
    if (r.code === 'BUSY') setRestart('busy');
    else setFailed(true);
  };

  const settings = { label: noWebView.openSettings, onPress: () => void openWebViewSettings() };
  const goBack = back ? { label: noWebView.back, onPress: () => router.back() } : undefined;
  const body =
    restart === 'ready' ? (failed ? noWebView.restartFailed : noWebView.restartBody) : restart === 'busy' ? noWebView.restartBusyBody : noWebView.body;
  return (
    <Screen edges={inTab ? ['top', 'left', 'right'] : ['top', 'bottom', 'left', 'right']} testID="browser-no-webview">
      <View style={styles.center}>
        <EmptyBlock
          icon="warning"
          title={noWebView.title}
          body={body}
          primary={restart === 'ready' && !failed ? { label: noWebView.restart, onPress: () => void onRestart() } : settings}
          secondary={restart === 'ready' && !failed ? settings : goBack}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({ center: { flex: 1, justifyContent: 'center' } });
