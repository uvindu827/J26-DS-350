import ExportButton from '../components/ExportButton';
import LocationTable, { landmark } from '../components/LocationTable';
import { cellKey as keyOf } from '../components/historical-locations';
import { dashboard } from '../components/dashboard-styles';
import React, { useMemo } from 'react';
import {
  ActivityIndicator, ScrollView, StyleSheet, Text,
  TouchableOpacity, View, useWindowDimensions,
} from 'react-native';
import { router } from "expo-router";
import { HistoricalDateControls, useHistoricalSelection } from '../components/HistoricalSelection';
import CoastalMap from '../components/CoastalMap';

type Productivity = 'Low' | 'Medium' | 'High';
const colors = {
  navy: '#102A43', teal: '#087F83', ocean: '#EDF5F8',
  muted: '#687E8D', border: '#DFE8ED', low: '#3C86C8',
  medium: '#DEA446', high: '#16947B', white: '#FFFFFF',
};
const P33 = 0.2126709519;
const P66 = 0.4330995018;
const fmt = (value: number | null | undefined, digits = 3) =>
  value == null ? '—' : value.toFixed(digits);
function categoryColor(p: Productivity) {
  return p === 'Low' ? colors.low : p === 'Medium' ? colors.medium : colors.high;
}
function Btn({ title, onPress, active = false }: {
  title: string; onPress: () => void; active?: boolean;
}) {
  return (
    <TouchableOpacity accessibilityRole="button" onPress={onPress}
      style={[styles.button, active && styles.buttonActive]}>
      <Text style={[styles.buttonText, active && { color: '#FFFFFF' }]}>{title}</Text>
    </TouchableOpacity>
  );
}
function Panel({ children, style }: { children: React.ReactNode; style?: any }) {
  return <View style={[styles.panel, style]}>{children}</View>;
}
export default function HistoricalScreen() {
  const { width } = useWindowDimensions();
  const wide = width >= 960;
  const { cells, date, points, filters, selected, select, loading, apiError } = useHistoricalSelection();
  const { matches: mapped, productivity: filter, setProductivity: setFilter } = filters;
  const stats = useMemo(() => ({
    Low: cells.filter(c => c.productivity_class === 'Low').length,
    Medium: cells.filter(c => c.productivity_class === 'Medium').length,
    High: cells.filter(c => c.productivity_class === 'High').length,
  }), [cells]);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={{ paddingBottom: 36 }}>
      <View style={styles.body}>
        <View>
          <Text style={styles.kicker}>WESTERN &amp; SOUTHERN SRI LANKA</Text>
          <Text accessibilityRole="header" style={styles.title}>Historical results</Text>
          <Text style={styles.muted}>Explore coastal CHL using training-derived thresholds. Map colors use reference CHL during training and validation, and XGBoost predictions during testing.</Text>
        </View>

        <HistoricalDateControls />

        <View style={[styles.layout, { flexDirection: wide ? 'row' : 'column' }]}>
          <Panel style={{ flex: wide ? 1.65 : undefined }}>
            <Text style={styles.sectionLabel}>INTERACTIVE COASTAL MAP</Text>
            <View style={styles.spaceBetween}>
              <Text style={styles.panelTitle}>Sri Lanka · CHL productivity cells</Text>
              <Text style={styles.muted}>{cells.length} cells on {date}</Text>
            </View>
            <Text style={styles.muted}>Real OpenStreetMap geography · select any colored offshore cell for its CHL value.</Text>
            <View style={styles.mapBox}>
              <CoastalMap cells={mapped} selectedKey={selected ? keyOf(selected) : null} onSelect={select} />
            </View>
            <View style={styles.legend}>
              {(['All', 'Low', 'Medium', 'High'] as const).map(level => (
                <Btn key={level} title={`${level}${level === 'All' ? ` ${cells.length}` : ` ${stats[level]}`}`}
                  active={filter === level} onPress={() => setFilter(level)} />
              ))}
            </View>
            <View style={styles.legend}>
              {(['Low', 'Medium', 'High'] as const).map(level => (
                <View key={level} style={styles.legendItem}>
                  <View style={[styles.dot, { backgroundColor: categoryColor(level) }]} />
                  <Text style={styles.muted}>{level} productivity</Text>
                </View>
              ))}
            </View>
            {loading && <ActivityIndicator color={colors.teal} style={{ marginTop: 12 }} />}
            {apiError ? <Text style={styles.error}>{String(apiError)}</Text> : null}
            {!loading && !apiError && cells.length === 0 && (
              <Text style={styles.notice}>No historical CHL records for {date}. Use “Next available” or choose another date.</Text>
            )}
            <Text style={styles.mapNote}>Map tiles © OpenStreetMap contributors. Colored markers represent grid records, not continuous ocean measurements.</Text>
          </Panel>

          <Panel style={{ flex: wide ? 1 : undefined }}>
            <Text style={styles.sectionLabel}>SELECTED COASTAL CELL</Text>
            <Text style={styles.panelTitle}>Chlorophyll-a</Text>
            {selected ? (
              <>
                <Text style={styles.panelTitle}>{landmark(selected).join(' · ')} · {selected.location_id}</Text>
                <Text style={styles.coordinate}>{selected.latitude.toFixed(4)}° N · {selected.longitude.toFixed(4)}° E</Text>
                <Text style={styles.bigValue}>{fmt(selected.predicted_chl_mg_m3 ?? selected.actual_chl_mg_m3)}</Text>
                <Text style={styles.unit}>mg/m³ {selected.predicted_chl_mg_m3 == null ? 'reference' : 'predicted'} CHL-a</Text>
                <View style={[styles.classBox, { borderColor: categoryColor(selected.productivity_class) }]}>
                  <Text style={[styles.classText, { color: categoryColor(selected.productivity_class) }]}>
                    ●  {selected.productivity_class} productivity potential
                  </Text>
                </View>
                <View style={styles.divider} />
                <View style={styles.detail}><Text style={styles.muted}>Reference CHL</Text><Text style={styles.detailValue}>{fmt(selected.actual_chl_mg_m3)} mg/m³</Text></View>
                <View style={styles.detail}><Text style={styles.muted}>Absolute error</Text><Text style={styles.detailValue}>{selected.predicted_chl_mg_m3 == null || selected.actual_chl_mg_m3 == null ? '—' : fmt(Math.abs(selected.actual_chl_mg_m3 - selected.predicted_chl_mg_m3))} mg/m³</Text></View>
                <View style={styles.detail}><Text style={styles.muted}>Dataset</Text><Text style={styles.detailValue}>{selected.data_split}</Text></View>
                <TouchableOpacity accessibilityRole="button" style={[styles.button, styles.active, styles.analysisButton]}
                  onPress={() => router.navigate('/analysis')}>
                  <Text style={[styles.buttonText, { color: 'white' }]}>View Research Analysis →</Text>
                </TouchableOpacity>
                <View style={styles.divider} />
                <Text style={styles.sectionLabel}>TRAINING-ONLY PRODUCTIVITY THRESHOLDS</Text>
                <View style={styles.bar}><View style={[styles.barPart, { backgroundColor: colors.low }]} /><View style={[styles.barPart, { backgroundColor: colors.medium }]} /><View style={[styles.barPart, { backgroundColor: colors.high }]} /></View>
                <Text style={styles.rule}>Low: below {P33.toFixed(4)} mg/m³</Text>
                <Text style={styles.rule}>Medium: {P33.toFixed(4)}–{P66.toFixed(4)} mg/m³</Text>
                <Text style={styles.rule}>High: above {P66.toFixed(4)} mg/m³</Text>
                <Text style={styles.muted}>This is CHL-based productivity potential, not a prediction of fish abundance.</Text>
              </>
            ) : (
              <Text style={styles.notice}>{loading ? 'Loading CHL records…' : 'No matching cells. Check the filters below.'}</Text>
            )}
          </Panel>
        </View>

        {!!mapped.length && <ExportButton dataset="historical" label="Export filtered locations" params={{day:date,ids:mapped.map(p=>p.location_id).join(",")}}/>}
        {points.length > 0 && <LocationTable points={points} filters={filters} operational={false}
          selected={selected?.location_id ?? ''} onSelect={p => select(keyOf(p))} />}

        <View style={[styles.layout, { flexDirection: wide ? 'row' : 'column' }]}>
          <Panel style={{ flex: wide ? 1 : undefined }}>
            <Text style={styles.sectionLabel}>REGIONAL SNAPSHOT</Text>
            <Text style={styles.panelTitle}>Productivity distribution</Text>
            <Text style={styles.muted}>Counts represent the selected date and all available grid cells.</Text>
            <View style={styles.statsRow}>
              {(['Low', 'Medium', 'High'] as const).map(category => (
                <View style={styles.stat} key={category}>
                  <View style={[styles.dot, { backgroundColor: categoryColor(category) }]} />
                  <Text style={styles.statValue}>{stats[category]}</Text>
                  <Text style={styles.muted}>{category}</Text>
                </View>
              ))}
            </View>
          </Panel>
          <Panel style={{ flex: wide ? 1 : undefined }}>
            <Text style={styles.sectionLabel}>NUTRIENT-INFORMED INPUTS</Text>
            <Text style={styles.panelTitle}>From Component 1 to Component 2</Text>
            <Text style={styles.muted}>NO₃ · PO₄ · Si will support future prediction workflows alongside SST, SSS and historical CHL. Live nutrient API integration is pending.</Text>
            <View style={styles.nutrientRow}>{['Nitrate (NO₃)', 'Phosphate (PO₄)', 'Silicate (Si)'].map(x => <Text key={x} style={styles.nutrient}>{x}</Text>)}</View>
          </Panel>
        </View>


        <Text style={styles.footer}>FishGuard AI · Component 2 · Historical results</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  ...dashboard,
  sectionLabel: dashboard.kicker,
  buttonActive: dashboard.active,
  analysisButton: { alignItems: 'center', marginTop: 14 },
  error: { color: '#BA443D', marginTop: 12, fontWeight: '600', fontSize: 13 },
  layout: { gap: 16, alignItems: 'stretch' },
  spaceBetween: { flexDirection: 'row', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' },
  mapBox: { backgroundColor: '#E4F1F5', borderRadius: 14, marginTop: 15, overflow: 'hidden', borderWidth: 1, borderColor: colors.border },
  legend: { flexDirection: 'row', gap: 9, flexWrap: 'wrap', alignItems: 'center', marginTop: 13 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 11, height: 11, borderRadius: 8 },
  mapNote: { color: colors.muted, fontSize: 11, marginTop: 15, lineHeight: 18 },
  notice: { paddingVertical: 28, color: colors.muted, lineHeight: 23, fontSize: 14 },
  coordinate: { color: colors.muted, marginTop: 10, fontSize: 13 },
  bigValue: { color: '#066E71', fontSize: 40, fontWeight: '800', marginTop: 14 },
  unit: { color: colors.muted, fontSize: 15 },
  classBox: { padding: 11, borderWidth: 1.5, borderRadius: 12, marginTop: 20 },
  classText: { fontWeight: '800', fontSize: 18 },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: 14 },
  detail: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', paddingVertical: 7 },
  detailValue: { color: colors.navy, fontWeight: '700', fontSize: 13 },
  bar: { flexDirection: 'row', height: 9, gap: 3, marginTop: 15, marginBottom: 10 },
  barPart: { flex: 1, borderRadius: 5 },
  rule: { fontSize: 12, color: '#365468', marginBottom: 7 },
  statsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 13, marginTop: 18 },
  stat: { flexGrow: 1, flexBasis: 92, backgroundColor: '#F5F9FA', borderColor: colors.border, borderWidth: 1, borderRadius: 12, padding: 16, gap: 4 },
  statValue: { fontSize: 26, color: colors.navy, fontWeight: '800', marginTop: 5 },
  nutrientRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 9, marginTop: 17 },
  nutrient: { backgroundColor: '#EAF6F5', color: '#127B78', fontWeight: '700', paddingVertical: 10, paddingHorizontal: 12, borderRadius: 9, overflow: 'hidden' },
});
