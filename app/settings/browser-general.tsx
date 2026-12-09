import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Stack, useFocusEffect } from 'expo-router';
import { openLinksState, setOpenLinks } from 'maglev-engine';
import { textSizeCopy, browserTabs } from '../../constants/copy';
import { browserSettingsCopy, searchEngineNames } from '../../constants/browserSettingsCopy';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { Button, IconButton, ListRow, RadioCard, StepSlider, Toggle } from '../../components/ui';
import { SearchEngineSheet } from '../../components/settings/SearchEngineSheet';
import { useMaglevEngine } from '../../context/EngineContext';
import { Caption, Card, Section, SettingsPage } from '../../components/settings/SettingsParts';
import { FocusAnchor, rowKey } from '../../components/settings/settingsFocus';
import { TEXT_ZOOM_DEFAULT, TEXT_ZOOM_MAX, TEXT_ZOOM_MIN, TEXT_ZOOM_STEP, useBrowserPrefs } from '../../utils/prefs/browser';
import { MAX_CUSTOM_ENGINES, SEARCH_ENGINES, SEARCH_TEMPLATES, customEngineId, hostOf, resolveEngine, type CustomEngine } from '../../utils/browserUrl';

const UNDO_MS = 5000;

/** Stops of the text size slider: 50 to 200 percent in steps of 10, the same steps as the in-browser size sheet. */
const TEXT_STOPS = (TEXT_ZOOM_MAX - TEXT_ZOOM_MIN) / TEXT_ZOOM_STEP + 1;
/** A saved size off the 10 grid (an older 115 or 175) lands on the nearest stop; the label still shows the saved value. */
const textStop = (percent: number) => Math.round((percent - TEXT_ZOOM_MIN) / TEXT_ZOOM_STEP);
const stopPercent = (stop: number) => TEXT_ZOOM_MIN + stop * TEXT_ZOOM_STEP;

