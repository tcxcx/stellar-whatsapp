/** Everything that moved, and the record behind every line. */
import {
  type ActivityEntry,
  type ActivityLine,
  activityText,
  hasMoved,
  isSettled,
  lineCaption,
  lineTitle,
  statusText,
} from '@stellar-whatsapp/activity';
import { formatLocaleMoney } from '@stellar-whatsapp/i18n';
import { File, Paths } from 'expo-file-system';
import { getCalendars } from 'expo-localization';
import * as Sharing from 'expo-sharing';
import { openBrowserAsync } from 'expo-web-browser';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  type TextProps,
  View,
} from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type Api, ApiError, isRefusal } from '../api';
import { newKey, openApproval } from '../approval';
import { Bar, Button, color, Copy, font, Tabs } from '../ui';
import { useWatch } from '../watch';
import { language, t } from '../words/spoken';
import { byDay, FILTERS, merge, type Tab } from './lines';

const text = activityText[language];
const MARGIN = 20;
type Loaded = { readonly entries: readonly ActivityEntry[]; readonly older: string | null };

/** The newest lines stay fresh by themselves. Older ones come in as somebody scrolls to them. */
function useHistory(api: Api, tab: Tab, onSignedOut: () => void) {
  const [tabs, setTabs] = useState<Partial<Record<Tab, Loaded>>>({});
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const loaded = tabs[tab];
  useWatch({
    api,
    key: `${tab} ${attempt}`,
    read: () => api.activity(FILTERS[tab]),
    onRead({ activity, nextCursor }) {
      setFailed(false);
      setTabs((now) => {
        const { entries = [], older = nextCursor } = now[tab] ?? {};
        return { ...now, [tab]: { entries: merge(entries, activity), older } };
      });
    },
    onFailed: () => setFailed(true),
    until: () => Date.now() + 60_000,
    onSignedOut,
  });
  const isLoading = useRef(false);
  async function loadOlder() {
    if (!loaded?.older || isLoading.current) return;
    isLoading.current = true;
    try {
      const { activity, nextCursor } = await api.activity(FILTERS[tab], loaded.older);
      setTabs((now) => {
        const entries = merge(activity, now[tab]?.entries ?? []);
        return { ...now, [tab]: { entries, older: nextCursor } };
      });
    } catch {
      // Scrolling to the end again asks again.
    } finally {
      isLoading.current = false;
    }
  }
  return { loaded, failed, loadOlder, retry: () => setAttempt(attempt + 1) };
}

/** It leaves the phone only through the share sheet, and is gone when this screen is. */
const exported = () => new File(Paths.cache, `${t.history.file}.csv`);
async function exportHistory(api: Api, tab: Tab) {
  const timeZone = getCalendars()[0]?.timeZone ?? 'UTC';
  const table = await api.activityFile(FILTERS[tab], timeZone, language);
  const file = exported();
  file.create({ overwrite: true });
  // Excel needs the mark at the start to read accents, and reading the answer can drop it.
  file.write('\uFEFF' + table.replace(/^\uFEFF/, ''));
  await Sharing.shareAsync(file.uri, {
    mimeType: 'text/csv',
    UTI: 'public.comma-separated-values-text',
    dialogTitle: t.history.file,
  });
}

