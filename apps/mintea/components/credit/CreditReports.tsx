import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import { creditBureaus, creditReportSite, creditResources, formatFullDate, type CreditBureau, type CreditJournal } from '@mintea/core';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { useTheme } from '../../lib/theme';
import { Button, Card, DecorativeIcon } from '../ui';
import { detail, emphasis, OfficialLink, ring, Section } from './CreditParts';

export function CreditReports({ journal, changeReview, busy, error, navigation }: {
  navigation: { expanded: CreditBureau | null };
  journal: CreditJournal | null; changeReview: (bureau: CreditBureau, reviewed: boolean) => void;
  busy: boolean; error: string;
}) {
  const [expanded, setExpanded] = useState<CreditBureau | null>(navigation.expanded);
  const selected = useRef<View>(null);
  const pending = useRef<CreditBureau | null>(null);
  useEffect(() => {
    if (busy || !pending.current) return;
    if (pending.current !== expanded) { pending.current = null; return; }
    const frame = requestAnimationFrame(() => {
      pending.current = null;
      const target = selected.current;
      if (!target) return;
      if (Platform.OS === 'web') focusReturnedControl({ opener: target, fallback: () => null });
      else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [busy, expanded]);
  const save = (bureau: CreditBureau, reviewed: boolean) => {
    pending.current = bureau;
    changeReview(bureau, reviewed);
  };
  const { colors } = useTheme();
  return (
    <Card className="gap-4 p-4 sm:p-5">
      <View className="gap-1.5">
        <Section>Free U.S. reports</Section>
        <Text className={detail}>Check all three reports free each week at AnnualCreditReport.com. The reports show your credit history. Scores are separate.</Text>
      </View>
      <OfficialLink url={creditReportSite} primary label="Get your reports" />
      <Text className={detail}>Check names, accounts, late payments and inquiries. Keep identity details on the official site. Mintea only records a review date when you choose to.</Text>
      <View>
        {creditBureaus.map(bureau => {
          const links = creditResources[bureau];
          const open = expanded === bureau;
          const reviewed = journal?.reviewed[bureau];
          const today = !!journal && reviewed === journal.today;
          return (
            <View key={bureau} className="border-t border-ink-200 dark:border-ink-800">
              <Pressable ref={open ? selected : undefined} accessibilityRole="button" accessibilityState={{ expanded: open }}
                onPress={() => { navigation.expanded = open ? null : bureau; setExpanded(navigation.expanded); }}
                className={`min-h-16 flex-row items-center gap-2.5 rounded-xl py-2.5 pr-1 hover:bg-ink-50 dark:hover:bg-ink-800 ${ring}`}>
                <View className="h-9 w-9 items-center justify-center rounded-full bg-ink-100 dark:bg-ink-800">
                  <DecorativeIcon name={reviewed ? 'checkmark-circle' : 'document-text-outline'} size={19} color={reviewed ? colors.accent : colors.textMuted} />
                </View>
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className={emphasis}>{bureau}</Text>
                  <Text className="text-xs text-ink-600 dark:text-ink-300">{reviewed ? 'Reviewed ' + (today ? 'today' : formatFullDate(reviewed)) : 'Disputes, freezes and fraud alerts'}</Text>
                </View>
                <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={17} color={colors.textMuted} />
              </Pressable>
              {open ? (
                <View className="gap-2 pb-4">
                  <View className="flex-row flex-wrap gap-x-1">
                    <OfficialLink url={links.dispute} name={bureau + ' dispute process'} label="Dispute an error" />
                    <OfficialLink url={links.freeze} name={bureau + ' freeze options'} label="Freeze or unfreeze" />
                    <OfficialLink url={links.fraud} name={bureau + ' fraud alerts'} label="Fraud alert" />
                  </View>
                  {journal ? <View className="gap-1">
                    {!today ? <Button variant="secondary" label="I reviewed it today" accessibilityLabel={'Mark ' + bureau + ' report reviewed today'}
                      disabled={busy} onPress={() => save(bureau, true)} /> : null}
                    {reviewed ? <Button variant="ghost" label="Clear review date" accessibilityLabel={'Clear ' + bureau + ' review date'}
                      disabled={busy} onPress={() => save(bureau, false)} /> : null}
                  </View> : null}
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
      {error ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">{error}</Text> : null}
      <View className="gap-1 rounded-2xl bg-ink-50 p-3.5 dark:bg-ink-800">
        <Text className={emphasis}>See something unfamiliar?</Text>
        <Text className={detail}>Contact the company and dispute errors with each bureau that lists them. A freeze is free and must be placed separately at each bureau.</Text>
        <OfficialLink url="https://www.identitytheft.gov/" label="Make an identity theft recovery plan" />
      </View>
    </Card>
  );
}
