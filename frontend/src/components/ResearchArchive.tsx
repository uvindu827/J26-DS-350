import { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import api from '../services/api';
import CoastalMap from './CoastalMap';

type Point = {
  latitude: number; longitude: number; location_id: string; target_date: string;
  predicted_chl: number; productivity_category: 'Low' | 'Medium' | 'High';
  lower_chl: number; upper_chl: number; actual_chl_reference: number | null;
};
type Explanation = {
  simple_explanation: string; scientific_explanation: string; explanation_provenance: string;
  individual_shap_log1p: Record<string, number>;
};
const keyOf = (p: Point) => p.latitude.toFixed(6) + ':' + p.longitude.toFixed(6);

function useArchive<T>(path: string) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api.get<T>('/api/research/' + path, { signal: controller.signal })
      .then(r => setResult({ path, data: r.data }))
      .catch(() => {
        if (!controller.signal.aborted) setResult({ path, error: 'Archive unavailable. Check the backend and database.' });
      });
    return () => controller.abort();
  }, [path]);
  return result?.path === path ? result : undefined;
}

function Choice({ label, press, active = false, disabled = false }: {
  label: string; press: () => void; active?: boolean; disabled?: boolean;
}) {
  return <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: active, disabled }}
    disabled={disabled} onPress={press} style={[s.chip, active && s.active, disabled && { opacity: 0.45 }]}>
    <Text style={{ fontWeight: '600', color: active ? 'white' : '#164461' }}>{label}</Text>
  </TouchableOpacity>;
}

export default function ResearchArchive({ onBack }: { onBack: () => void }) {
  const [operational, setOperational] = useState(true);
  const [index, setIndex] = useState(0);
  const [day, setDay] = useState(1);
  const [selected, select] = useState<string | null>(null);
  const [scientific, setScientific] = useState(false);
  const mode = operational ? 'prospective_operational' : 'historical_conditional_simulation';
  const issues = useArchive<string[]>('forecasts/issues?mode=' + mode);
  const issue = issues?.data?.[index];
  const query = '?mode=' + mode + '&issue_date=' + issue + '&horizon=' + day;
  const frame = useArchive<Point[]>(issue ? 'forecasts/frame' + query : '');
  const points = frame?.data;
  const point = points?.find(p => keyOf(p) === selected) ?? points?.[0];
  const detail = useArchive<Explanation>(point ? 'explainability' + query +
    '&target_date=' + point.target_date + '&location_id=' + encodeURIComponent(point.location_id) : '');
  const cells = useMemo(() => (points ?? []).map(p => ({
    latitude: p.latitude, longitude: p.longitude, date: p.target_date,
    predicted_chl_mg_m3: p.predicted_chl, actual_chl_mg_m3: p.actual_chl_reference,
    productivity_class: p.productivity_category,
  })), [points]);

  return <ScrollView style={{ backgroundColor: '#EDF5F8' }} contentContainerStyle={s.page}>
    <View style={s.row}><Choice label="← Historical test results" press={onBack} /></View>
    <Text style={s.title}>Three-day CHL forecast archive</Text>
    <View style={s.row}>
      <Choice label="Archived operational" active={operational} press={() => { setOperational(true); setIndex(0); }} />
      <Choice label="Historical simulation" active={!operational} press={() => { setOperational(false); setIndex(0); }} />
    </View>
    <Text>{operational ? 'Saved forecasts only. Intervals are provisional and await prospective validation.'
      : 'Conditional simulation with exploratory intervals. References may not be independent observations.'}</Text>
    <View style={s.row}>
      <Choice label="Older" disabled={index + 1 >= (issues?.data?.length ?? 0)} press={() => setIndex(index + 1)} />
      <Text>Issued {issue ?? '…'}</Text>
      <Choice label="Newer" disabled={!index} press={() => setIndex(index - 1)} />
      {[1, 2, 3].map(d => <Choice key={d} label={'Day ' + d} active={day === d} press={() => setDay(d)} />)}
    </View>
    {!point ? <Text>{issues?.error ?? frame?.error ?? 'Loading archive…'}</Text> : <>
      <Text style={s.heading}>Target {point.target_date} · {cells.length} coastal locations</Text>
      <CoastalMap cells={cells} selectedKey={keyOf(point)} onSelect={select} />
      <ScrollView horizontal contentContainerStyle={{ gap: 6 }}>
        {points?.map(p => <Choice key={p.location_id} label={p.location_id} active={p === point}
          press={() => select(keyOf(p))} />)}
      </ScrollView>
      <View style={s.card}>
        <Text style={s.heading}>{point.location_id} · {point.predicted_chl.toFixed(3)} mg/m³ · {point.productivity_category} productivity</Text>
        <Text>Interval {point.lower_chl.toFixed(3)}–{point.upper_chl.toFixed(3)} mg/m³</Text>
        {point.actual_chl_reference != null && <Text>Reference {point.actual_chl_reference.toFixed(3)} mg/m³</Text>}
        <View style={s.row}>
          <Choice label="Simple" active={!scientific} press={() => setScientific(false)} />
          <Choice label="Scientific" active={scientific} press={() => setScientific(true)} />
        </View>
        {detail?.data ? <>
          <Text style={{ lineHeight: 22 }}>{scientific ? detail.data.scientific_explanation : detail.data.simple_explanation}</Text>
          <Text style={s.heading}>Top SHAP contributions · log1p CHL</Text>
          <Text>These values explain model output, not causation.</Text>
          {Object.entries(detail.data.individual_shap_log1p).sort((a,b) => Math.abs(b[1])-Math.abs(a[1]))
            .slice(0,5).map(([name,value]) => <Text key={name}>{name}   {value > 0 ? '+' : ''}{value.toFixed(5)}</Text>)}
          <Text>Explanation source · {detail.data.explanation_provenance}</Text>
        </> : <Text>{detail?.error ?? 'Loading explanation…'}</Text>}
      </View>
    </>}
  </ScrollView>;
}

const s = StyleSheet.create({
  page: { width: '100%', maxWidth: 1120, alignSelf: 'center', padding: 20, gap: 16, paddingBottom: 60 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 12, backgroundColor: 'white', borderRadius: 12 },
  active: { backgroundColor: '#087F83' },
  title: { fontSize: 28, color: '#102A43', fontWeight: '800' },
  heading: { fontSize: 18, color: '#164461', fontWeight: '700' },
  card: { backgroundColor: 'white', borderRadius: 16, padding: 20, gap: 12 },
});
