import { StyleSheet } from 'react-native';

export const dashboard = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#EEF4F6' },
  body: { width: '100%', maxWidth: 1120, alignSelf: 'center', gap: 16, paddingHorizontal: 14, paddingTop: 22 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 },
  title: { fontSize: 28, color: '#102A43', fontWeight: '800', marginTop: 5 },
  kicker: { fontSize: 12, letterSpacing: 1.4, fontWeight: '700', color: '#08726F' },
  panel: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 20, minWidth: 0 },
  panelTitle: { fontSize: 18, color: '#164461', fontWeight: '700', lineHeight: 24, marginTop: 5 },
  muted: { color: '#486581', fontSize: 14, lineHeight: 20, marginTop: 6 },
  button: { paddingHorizontal: 11, paddingVertical: 11, backgroundColor: '#DDEBEF', borderRadius: 9 },
  active: { backgroundColor: '#066E71' },
  buttonText: { color: '#164461', fontSize: 14, fontWeight: '600' },
  footer: { textAlign: 'center', fontSize: 12, lineHeight: 18, color: '#486581', padding: 9 },
});