export default function BrowserGeneralSettings() {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [prefs, setPrefs] = useBrowserPrefs();
  const h = browserSettingsCopy.headers;
  const copy = browserSettingsCopy.general;
  const { showNotice } = useMaglevEngine();
  const [sheet, setSheet] = useState<{ editing: CustomEngine | null } | null>(null);
  const customs = prefs.customEngines;
  // A selection that no longer exists reads as DuckDuckGo, so the radio list always shows one choice.
  const selected = resolveEngine(prefs.searchEngine, customs).id;
  const full = customs.length >= MAX_CUSTOM_ENGINES;

  // Whether Maglev is the phone's default browser: read when the screen shows, since it changes in Android's settings.
  const [isDefault, setIsDefault] = useState(false);
  useFocusEffect(useCallback(() => setIsDefault(openLinksState()?.isDefault === true), []));

  // The pref follows the switch only once Android accepted it, so a refusal leaves the switch where it was.
  const setLinks = (on: boolean): boolean => {
    if (!setOpenLinks(on)) {
      showNotice({ message: copy.openLinksFailed }, UNDO_MS);
      return false;
    }
    setPrefs({ openLinksFromApps: on });
    return true;
  };
  const toggleLinks = (on: boolean) => {
    const wasDefault = isDefault;
    if (!setLinks(on)) return;
    if (on || !wasDefault) return;
    // Android drops Maglev as the default browser now that it no longer qualifies. Undo turns the switch back on, but does
    // not give the role back: that is Android's to give.
    setIsDefault(false);
    showNotice({ message: copy.openLinksOffNotice, actionLabel: copy.undo, onAction: () => void setLinks(true) }, UNDO_MS);
  };

  const save = (name: string, template: string) => {
    const editing = sheet?.editing;
    if (editing) {
      setPrefs({ customEngines: customs.map((c) => (c.id === editing.id ? { ...c, name, template } : c)) });
      return;
    }
    // Time plus a random part: unique enough for eight entries, and never reused after a delete.
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    setPrefs({ customEngines: [...customs, { id, name, template }], searchEngine: customEngineId(id) });
  };

  const remove = (c: CustomEngine) => {
    const index = customs.findIndex((x) => x.id === c.id);
    const wasSelected = prefs.searchEngine === customEngineId(c.id);
    setPrefs({ customEngines: customs.filter((x) => x.id !== c.id), ...(wasSelected ? { searchEngine: 'duckduckgo' as const } : {}) });
    showNotice(
      {
        message: wasSelected ? copy.deletedFallback(c.name) : copy.deleted(c.name),
        actionLabel: copy.undo,
        // Put it back where it was, and the selection too if it was the one in use.
        onAction: () =>
          setPrefs((p) => {
            if (p.customEngines.some((x) => x.id === c.id) || p.customEngines.length >= MAX_CUSTOM_ENGINES) return {};
            const list = [...p.customEngines];
            list.splice(Math.min(index, list.length), 0, c);
            return { customEngines: list, ...(wasSelected ? { searchEngine: customEngineId(c.id) } : {}) };
          }),
      },
      UNDO_MS,
    );
  };

  return (
    <SettingsPage title={browserSettingsCopy.sections.general}>
      <Stack.Screen options={{ headerShown: false }} />

      <Section title={h.searchEngine} caption={browserSettingsCopy.general.engineCaption}>
        <View accessibilityRole="radiogroup" style={s.radioGroup}>
          {SEARCH_ENGINES.map((e) => (
            <FocusAnchor key={e} anchorKey={rowKey(searchEngineNames[e])}>
              <RadioCard
                icon="search"
                title={searchEngineNames[e]}
                description={hostOf(SEARCH_TEMPLATES[e])}
                selected={selected === e}
                onPress={() => setPrefs({ searchEngine: e })}
              />
            </FocusAnchor>
          ))}
          {customs.map((c) => (
            <View key={c.id} style={s.customRow}>
              <View style={s.customMain}>
                <RadioCard
                  icon="search"
                  title={c.name}
                  description={hostOf(c.template)}
                  selected={selected === customEngineId(c.id)}
                  onPress={() => setPrefs({ searchEngine: customEngineId(c.id) })}
                />
              </View>
              <IconButton icon="pencil" accessibilityLabel={copy.editLabel(c.name)} onPress={() => setSheet({ editing: c })} />
              <IconButton icon="trash" accessibilityLabel={copy.deleteLabel(c.name)} onPress={() => remove(c)} />
            </View>
          ))}
        </View>
        <Card>
          <ListRow
            icon="plus"
            title={browserSettingsCopy.general.addEngine}
            subtitle={full ? copy.full(MAX_CUSTOM_ENGINES) : copy.addEngineSubtitle}
            disabled={full}
            onPress={() => setSheet({ editing: null })}
          />
        </Card>
      </Section>

      <SearchEngineSheet visible={sheet !== null} onClose={() => setSheet(null)} editing={sheet?.editing ?? null} onSave={save} />

      <Section title={h.textSize}>
        <Card>
          <View style={s.sizeBlock}>
            <View style={s.sizeHead}>
              <Text style={s.sizeLabel}>{textSizeCopy.settingsLabel}</Text>
              <Text style={s.sizeValue} accessibilityLiveRegion="polite">{textSizeCopy.value(prefs.browserTextZoom)}</Text>
              <Button
                label={textSizeCopy.reset}
                variant="ghost"
                disabled={prefs.browserTextZoom === TEXT_ZOOM_DEFAULT}
                onPress={() => setPrefs({ browserTextZoom: TEXT_ZOOM_DEFAULT })}
              />
            </View>
            <StepSlider
              steps={TEXT_STOPS}
              index={textStop(prefs.browserTextZoom)}
              onChange={(stop) => setPrefs({ browserTextZoom: stopPercent(stop) })}
              label={textSizeCopy.settingsLabel}
              valueText={(stop) => textSizeCopy.value(stopPercent(stop))}
            />
          </View>
          <View style={s.preview}>
            <Text style={[s.previewText, { fontSize: Math.round((type.size.base * prefs.browserTextZoom) / 100) }]}>{browserSettingsCopy.textPreview}</Text>
          </View>
        </Card>
      </Section>

      <Section title={h.otherApps} caption={copy.openLinksCaption}>
        <Card>
          <ListRow
            title={copy.openLinks}
            subtitle={copy.openLinksSubtitle}
            accessory={<Toggle value={prefs.openLinksFromApps} onValueChange={toggleLinks} accessibilityLabel={copy.openLinks} />}
          />
        </Card>
        {isDefault ? <Caption>{copy.openLinksDefaultNote}</Caption> : null}
      </Section>

      <Section title={browserTabs.groups.settingsSection}>
        <Card>
          <ListRow
            title={browserTabs.groups.setting}
            subtitle={browserTabs.groups.settingSubtitle}
            accessory={<Toggle value={prefs.openLinksInGroup} onValueChange={(openLinksInGroup) => setPrefs({ openLinksInGroup })} accessibilityLabel={browserTabs.groups.setting} />}
          />
        </Card>
      </Section>

      <Section title={h.pages}>
        <Card>
          <ListRow
            title={browserTabs.settings.darkPages}
            subtitle={browserTabs.settings.darkPagesSubtitle}
            accessory={<Toggle value={prefs.darkPages} onValueChange={(darkPages) => setPrefs({ darkPages })} accessibilityLabel={browserTabs.settings.darkPages} />}
          />
          <ListRow
            title={browserSettingsCopy.general.desktopSite}
            subtitle={browserSettingsCopy.general.desktopSiteSubtitle}
            accessory={<Toggle value={prefs.desktopMode} onValueChange={(desktopMode) => setPrefs({ desktopMode })} accessibilityLabel={browserSettingsCopy.general.desktopSite} />}
          />
        </Card>
      </Section>
    </SettingsPage>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    radioGroup: { gap: spacing.sm },
    customRow: { flexDirection: 'row', alignItems: 'center' },
    customMain: { flex: 1 },
    // Fixed height so the card does not jump while the size changes; long lines wrap inside it.
    sizeBlock: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.xs },
    sizeHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    sizeLabel: { ...type.bodyStrong, fontSize: type.size.base, color: c.text, flex: 1 },
    sizeValue: { ...type.monoBold, fontSize: type.size.base, color: c.text, fontVariant: ['tabular-nums'] },
    preview: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, minHeight: 64 },
    previewText: { ...type.body, color: c.textMuted },
  });
