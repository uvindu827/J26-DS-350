import { usePathname } from 'expo-router';
import Head from 'expo-router/head';
import { Tabs, TabList, TabTrigger, TabSlot, type TabListProps, type TabTriggerSlotProps } from 'expo-router/ui';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import Svg, { Path } from 'react-native-svg';

export default function AppTabs() {
  const path = usePathname();
  const label = path === '/analysis' ? 'Analysis' : path === '/historical' ? 'Historical results' : 'Forecast';
  return <>
    <Head>
      <title>{label + ' | FishGuard AI'}</title>
      <meta name="theme-color" content="#0D2C3F" />
      <meta name="description" content="Explore three-day chlorophyll forecasts and historical ocean conditions along Sri Lanka's western and southern coasts." />
    </Head>
    <Tabs style={{ flex: 1, minHeight: 0, backgroundColor: '#EEF4F6' }}>
    <TabList asChild>
      <Header>
        <TabTrigger name="home" href="/" asChild><TabButton>Forecast</TabButton></TabTrigger>
        <TabTrigger name="historical" href="/historical" asChild><TabButton>Historical results</TabButton></TabTrigger>
        <TabTrigger name="analysis" href="/analysis" asChild><TabButton>Analysis</TabButton></TabTrigger>
      </Header>
    </TabList>
    <TabSlot style={{ flex: 1, minHeight: 0 }} />
  </Tabs>
  </>;
}

function Header({ children, ...props }: TabListProps) {
  return <View {...props} style={styles.bar}>
      <View style={styles.brand}>
        <Svg width={34} height={32} viewBox="0 0 34 32">
          {[0, 7, 14].map(y => <Path key={y} d={`M2 ${8+y} q7 -7 15 0 t15 0`}
            stroke={y === 0 ? '#fff' : '#56D9C6'} strokeWidth={3} strokeLinecap="round" fill="none" />)}
        </Svg>
        <Text style={styles.logo}>FishGuard AI</Text>
      </View>
      <View style={styles.links}>{children}</View>
  </View>;
}

function TabButton({ children, isFocused, ...props }: TabTriggerSlotProps) {
  return <Pressable {...props} style={({ pressed }) => [
    styles.tab, pressed && { backgroundColor: '#174458' }, isFocused && styles.focused,
  ]}>
    <Text style={{ color: isFocused ? '#72E8D4' : '#DEEBF1', fontWeight: '600' }}>{children}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  bar: { backgroundColor: '#0D2C3F', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
    justifyContent: 'space-between', paddingHorizontal: '5%', columnGap: 20 },
  brand: { flexDirection: 'row', gap: 10, alignItems: 'center', paddingVertical: 12 },
  logo: { color: '#fff', fontSize: 21, fontWeight: '800', letterSpacing: -0.6 },
  links: { flexDirection: 'row', flexWrap: 'wrap' },
  tab: { paddingHorizontal: 10, paddingVertical: 17, borderBottomWidth: 3, borderColor: 'transparent' },
  focused: { borderColor: '#56D9C6' },
});
