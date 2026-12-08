import { useCallback, useEffect, useState } from 'react';
import { useIsFocused } from 'expo-router';
import { maglevEngine, type BoostStatus } from 'maglev-engine';

const POLL_MS = 1500;

/** The engine's Boost status, read every couple of seconds while the screen is in front and Boost is on. */
export function useBoostStatus(enabled: boolean): [BoostStatus | null, () => void] {
  const focused = useIsFocused();
  const [status, setStatus] = useState<BoostStatus | null>(null);
  const read = useCallback(() => {
    void maglevEngine.getBoostStatus().then(setStatus, () => {});
  }, []);
  useEffect(() => {
    if (!enabled || !focused) return;
    read();
    const id = setInterval(read, POLL_MS);
    return () => clearInterval(id);
  }, [enabled, focused, read]);
  return [enabled ? status : null, read];
}
