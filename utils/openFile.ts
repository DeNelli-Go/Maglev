import { maglevEngine, type EngineResult } from 'maglev-engine';
import { NO_APP_HELP_TEXT, openFailureText } from './downloadCopy';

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
 * - The folder can't be read any more: says so and offers Pick folder again.
 * - An APK: Android's installer asks about "Install unknown apps" itself and carries on once the user allows it,
 *   so there is nothing to handle here.
 * https://developer.android.com/reference/android/Manifest.permission#REQUEST_INSTALL_PACKAGES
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
  if (code === 'NO_APP' && showFolder) {
    showNotice({
      message: NO_APP_HELP_TEXT,
      actionLabel: 'Show in folder',
      onAction: () => void showFolder().catch(() => {}),
    });
    return false;
  }
  if (code === 'PERMISSION') {
    showNotice({
      message: openFailureText(code),
      actionLabel: 'Pick folder again',
      onAction: () => void maglevEngine.pickDownloadFolder().catch(() => {}),
    });
    return false;
  }
  showNotice({ message: openFailureText(res.code, res.debugMessage || fallback) });
  return false;
}
