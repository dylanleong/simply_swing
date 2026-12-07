import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AboveTabBar } from '@/components/above-tab-bar';
import { SwingBrowser } from '@/components/swing-browser';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useLayout } from '@/hooks/use-layout';
import { useTheme } from '@/hooks/use-theme';
import { alertDeleteFailed } from '@/lib/storage-alert';
import { filterSwings, NO_FILTER, type Swing, type SwingFilter } from '@/lib/swing-library';
import { deleteSwings, listSwingsAsync } from '@/lib/swing-store';

export default function LibraryScreen() {
  const theme = useTheme();
  const { columns } = useLayout();
  /** null until the first read, so the empty message doesn't flash before the swings appear. */
  const [swings, setSwings] = useState<Swing[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  /** The newest reload wins: an older read that lands late is dropped. */
  const reloadSeq = useRef(0);
  const [filter, setFilter] = useState<SwingFilter>(NO_FILTER);
  /** null = browsing; a Set = selection mode (possibly empty). */
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const selecting = selected !== null;
  const shown = useMemo(() => filterSwings(swings ?? [], filter), [swings, filter]);
  // What's selected and still on screen: a filter change (or a reload) can hide selected swings, and
  // Delete must never remove swings the golfer can't see.
  const picked = useMemo(() => {
    if (!selected) return [];
    return shown.filter((s) => selected.has(s.id)).map((s) => s.id);
  }, [selected, shown]);

  // The previous list stays on screen while the folder is re-read.
  const reload = useCallback(() => {
    const seq = ++reloadSeq.current;
    return listSwingsAsync().then((next) => {
      if (seq === reloadSeq.current) setSwings(next);
    });
  }, []);

  // Clips are added from the Capture tab (and deleted or tagged in review), so re-read on every visit.
  useFocusEffect(
    useCallback(() => {
      reload();
      // Leaving the tab ends selection mode.
      return () => setSelected(null);
    }, [reload])
  );

  const onRefresh = () => {
    setRefreshing(true);
    reload().finally(() => setRefreshing(false));
  };

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // "All" means all that the filter shows.
  const allSelected = selecting && shown.length > 0 && shown.every((s) => selected.has(s.id));

  const confirmDelete = () => {
    if (picked.length === 0) return;
    const ids = picked;
    const count = ids.length;
    Alert.alert(
      `Delete ${count} swing${count === 1 ? '' : 's'}?`,
      'This removes the clips from your phone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            const ok = deleteSwings(ids);
            setSelected(null);
            reload();
            if (!ok) alertDeleteFailed(count);
          },
        },
      ]
    );
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.container} edges={['top']}>
        {selecting ? (
          <View style={styles.header}>
            <HeaderButton label="Cancel" onPress={() => setSelected(null)} />
            <ThemedText type="smallBold" style={styles.selectTitle}>
              {picked.length === 0 ? 'Select swings' : `${picked.length} selected`}
            </ThemedText>
            <HeaderButton
              label={allSelected ? 'None' : 'All'}
              onPress={() => setSelected(allSelected ? new Set() : new Set(shown.map((s) => s.id)))}
            />
          </View>
        ) : (
          <View style={styles.header}>
            <ThemedText type="subtitle">Swings</ThemedText>
            {swings != null && swings.length > 0 && <HeaderButton label="Select" onPress={() => setSelected(new Set())} />}
          </View>
        )}
        {swings && (
        <SwingBrowser
          swings={swings}
          filter={filter}
          onFilterChange={setFilter}
          selected={selected}
          onPress={(s) => (selecting ? toggle(s.id) : router.push({ pathname: '/swing/[id]', params: { id: s.id } }))}
          onLongPress={(s) => toggle(s.id)}
          refreshing={refreshing}
          onRefresh={onRefresh}
          bottomInset={selecting ? 72 : 0}
          columns={columns}
          empty="No swings yet. On Capture, hit a ball and it saves itself, or tap SAVE after a swing."
        />
        )}
        {selecting && (
          <AboveTabBar style={[styles.deleteBar, { backgroundColor: theme.background }]}>
            <Pressable
              accessibilityRole="button"
              disabled={picked.length === 0}
              onPress={confirmDelete}
              style={({ pressed }) => [
                styles.deleteButton,
                { backgroundColor: theme.danger, opacity: picked.length === 0 ? 0.4 : pressed ? 0.7 : 1 },
              ]}>
              <ThemedText style={styles.deleteLabel}>
                {picked.length === 0
                  ? 'Tap swings to select'
                  : `Delete ${picked.length} swing${picked.length === 1 ? '' : 's'}`}
              </ThemedText>
            </Pressable>
          </AboveTabBar>
        )}
      </SafeAreaView>
    </ThemedView>
  );
}

function HeaderButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={{ top: 10, bottom: 10, left: 12, right: 12 }}>
      <ThemedText style={{ color: theme.textSecondary, fontWeight: '600' }}>{label}</ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.two,
  },
  selectTitle: { fontSize: 17 },
  deleteBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(127,127,127,0.4)',
  },
  deleteButton: { alignItems: 'center', paddingVertical: Spacing.three, borderRadius: Spacing.three },
  deleteLabel: { color: '#fff', fontWeight: '700' },
});
