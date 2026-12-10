import React from 'react';
import type { PeerTimeoutMins, SeedingDurationLimit, SeedingRatioLimit } from 'maglev-engine';
import { useSettings } from '../../context/SettingsContext';
import { ListRow, Toggle } from '../ui';
import { Card, ChipGroup, parseIntIn } from './SettingsParts';
import { SliderSetting } from './SliderSetting';

// Slider stops for the two queue sizes. The engine takes any whole number, but nobody runs more than 100 at once.
const COUNT_STOPS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 40, 50, 75, 100];
const COUNT_MAX = 100;
const countTyping = (title: string) => ({
  title,
  subtitle: `Enter a number from 1 to ${COUNT_MAX}.`,
  toText: String,
  parse: (raw: string) => parseIntIn(raw, 1, COUNT_MAX),
  error: `Enter a whole number from 1 to ${COUNT_MAX}.`,
});

const RATIOS: { value: SeedingRatioLimit; label: string }[] = [
  { value: 0, label: 'Unlimited' },
  { value: 1.0, label: '×1' },
  { value: 1.5, label: '×1.5' },
  { value: 2.0, label: '×2' },
  { value: 3.0, label: '×3' },
];
const DURATIONS: { value: SeedingDurationLimit; label: string }[] = [
  { value: 0, label: 'Unlimited' },
  { value: 3600, label: '1 hour' },
  { value: 21600, label: '6 hours' },
  { value: 86400, label: '24 hours' },
];

const stopCopy = {
  title: 'Stop when done',
  subtitle: 'Finished torrents stop instead of sharing.',
  limitsWhileOn: 'Only for torrents set to keep sharing in their own options.',
} as const;

const PEER_TIMEOUTS: { value: PeerTimeoutMins; label: string }[] = [
  { value: 10, label: '10 min' },
  { value: 30, label: '30 min' },
  { value: 60, label: '1 hour' },
  { value: 360, label: '6 hours' },
  { value: 0, label: 'Never' },
];

/** Active downloads, sharing at once and seeding limits. Rendered on Settings > Speed and sharing. */
export function QueueSection() {
  const { settings, updateSettings } = useSettings();
  const b = settings.bandwidth;

  const set = (field: 'maxActiveDownloads' | 'maxActiveUploads') => (n: number) =>
    updateSettings((prev) => ({ bandwidth: { ...prev.bandwidth, [field]: n } }));

  return (
    <>
      <Card>
        <SliderSetting
          label="Active downloads"
          caption="Extra torrents wait in the queue."
          stops={COUNT_STOPS}
          value={b.maxActiveDownloads}
          format={String}
          onChange={set('maxActiveDownloads')}
          typing={countTyping('Active downloads')}
        />
        <SliderSetting
          label="Sharing at once"
          stops={COUNT_STOPS}
          value={b.maxActiveUploads}
          format={String}
          onChange={set('maxActiveUploads')}
          typing={countTyping('Sharing at once')}
        />
        <ChipGroup
          label="Give up on a stuck torrent after"
          caption="A download that finds no one stops and frees its place. Keep trying brings it back."
          options={PEER_TIMEOUTS}
          value={b.peerTimeoutMins}
          onChange={(v) => updateSettings((prev) => ({ bandwidth: { ...prev.bandwidth, peerTimeoutMins: v } }))}
        />
      </Card>
      <Card>
        <ListRow
          title={stopCopy.title}
          subtitle={stopCopy.subtitle}
          accessory={
            <Toggle
              value={b.stopWhenDone}
              onValueChange={(v) => updateSettings((prev) => ({ bandwidth: { ...prev.bandwidth, stopWhenDone: v } }))}
              accessibilityLabel={stopCopy.title}
            />
          }
        />
        {/* Kept, and still changeable, while the switch is on: a torrent set to keep sharing in its own options
            still stops at these limits. The captions say so. */}
        <ChipGroup
          label="Share until I have uploaded N× the size"
          caption={b.stopWhenDone ? stopCopy.limitsWhileOn : 'Stop sharing after you upload this many times the size. 1.0 means one full copy.'}
          options={RATIOS}
          value={b.seedingRatioLimit}
          onChange={(v) => updateSettings((prev) => ({ bandwidth: { ...prev.bandwidth, seedingRatioLimit: v } }))}
        />
        <ChipGroup
          label="Share for at most"
          caption={b.stopWhenDone ? stopCopy.limitsWhileOn : 'Stop sharing after this long.'}
          options={DURATIONS}
          value={b.seedingDurationLimitSeconds}
          onChange={(v) => updateSettings((prev) => ({ bandwidth: { ...prev.bandwidth, seedingDurationLimitSeconds: v } }))}
        />
      </Card>
    </>
  );
}