export function HistoryScreen(props: {
  readonly api: Api;
  readonly onClose: () => void;
  readonly onSignedOut: () => void;
  readonly onSplit: (splitId: string) => void;
}) {
  const { api, onClose, onSignedOut, onSplit } = props;
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>('all');
  const { loaded, failed, loadOlder, retry } = useHistory(api, tab, onSignedOut);
  const days = useMemo(() => byDay(language, loaded?.entries ?? []), [loaded]);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = loaded?.entries.find(({ id }) => id === openId);
  const [file, setFile] = useState<'ready' | 'busy' | 'failed'>('ready');
  const back = () => (open ? setOpenId(null) : onClose());
  const goBack = useRef(back);
  goBack.current = back;
  useEffect(() => {
    const key = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack.current();
      return true;
    });
    return () => {
      key.remove();
      const file = exported();
      if (file.exists) file.delete();
    };
  }, []);
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <Bar title={open ? text.kinds[open.kind] : t.home.history} onClose={back} />
      <View style={styles.grow}>
        <View
          style={styles.grow}
          accessibilityElementsHidden={!!open}
          importantForAccessibility={open ? 'no-hide-descendants' : 'auto'}
        >
          <SectionList
            sections={days}
            keyExtractor={({ id }) => id}
            stickySectionHeadersEnabled={false}
            contentContainerStyle={styles.list}
            onEndReached={() => void loadOlder()}
            ListHeaderComponent={<Tabs options={t.history.tabs} value={tab} onChange={setTab} />}
            ListEmptyComponent={
              <View style={styles.empty}>
                <Copy>
                  {failed && !loaded ? t.history.notOpened : loaded ? t.history.empty : t.oneMoment}
                </Copy>
                {failed && !loaded ? (
                  <Button kind="quiet" label={t.tryAgain} onPress={retry} />
                ) : null}
              </View>
            }
            renderSectionHeader={({ section }) => (
              <Text accessibilityRole="header" style={styles.day}>
                {section.title}
              </Text>
            )}
            renderItem={({ item }) => <Line entry={item} onPress={() => setOpenId(item.id)} />}
          />
          <View style={[styles.foot, { paddingBottom: Math.max(insets.bottom, 20) }]}>
            {file === 'failed' ? <Copy style={styles.warning}>{t.failed}</Copy> : null}
            <Button
              kind="quiet"
              label={file === 'busy' ? t.history.preparing : t.history.export}
              disabled={file === 'busy' || !days.length}
              onPress={() => {
                setFile('busy');
                exportHistory(api, tab).then(
                  () => setFile('ready'),
                  () => setFile('failed')
                );
              }}
            />
          </View>
        </View>
        {open ? (
          <Animated.View
            key={open.id}
            entering={FadeIn.duration(200)}
            exiting={FadeOut.duration(140)}
            style={[StyleSheet.absoluteFill, styles.record]}
          >
            <Record api={api} entry={open} onSignedOut={onSignedOut} onSplit={onSplit} />
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

/** Some places write "$-20,00", which looks wrong next to "+$20,00". */
const signed = ({ flow, amountCents: cents, currency }: ActivityLine) =>
  cents === null
    ? currency
    : (cents < 0 ? '-' : flow === 'in' && cents > 0 ? '+' : '') +
      formatLocaleMoney(Math.abs(cents), currency, language);

function Line({ entry, onPress }: { readonly entry: ActivityEntry; readonly onPress: () => void }) {
  const { words, status } = lineCaption(language, entry);
  const { flow, received } = entry;
  const title = lineTitle(language, entry);
  const caption = [words, status].filter(Boolean).join(' · ');
  const amount = [styles.amount, flow === 'in' && styles.in, !hasMoved(entry) && styles.still];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${signed(entry)}. ${caption}`}
      onPress={onPress}
      style={({ pressed }) => [styles.line, pressed && styles.pressed]}
    >
      <Mark entry={entry} />
      <View style={styles.grow}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.caption} numberOfLines={2}>
          {caption}
        </Text>
      </View>
      <View style={styles.amounts}>
        <Text style={amount}>{signed(entry)}</Text>
        {received ? (
          <Text style={[amount, hasMoved(entry) && styles.in]}>
            +{formatLocaleMoney(received.amountCents, received.currency, language)}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const ARROWS = { in: '↓', out: '↑', self: '⇄' } as const;
const first = (name: string | null) => name?.match(/\p{L}/u)?.[0].toUpperCase() ?? '•';
function Mark({ entry: { people, flow, status } }: { readonly entry: ActivityEntry }) {
  const letters = people?.slice(0, 2).map(({ party }) => first(party));
  return (
    <View style={styles.mark} accessibilityElementsHidden importantForAccessibility="no">
      {(letters ?? [status === 'returned' ? '↺' : ARROWS[flow]]).map((letter, i, all) => (
        <View key={i} style={[styles.ball, all.length > 1 && (i ? styles.behind : styles.before)]}>
          <Text style={styles.letter} allowFontScaling={false}>
            {letter}
          </Text>
        </View>
      ))}
    </View>
  );
}

const when = (at: string) =>
  new Date(at).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });

function Record(props: {
  readonly api: Api;
  readonly entry: ActivityEntry;
  readonly onSignedOut: () => void;
  readonly onSplit: (splitId: string) => void;
}) {
  const { api, entry, onSignedOut, onSplit } = props;
  const { bottom } = useSafeAreaInsets();
  const { people, currency, received, rate, feeCents, party, note, group, next } = entry;
  const [state, setState] = useState<'ready' | 'busy' | 'failed'>('ready');
  const key = useRef(newKey());
  async function review(action: Parameters<Api['review']>[0]) {
    setState('busy');
    try {
      const { approvalUrl } = await api.review(action, key.current);
      key.current = newKey();
      await openApproval(approvalUrl);
      setState('ready');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onSignedOut();
      // An answer that was lost must not become a second payment to review.
      if (isRefusal(error)) key.current = newKey();
      setState('failed');
    }
  }
  const asked = people?.reduce((sum, { amountCents }) => sum + (amountCents ?? 0), 0);
  const receipt = entry.receiptUrl && api.pageOf(entry.receiptUrl);
  const facts: readonly (readonly [string, string | null | undefined | false])[] = [
    [text.columns.status, statusText(language, entry)],
    [text.columns.party, party],
    [text.columns.date, when(entry.at)],
    [
      t.history.youGot,
      received && formatLocaleMoney(received.amountCents, received.currency, language),
    ],
    [t.history.rate, rate && received && `1 ${currency} = ${rate} ${received.currency}`],
    [t.history.fee, !!feeCents && formatLocaleMoney(feeCents, currency, language)],
    [text.columns.note, note],
    [text.columns.reference, entry.reference],
  ];
  return (
    <>
      <ScrollView contentContainerStyle={styles.list}>
        <Text style={styles.sum} adjustsFontSizeToFit numberOfLines={1}>
          {signed(entry)}
        </Text>
        <Copy>
          {asked && hasMoved(entry)
            ? `${t.history.isBack(formatLocaleMoney(asked, currency, language))} ${lineTitle(language, entry)}`
            : lineTitle(language, entry)}
        </Copy>
        {people?.map((person) => (
          <View key={person.id} style={[styles.person, isSettled(person) && styles.paid]}>
            <View style={styles.grow}>
              <Text style={styles.title} numberOfLines={1}>
                {person.party ?? lineTitle(language, person)}
              </Text>
              <Text style={[styles.caption, isSettled(person) && styles.onLava]}>
                {person.status === 'completed'
                  ? t.history.paidAt(when(person.at))
                  : statusText(language, person)}
              </Text>
            </View>
            <Text style={styles.amount}>
              {formatLocaleMoney(Math.abs(person.amountCents ?? 0), currency, language)}
            </Text>
          </View>
        ))}
        <View style={styles.facts}>
          {facts.map(([label, value]) =>
            value ? (
              <View key={label} style={styles.fact}>
                <Text style={styles.caption}>{label}</Text>
                <Value selectable>{value}</Value>
              </View>
            ) : null
          )}
        </View>
      </ScrollView>
      <View style={[styles.foot, { paddingBottom: Math.max(bottom, 20) }]}>
        {state === 'failed' ? <Copy style={styles.warning}>{t.nothingSent}</Copy> : null}
        {group && next?.kind !== 'approval' && entry.status === 'waiting' ? (
          <Button label={t.history.openTable} onPress={() => onSplit(group.id)} />
        ) : next?.kind === 'pay' || next?.kind === 'approval' ? (
          <Button
            label={t.approve}
            disabled={state === 'busy'}
            onPress={() => void review({ kind: next.kind as 'pay' | 'approval', id: next.id })}
          />
        ) : null}
        {receipt ? (
          <Button
            kind="quiet"
            label={t.history.openReceipt}
            onPress={() => void openBrowserAsync(receipt).catch(() => {})}
          />
        ) : null}
      </View>
    </>
  );
}
const Value = (props: TextProps) => <Text {...props} style={styles.value} />;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.night },
  grow: { flex: 1 },
  list: { paddingHorizontal: MARGIN, paddingTop: 8, paddingBottom: 24, gap: 6 },
  empty: { paddingTop: 80, gap: 20 },
  warning: { color: color.warning },
  day: {
    paddingTop: 22,
    paddingBottom: 6,
    color: color.soft,
    fontFamily: font.strong,
    fontSize: 14,
  },
  line: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12 },
  pressed: { opacity: 0.6 },
  mark: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  ball: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#24174b',
  },
  before: { position: 'absolute', left: 0, top: 0, width: 30, height: 30, zIndex: 1 },
  behind: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 30,
    height: 30,
    backgroundColor: color.violet,
  },
  letter: { color: '#ffffff', fontFamily: font.strong, fontSize: 15 },
  title: { color: '#ffffff', fontFamily: font.strong, fontSize: 16, lineHeight: 21 },
  caption: { color: color.soft, fontFamily: font.regular, fontSize: 13, lineHeight: 18 },
  amounts: { alignItems: 'flex-end' },
  amount: {
    color: '#ffffff',
    fontFamily: font.strong,
    fontSize: 16,
    lineHeight: 21,
    fontVariant: ['tabular-nums'],
  },
  in: { color: color.iris },
  still: { color: color.soft },
  foot: { paddingHorizontal: 24, paddingTop: 8, gap: 10 },
  record: { backgroundColor: color.night },
  sum: {
    paddingTop: 28,
    color: '#ffffff',
    fontFamily: font.strong,
    fontSize: 48,
    lineHeight: 58,
    letterSpacing: -1,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  person: {
    minHeight: 60,
    marginTop: 4,
    paddingHorizontal: 20,
    borderRadius: 30,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: 'rgba(176, 138, 255, 0.34)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  paid: { backgroundColor: color.violet, borderColor: color.violet, borderStyle: 'solid' },
  onLava: { color: '#ffffff' },
  facts: {
    marginTop: 18,
    paddingVertical: 8,
    paddingHorizontal: 18,
    borderRadius: 24,
    backgroundColor: 'rgba(176, 138, 255, 0.1)',
  },
  fact: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 16 },
  value: {
    flex: 1,
    color: color.cloud,
    fontFamily: font.strong,
    fontSize: 15,
    lineHeight: 21,
    textAlign: 'right',
  },
});
