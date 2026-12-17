import { View, type ViewProps } from 'react-native';

import { useTheme } from '@/hooks/use-theme';

/** A View on the theme's background colour. */
export function ThemedView({ style, ...otherProps }: ViewProps) {
  const theme = useTheme();

  return <View style={[{ backgroundColor: theme.background }, style]} {...otherProps} />;
}
