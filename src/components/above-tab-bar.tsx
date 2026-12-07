import { Platform, View, type ViewProps } from 'react-native';
import { SafeAreaView } from 'react-native-screens/experimental';

/**
 * Keeps controls pinned to a tab screen's bottom edge clear of the tab bar.
 *
 * On iOS, native tabs draw the (floating) tab bar over the screen's content, and only the first
 * scroll view is inset for it; this pads its children by the screen's own bottom safe area, which
 * includes the tab bar. Android already wraps tab content in a bottom safe area, so it's a plain View.
 */
export function AboveTabBar(props: ViewProps) {
  if (Platform.OS !== 'ios') return <View {...props} />;
  return <SafeAreaView edges={{ bottom: true }} {...props} />;
}
