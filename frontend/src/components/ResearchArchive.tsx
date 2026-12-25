import { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import api from '../services/api';
import CoastalMap from './CoastalMap';
import ShapCharts, { type Contributions } from './ShapCharts';
import SpatialPlot from './SpatialPlot';

import LocationHistory from './LocationHistory';
import LocationTable, { landmark, useLocationFilters, type Point } from './LocationTable';
type TimelineFrame = { target: string; issue: string; day: number; points: Point[] };
type Explanation = Contributions & {
  simple_explanation: string; scientific_explanation: string; explanation_provenance: string;
};
const keyOf = (p: Pick<Point, 'latitude' | 'longitude'>) => p.latitude.toFixed(6) + ':' + p.longitude.toFixed(6);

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

function DateTrack({ frames, position, seek }: {
  frames: TimelineFrame[]; position: number; seek: (index: number) => void;
}) {
  const last = frames.length - 1;
  const progress = `${100 * position / last}%` as const;
  const [width, setWidth] = useState(0);
  return <View>
    {Platform.OS === 'web' ?
      <input type="range" aria-label="Forecast target date" aria-valuetext={frames[position].target}
        min={0} max={last} step={1} value={position} onChange={e => seek(Number(e.target.value))}
        style={{ width:'100%', margin:0, height:28, accentColor:'#61DECB', cursor:'pointer' }} /> :
      <Pressable accessibilityRole="adjustable" accessibilityLabel="Forecast target date"
        accessibilityValue={{min:0,max:last,now:position,text:frames[position].target}}
        accessibilityActions={[{name:'increment'},{name:'decrement'}]}
        onAccessibilityAction={e => seek(position + (e.nativeEvent.actionName === 'increment' ? 1 : -1))}
        onLayout={e => setWidth(e.nativeEvent.layout.width)}
        onPress={e => width && seek(Math.round(last * e.nativeEvent.locationX / width))}
        style={{height:36,justifyContent:'center'}}>
        <View pointerEvents="none" style={{height:4,backgroundColor:'#71899C'}}>
          <View style={{height:4,backgroundColor:'#61DECB',width:progress}} />
          <View style={{position:'absolute',left:progress,top:-6,
            marginLeft:-8,height:16,width:16,borderRadius:8,backgroundColor:'#61DECB'}} />
        </View>
      </Pressable>}
    <View style={{flexDirection:'row',justifyContent:'space-between'}}>
      {[0,last].map(i => <TouchableOpacity key={i} accessibilityRole="button" onPress={() => seek(i)}>
        <Text style={{color:'#BDEEE8',paddingVertical:5}}>{frames[i].target}</Text>
      </TouchableOpacity>)}
    </View>
  </View>;
}

function useMapCells(points?: Point[]) {
  return useMemo(() => (points ?? []).map(p => ({
    label: p.location_id + ' · Off ' + landmark(p)[0], latitude: p.latitude, longitude: p.longitude, date: p.target_date,
    predicted_chl_mg_m3: p.predicted_chl, actual_chl_mg_m3: p.actual_chl_reference,
    productivity_class: p.productivity_category,
  })), [points]);
}

export default function ResearchArchive({ onBack }: { onBack: () => void }) {
  const [operational, setOperational] = useState(true);
  const [spatial, setSpatial] = useState(true);
  const [index, setIndex] = useState(0);
  const [day, setDay] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [scientific, setScientific] = useState(false);
  const mode = operational ? 'prospective_operational' : 'historical_conditional_simulation';
  const issues = useArchive<string[]>('forecasts/issues?mode=' + mode);
  const issue = issues?.data?.[index];
  const prefix = '?mode=' + mode + '&issue_date=' + issue + '&horizon=';
  const query = prefix + day;
  const timeline = useArchive<TimelineFrame[]>('forecasts/timeline?mode=' + mode);
  const dates = timeline?.data;
  const canonical = dates?.find(f => f.issue === issue && f.day === day);
  // A manual Day 2/3 choice can be an older prediction for the same target.
  const frame = useArchive<Point[]>(issue && !canonical ? 'forecasts/frame' + query : '');
  const points = canonical?.points ?? frame?.data;
  const position = dates?.findIndex(f => f.target === points?.[0]?.target_date) ?? -1;
  const ready = position >= 0 && !!dates && dates.length > 1;
  const scale = useMemo(() => {
    let low = Infinity, high = -Infinity;
    for (const f of dates ?? []) for (const p of f.points) {
      low = Math.min(low, p.predicted_chl);
      high = Math.max(high, p.predicted_chl);
    }
    return { low, high };
  }, [dates]);
  const low = Math.min(scale.low, ...(points ?? []).map(p => p.predicted_chl));
  const high = Math.max(scale.high, ...(points ?? []).map(p => p.predicted_chl));
  const issueDates = issues?.data;
  useEffect(() => {
    if (!playing || !spatial || !ready || !dates || !issueDates) return;
    const tick = setTimeout(() => {
      const next = dates[(position + 1) % dates.length];
      const nextIndex = issueDates.indexOf(next.issue);
      if (nextIndex < 0) return setPlaying(false);
      setIndex(nextIndex);
      setDay(next.day);
    }, 2500);
    return () => clearTimeout(tick);
  }, [playing, spatial, ready, dates, issueDates, position]);
  function seekDate(i: number) {
    const target = dates?.[i];
    if (!target || !issueDates) return;
    const nextIndex = issueDates.indexOf(target.issue);
    if (nextIndex < 0) return;
    setIndex(nextIndex);
    seek(target.day);
  }
  function seek(d: number) {
    setPlaying(false);
    setDay(d);
  }
  const filters = useLocationFilters(points);
  const { matches } = filters;
  const point = matches.find(p => keyOf(p) === selected) ?? matches[0];
  const detail = useArchive<Explanation>(point ? 'explainability' + query +
    '&target_date=' + point.target_date + '&location_id=' + encodeURIComponent(point.location_id) : '');
  const cells = useMapCells(matches);

  return <ScrollView style={{ backgroundColor: '#EDF5F8' }} contentContainerStyle={s.page}>
    <View style={s.row}><Choice label="← Historical test results" press={onBack} /></View>
    <Text style={s.title}>Three-day CHL forecast archive</Text>
    <View style={s.row}>
      <Choice label="Archived operational" active={operational} press={() => { setPlaying(false); setOperational(true); setIndex(0); }} />
      <Choice label="Historical simulation" active={!operational} press={() => { setPlaying(false); setOperational(false); setIndex(0); }} />
    </View>
    <Text>{operational ? 'Published forecasts · provisional intervals. Satellite references appear as they become available.'
      : 'Conditional simulation with exploratory intervals. References may not be independent observations.'}</Text>
    <View style={s.row}>
      <Choice label="Older" disabled={index + 1 >= (issues?.data?.length ?? 0)} press={() => { setPlaying(false); setIndex(index + 1); }} />
      <Text>Issued {issue ?? '…'}</Text>
      <Choice label="Newer" disabled={!index} press={() => { setPlaying(false); setIndex(index - 1); }} />
      {[1, 2, 3].map(d => <Choice key={d} label={'Day ' + d} active={day === d} press={() => seek(d)} />)}
    </View>
    {!points?.length ? <Text>{issues?.error ?? frame?.error ?? 'Loading archive…'}</Text> : <>
      <Text style={s.heading}>Target {points[0].target_date} · {cells.length}{cells.length !== points.length ? ' of ' + points.length : ''} coastal locations</Text>
      <View style={s.row}>
        <Choice label="3D concentration" active={spatial} press={() => setSpatial(true)} />
        <Choice label="Coastal map" active={!spatial} press={() => { setPlaying(false); setSpatial(false); }} />
      </View>
      {spatial && points ? <View style={{ backgroundColor: '#203649', borderRadius: 16 }}>
        <SpatialPlot points={points} matches={matches} low={low} high={high} selected={point?.location_id ?? ''}
          onSelect={p => select(keyOf(p))} />
        <View style={{ padding: 14, gap: 10 }}>
          <View style={s.row}>
            <Choice label="▶ Play" active={playing} disabled={!ready || playing} press={() => setPlaying(true)} />
            <Choice label="Ⅱ Pause" disabled={!playing} press={() => setPlaying(false)} />
            <Text style={{ color: 'white' }}>{ready && dates
              ? points[0].target_date + '  ·  ' + (position + 1) + ' of ' + dates.length
              : timeline?.error ? 'Timeline unavailable' : 'Loading timeline…'}</Text>
          </View>
          {ready && dates && <DateTrack frames={dates} position={position} seek={seekDate} />}
        </View>
      </View> :
        <CoastalMap cells={cells} selectedKey={point ? keyOf(point) : null} onSelect={select} />}
      {points && <LocationTable filters={filters} points={points} selected={point?.location_id ?? ''} operational={operational}
        onSelect={p => { setPlaying(false); select(keyOf(p)); }} />}
      {point && <View style={s.card}>
        <Text style={s.heading}>CHL history · {landmark(point)[0]} · {point.location_id}</Text>
        {dates?.length ? <LocationHistory key={mode + point.location_id} frames={dates} point={point} operational={operational}
          onSelectDate={i => { select(keyOf(point)); seekDate(i); }} />
          : <Text>{timeline?.error ?? (dates ? 'No forecast history available' : 'Loading forecast history…')}</Text>}
      </View>}
      {point && <View style={s.card}>
        <Text style={s.heading}>{point.location_id} · {point.predicted_chl.toFixed(3)} mg/m³ · {point.productivity_category} productivity</Text>
        <Text>Interval {point.lower_chl.toFixed(3)}–{point.upper_chl.toFixed(3)} mg/m³</Text>
        <Text>{point.latitude.toFixed(4)}° N · {point.longitude.toFixed(4)}° E</Text>
        {operational && (point.references == null ? <Text>Validation data unavailable</Text> :
          point.references.length === 0 ? <Text>Awaiting satellite reference</Text> :
          point.references.map(r => <View key={r.product + ':' + r.version}>
            <Text>Copernicus {r.product} · {r.version} · {r.reference_chl.toFixed(4)} mg/m³ · {r.reference_category}</Text>
            <Text>Forecast minus reference {r.signed_error > 0 ? '+' : ''}{r.signed_error.toFixed(4)} mg/m³</Text>
          </View>))}
        {point.actual_chl_reference != null && <Text>Reference {point.actual_chl_reference.toFixed(3)} mg/m³</Text>}
        <View style={s.row}>
          <Choice label="Simple" active={!scientific} press={() => setScientific(false)} />
          <Choice label="Scientific" active={scientific} press={() => setScientific(true)} />
        </View>
        {detail?.data ? <>
          <Text style={{ lineHeight: 22 }}>{scientific ? detail.data.scientific_explanation : detail.data.simple_explanation}</Text>
          <ShapCharts data={detail.data} />
          <Text>Explanation source · {detail.data.explanation_provenance}</Text>
        </> : <Text>{detail?.error ?? 'Loading explanation…'}</Text>}
      </View>}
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
