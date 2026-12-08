import { maglevEngine, type EngineResult } from 'maglev-engine';
import { FOLDER_ACCESS_LOST_TEXT, NO_APP_HELP_TEXT, openFailureText } from './downloadCopy';

/** A notice the caller shows; the same shape the Transfers toast takes. */
export interface OpenNotice {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

/** A notice with a button stays long enough to read it and reach the button. */
export const ACTION_NOTICE_MS = 8000;

interface OpenOptions {
  /** The second argument is how long the notice stays; callers that only show a banner may ignore it. */
  showNotice: (n: OpenNotice, autoDismissMs?: number | null) => void;
  /** Reveals the file's folder. With it, "no app can open this" offers Show in folder. */
  showFolder?: () => Promise<EngineResult>;
  /** Used when the call itself threw. */
  fallback?: string;
}

/**
 * Runs an open call and answers every outcome in plain words.
 * - No app for the type: says so and offers Show in folder.
 * - The folder can't be read any more: when it is the download folder Maglev holds, offers Pick folder again and
 *   opens the file once more after a pick. Any other folder can't be fixed from here, so it only says so and
 *   offers Show in folder.
 * - An APK: Android's installer asks about "Install unknown apps" itself and carries on once the user allows it,
 *   so there is nothing to handle here.
 * https://developer.android.com/reference/android/Manifest.permission#REQUEST_INSTALL_PACKAGES
 * - Anything else: a plain line chosen from the code, never the engine's own text.
 * Resolves true when the file was handed to another app.
 */
export async function openWithHelp(call: () => Promise<EngineResult>, opts: OpenOptions, retried = false): Promise<boolean> {
  const { showNotice, showFolder, fallback } = opts;
  const withButton = (message: string, actionLabel: string, onAction: () => void) =>
    showNotice({ message, actionLabel, onAction }, ACTION_NOTICE_MS);
  let res: EngineResult;
  try {
    res = await call();
  } catch {
    showNotice({ message: fallback || openFailureText(undefined) });
    return false;
  }
  if (res.ok) return true;

  const code = (res.code ?? '').toUpperCase();
  if (code === 'NO_APP' && showFolder) {
    withButton(NO_APP_HELP_TEXT, 'Show in folder', () => void showFolder().catch(() => {}));
    return false;
  }
  if (code === 'PERMISSION') {
    // The picker changes the one download folder for everything, so it only fixes this file when that folder is the
    // one that lost its grant.
    const status = retried ? null : await maglevEngine.getStorageStatus().catch(() => null);
    if (status?.safLost) {
      withButton(openFailureText(code), 'Pick folder again', () => {
        void maglevEngine
          .pickDownloadFolder()
          .then((picked) => {
            if (!('cancelled' in picked)) return openWithHelp(call, opts, true);
          })
          .catch(() => {});
      });
    } else if (showFolder) {
      withButton(FOLDER_ACCESS_LOST_TEXT, 'Show in folder', () => void showFolder().catch(() => {}));
    } else {
      showNotice({ message: FOLDER_ACCESS_LOST_TEXT });
    }
    return false;
  }
  showNotice({ message: openFailureText(res.code) });
  return false;
}
