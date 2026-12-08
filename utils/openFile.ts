import { AppState } from 'react-native';
import { maglevEngine, type EngineResult } from 'maglev-engine';
import {
  INSTALL_NOT_ALLOWED_TEXT,
  INSTALL_STILL_OFF_TEXT,
  NO_APP_HELP_TEXT,
  openFailureText,
} from './downloadCopy';

/** A notice the caller shows; the same shape the Transfers toast takes. */
export interface OpenNotice {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

interface OpenOptions {
  showNotice: (n: OpenNotice) => void;
  /** Reveals the file's folder. With it, "no app can open this" offers Show in folder. */
  showFolder?: () => Promise<EngineResult>;
  /** Used when the engine gave no words. */
  fallback?: string;
}

/**
 * Runs an open call and answers every outcome in plain words.
 * - No app for the type: says so and offers Show in folder.
 * - An APK while Maglev may not install apps: says so, opens "Install unknown apps" for Maglev, and when the user
 *   comes back runs the open again once. If the switch is still off it says so, with Allow to try again.
 * - Anything else: the engine's message.
 * Resolves true when the file was handed to another app.
 */
export async function openWithHelp(call: () => Promise<EngineResult>, opts: OpenOptions): Promise<boolean> {
  const { showNotice, showFolder, fallback } = opts;
  let res: EngineResult;
  try {
    res = await call();
  } catch {
    showNotice({ message: fallback || openFailureText(undefined) });
    return false;
  }
  if (res.ok) return true;

  const code = (res.code ?? '').toUpperCase();
  if (code === 'INSTALL_NOT_ALLOWED') {
    askInstallPermission(call, opts, false);
    return false;
  }
  if (code === 'NO_APP' && showFolder) {
    showNotice({
      message: NO_APP_HELP_TEXT,
      actionLabel: 'Show in folder',
      onAction: () => void showFolder().catch(() => {}),
    });
    return false;
  }
  showNotice({ message: openFailureText(res.code, fallback) });
  return false;
}

/** Sends the user to the system switch, then retries once after they return to Maglev. */
function askInstallPermission(call: () => Promise<EngineResult>, opts: OpenOptions, retried: boolean): void {
  const { showNotice } = opts;
  if (retried) {
    showNotice({ message: INSTALL_STILL_OFF_TEXT, actionLabel: 'Allow', onAction: () => askInstallPermission(call, opts, false) });
    return;
  }
  showNotice({ message: INSTALL_NOT_ALLOWED_TEXT });
  void maglevEngine
    .openInstallPermissionSettings()
    .then((r) => {
      if (!r.ok) {
        showNotice({ message: "Couldn't open the settings. Open Settings, Apps, Maglev, Install unknown apps." });
        return;
      }
      // Wait until the app has left (the settings screen came up) and is active again.
      let left = false;
      const sub = AppState.addEventListener('change', (next) => {
        if (next !== 'active') {
          left = true;
          return;
        }
        if (!left) return;
        sub.remove();
        void call()
          .then((again) => {
            if (again.ok) return;
            if ((again.code ?? '').toUpperCase() === 'INSTALL_NOT_ALLOWED') askInstallPermission(call, opts, true);
            else showNotice({ message: openFailureText(again.code) });
          })
          .catch(() => showNotice({ message: openFailureText(undefined) }));
      });
    })
    .catch(() => showNotice({ message: "Couldn't open the settings." }));
}
