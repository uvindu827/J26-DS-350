import ExportButton from './ExportButton';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import api from '../services/api';
import CoastalMap from './CoastalMap';
import PublicationPanel from './PublicationPanel';
import ShapCharts, { type Contributions } from './ShapCharts';
import SurfaceControls, { useSurfaceSettings } from './SurfaceControls';

import LocationHistory from './LocationHistory';
import { Calendar, type ReferenceStatus } from './HistoricalSelection';
import LocationTable, { landmark, useLocationFilters, type Point } from './LocationTable';
type TimelineFrame = { mode: string; backfill: boolean; target: string; issue: string; day: number; points: Point[] };
type Explanation = Contributions & {
  simple_explanation: string; scientific_explanation: string; explanation_provenance: string;
};
const keyOf = (p: Pick<Point, 'latitude' | 'longitude'>) => p.latitude.toFixed(6) + ':' + p.longitude.toFixed(6);

function useArchive<T>(path: string, revision: number) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api.get<T>('/api/research/' + path, { signal: controller.signal })
      .then(r => {
        if (!controller.signal.aborted) setResult(previous =>
          previous?.path === path && JSON.stringify(previous.data) === JSON.stringify(r.data)
            ? previous : { path, data: r.data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult(previous => previous?.path === path && previous.data ? previous : { path, error: 'Forecast data unavailable. Check your connection and select Refresh.' });
      });
    return () => controller.abort();
  }, [path, revision]);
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

function DateTrack({ frames, position, seek, horizons }: {
  horizons: boolean;
  frames: TimelineFrame[]; position: number; seek: (index: number) => void;
}) {
  const last = frames.length - 1;
  const progress = `${100 * position / last}%` as const;
  const [width, setWidth] = useState(0);
  return <View>
    {Platform.OS === 'web' ?
      <input type="range" aria-label={horizons ? "Forecast horizon" : "Forecast target date"} aria-valuetext={frames[position].target}
        min={0} max={last} step={1} value={position} onChange={e => seek(Number(e.target.value))}
        style={{ width:'100%', margin:0, height:28, accentColor:'#61DECB', cursor:'pointer' }} /> :
      <Pressable accessibilityRole="adjustable" accessibilityLabel={horizons ? "Forecast horizon" : "Forecast target date"}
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

function targetLabel(issue: string | undefined, horizon: number) {
  if (!issue) return '…';
  const date = new Date(issue);
  date.setUTCDate(date.getUTCDate() + horizon);
  return date.toLocaleDateString('en-GB', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

const refreshInterval = 5 * 60_000;
const updateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo', day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function useForecastData(mode: 'latest' | 'archive') {
  type Snapshot = { mode: string; issues?: string[]; dates?: TimelineFrame[]; error?: string; revision: number; updatedAt?: number };
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [refreshing, setRefreshing] = useState(false);
  const refreshRef = useRef<(() => void) | null>(null);
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let loading = false;
    async function load() {
      if (loading || signal.aborted || AppState.currentState === 'background') return;
      loading = true;
      setRefreshing(true);
      try {
        const dates = await api.get<TimelineFrame[]>('/api/research/forecasts/dashboard', {
          signal, params: { view: mode }, timeout: 30000,
        });
        // Every complete issue owns its first target, even when later leads overlap.
        const issues = [...new Set(dates.data.map(f => f.issue))].reverse();
        if (signal.aborted) return;
        const updatedAt = Date.now();
        setSnapshot(previous => {
          const sameMode = previous?.mode === mode;
          return {
            mode, updatedAt, revision: (previous?.revision ?? 0) + 1,
            issues: sameMode && JSON.stringify(previous.issues) === JSON.stringify(issues)
              ? previous.issues : issues,
            dates: sameMode && JSON.stringify(previous.dates) === JSON.stringify(dates.data)
              ? previous.dates : dates.data,
          };
        });
      } catch {
        if (!signal.aborted) setSnapshot(previous => previous?.mode === mode && previous.dates
          ? { ...previous, error: 'Refresh failed. Showing previously loaded data.' }
          : { mode, revision: 0, error: 'Forecast data unavailable. Check your connection and select Refresh.' });
      } finally {
        loading = false;
        if (!signal.aborted) setRefreshing(false);
      }
    }
    refreshRef.current = load;
    void load();
    const timer = setInterval(load, refreshInterval);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void load();
    });
    return () => {
      refreshRef.current = null;
      controller.abort();
      clearInterval(timer);
      subscription.remove();
    };
  }, [mode]));
  return { archive: snapshot?.mode === mode ? snapshot : undefined, refreshing, refresh: () => refreshRef.current?.() };
}

export default function ResearchArchive() {
  const [latest, setLatest] = useState(true);
  const [spatial, setSpatial] = useState(true);
  const [pinnedIssue, setPinnedIssue] = useState<string>();
  const [day, setDay] = useState(1);
  const settings = useSurfaceSettings();
  const { setField } = settings;
  const [horizons,setHorizons] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [scientific, setScientific] = useState(false);
  const showLatest = useCallback(() => {
    setLatest(true);
    setField('Predicted CHL');
    setHorizons(false);
    setPinnedIssue(undefined);
    setDay(1);
    setCalendarOpen(false);
    setPlaying(false);
  }, [setField]);
  // Reset on tab entry only. Background refreshes must respect archive browsing.
  useFocusEffect(useCallback(() => {
    showLatest();
    return () => setPlaying(false);
  }, [showLatest]));
  const { archive, refreshing, refresh } = useForecastData(latest ? 'latest' : 'archive');
  const revision = archive?.revision ?? 0;
  const issueDates = archive?.issues;
  const dates = archive?.dates;
  // Follow the latest issue until the user browses a specific forecast.
  const index = pinnedIssue ? Math.max(0, issueDates?.indexOf(pinnedIssue) ?? -1) : 0;
  const issue = issueDates?.[index];
  const selectedIssue = dates?.find(f => f.issue === issue);
  const mode = selectedIssue?.mode;
  const operational = mode === 'prospective_operational';
  const prefix = '?mode=' + mode + '&issue_date=' + issue + '&horizon=';
  const query = prefix + day;
  const referenceStatus = useMemo(() => {
    const result = new Map<string, ReferenceStatus>();
    for (const { target, points, mode: frameMode } of dates ?? []) {
      const live = frameMode === 'prospective_operational';
      const count = points.filter(p => live
        ? p.references?.some(r => Number.isFinite(r.reference_chl))
        : Number.isFinite(p.actual_chl_reference)).length;
      const pending = live && points.every(p => Array.isArray(p.references));
      result.set(target, count === points.length ? 'Available' : count ? 'Partial'
        : pending ? 'Pending' : 'Unavailable');
    }
    return result;
  }, [dates]);
  // Archive dates use the latest issue for a target. Horizon playback must
  // instead retain all three leads from the same issue, including older ones.
  const byDay = useMemo(()=>dates?.filter(f=>f.issue===issue) ?? [],[dates,issue]);
  const fixed = spatial && horizons;
  const second = useArchive<Point[]>(issue && (fixed || day===2) && !byDay.some(f=>f.day===2)
    ? 'forecasts/frame'+prefix+2 : '',revision);
  const third = useArchive<Point[]>(issue && (fixed || day===3) && !byDay.some(f=>f.day===3)
    ? 'forecasts/frame'+prefix+3 : '',revision);
  const issueFrames = useMemo(()=>{
    const frames = [...byDay];
    if (selectedIssue) {
      for (const [lead, data] of [[2,second?.data],[3,third?.data]] as const) {
        if (data?.length) frames.push({...selectedIssue,day:lead,target:data[0].target_date,points:data});
      }
    }
    return frames.sort((a,b)=>a.day-b.day);
  },[byDay,selectedIssue,second?.data,third?.data]);
  const points = issueFrames.find(f=>f.day===day)?.points;
  const frame = day===2 ? second : third;
  const position = dates?.findIndex(f => f.target === points?.[0]?.target_date) ?? -1;
  const timeline = fixed ? issueFrames : dates;
  const cursor = fixed ? day-1 : position;
  const ready = position >= 0 && !!timeline && (fixed ? timeline.length===3 : timeline.length>1);
  useEffect(() => {
    if (!playing || !spatial || !ready || !dates || !issueDates) return;
    const tick = setTimeout(() => {
      if (fixed) {
        setPinnedIssue(latest ? undefined : issue);
        setDay(day % 3 + 1);
        return;
      }
      const next = dates[(position + 1) % dates.length];
      const nextIndex = issueDates.indexOf(next.issue);
      if (nextIndex < 0) return setPlaying(false);
      setPinnedIssue(latest ? undefined : next.issue);
      setDay(next.day);
    }, 2500);
    return () => clearTimeout(tick);
  }, [playing, spatial, ready, dates, issueDates, position, latest, fixed, issue, day]);
  function seekDate(i: number) {
    setHorizons(false);
    const target = dates?.[i];
    if (!target || !issueDates) return;
    const nextIndex = issueDates.indexOf(target.issue);
    if (nextIndex < 0) return;
    setPinnedIssue(latest ? undefined : target.issue);
    seek(target.day);
  }
  function seek(d: number) {
    setCalendarOpen(false);
    setPlaying(false);
    setDay(d);
  }
  const filters = useLocationFilters(points);
  const { matches } = filters;
  const point = matches.find(p => keyOf(p) === selected) ?? matches[0];
  const detail = useArchive<Explanation>(point ? 'explainability' + query +
    '&target_date=' + point.target_date + '&location_id=' + encodeURIComponent(point.location_id) : '', revision);
  const cells = useMapCells(matches);

  const mean = matches.length ? matches.reduce((sum, p) => sum + p.predicted_chl, 0) / matches.length : null;
  return <ScrollView style={{ backgroundColor: '#EEF4F6' }} contentContainerStyle={s.page}>
    <View style={s.split}>
      <View style={{ gap: 5 }}>
        <Text style={s.kicker}>WESTERN &amp; SOUTHERN SRI LANKA</Text>
        <Text accessibilityRole="header" style={s.title}>Three-day CHL forecast</Text>
        <View style={s.row}>
          <Text style={s.note} accessibilityLiveRegion="polite">
            Last updated {archive?.updatedAt ? updateTime.format(archive.updatedAt) + ' (Sri Lanka)' : '—'}
          </Text>
          <Choice label={refreshing ? 'Refreshing…' : 'Refresh'} disabled={refreshing} press={refresh} />
        </View>
        {archive?.updatedAt && archive.error ? <Text accessibilityRole="alert" style={s.note}>{archive.error}</Text> : null}
      </View>
      <View style={s.row}>
        <Choice label="Latest 3 days" active={latest} press={showLatest} />
        <Choice label="Forecast archive" active={!latest} press={() => { setPlaying(false); setCalendarOpen(false); setLatest(false); setHorizons(false); setPinnedIssue(undefined); setDay(1); }} />
      </View>
    </View>
    <View style={[s.card, { padding: 14 }]}>
      <View style={s.split}>
        <View style={s.row}>
          {!latest && <Choice label="‹ Older" disabled={index + 1 >= (issueDates?.length ?? 0)} press={() => { setPlaying(false); setPinnedIssue(issueDates?.[index + 1]); }} />}
          <Text style={s.issue}>Issued {issue ?? '…'}</Text>
          {!latest && <Choice label="Newer ›" disabled={!index} press={() => { setPlaying(false); setPinnedIssue(index === 1 ? undefined : issueDates?.[index - 1]); }} />}
          <Choice label={calendarOpen ? 'Close calendar' : 'Forecast calendar'} active={calendarOpen}
            disabled={!dates?.length || !issueDates?.length || position < 0}
            press={() => { setPlaying(false); setCalendarOpen(open => !open); }} />
        </View>
        <View style={{ flexDirection: 'row', gap: 6, flexGrow: 1, maxWidth: 480 }}>
          {[1, 2, 3].map(d => <TouchableOpacity key={d} accessibilityRole="button"
            accessibilityState={{ selected: day === d }} onPress={() => seek(d)}
            style={[s.day, day === d && s.active]}>
            <Text style={{ color: day === d ? '#C7F5EF' : '#486581', fontSize: 12 }}>Day {d}</Text>
            <Text style={{ color: day === d ? 'white' : '#12384B', fontWeight: '700', fontSize: 16 }}>{targetLabel(issue, d)}</Text>
          </TouchableOpacity>)}
        </View>
      </View>
      {calendarOpen && dates?.length && position >= 0 ? <View>
        <Text style={s.note}>Select a target date to see its latest available forecast and SHAP explanation.</Text>
        <Calendar key={String(mode) + dates[position].target} dates={dates.map(f => f.target)}
          referenceStatus={referenceStatus}
          selected={dates[position].target} choose={target => seekDate(dates.findIndex(f => f.target === target))} />
      </View> : null}
      {issue && <Text style={s.kicker}>{operational ? 'Operational forecast' :
        selectedIssue?.backfill ? 'Historical simulation · Retrospective backfill' : 'Historical simulation'}</Text>}
      <Text style={s.note}>{operational ? 'Published forecasts · Provisional intervals. Satellite references appear as they become available.'
        : 'Conditional simulation with exploratory intervals. References may not be independent observations.'}</Text>
      {issue && mode && <ExportButton dataset="forecast" label="Export full 3-day forecast + SHAP" params={{issue,mode}}/>}
      {operational && issue && <PublicationPanel issue={issue} revision={revision}/>}
    </View>
    {!points?.length ? <Text>{archive?.error ?? frame?.error ?? (dates?.length === 0 || points?.length === 0 ? 'No forecasts available for this selection.' : 'Loading archive…')}</Text> : <>
      <View style={s.split}>
        <View style={{ gap: 4 }}>
          <Text style={s.heading}>Chlorophyll-a · {points[0].target_date}</Text>
          <Text style={s.note}>{cells.length}{cells.length !== points.length ? ' of ' + points.length : ''} coastal locations{mean != null ? (spatial && settings.field!=='Predicted CHL' ? '  ·  Mean predicted CHL ' : '  ·  Mean CHL ') + mean.toFixed(3) + ' mg/m³' : ''}</Text>
        </View>
        <View style={s.row}>
          <Choice label="3D concentration" active={spatial} press={() => setSpatial(true)} />
          <Choice label="Coastal map" active={!spatial} press={() => { setPlaying(false); setSpatial(false); }} />
        </View>
      </View>
      {spatial && points ? <View style={{ backgroundColor: '#203649', borderRadius: 16 }}>
        <SurfaceControls settings={settings} points={points} matches={matches} frames={timeline ?? []}
          selected={point?.location_id ?? ''} onSelect={p => { setPlaying(false); select(keyOf(p)); }}
          horizons={fixed} changePlayback={value => { setPlaying(false); setHorizons(value); }} />
        <View style={{ padding: 14, gap: 10 }}>
          <View style={s.row}>
            <Choice label="▶ Play" active={playing} disabled={!ready || playing} press={() => setPlaying(true)} />
            <Choice label="Ⅱ Pause" disabled={!playing} press={() => setPlaying(false)} />
            <Text style={{ color: 'white' }}>{ready && timeline
              ? points[0].target_date + '  ·  ' + (fixed ? 'Day ' : '') + (cursor + 1) + ' of ' + timeline.length
              : archive?.error || second?.error || third?.error ? 'Timeline unavailable' : 'Loading timeline…'}</Text>
          </View>
          {ready && timeline && <DateTrack frames={timeline} position={cursor} horizons={fixed} seek={fixed ? i=>seek(i+1) : seekDate} />}
        </View>
      </View> :
        <CoastalMap cells={cells} selectedKey={point ? keyOf(point) : null} onSelect={select} />}
      {points && <LocationTable filters={filters} points={points} selected={point?.location_id ?? ''} operational={operational}
        onSelect={p => { setPlaying(false); select(keyOf(p)); }} />}
      {point && <View style={s.card}>
        <Text style={s.heading}>CHL history · {landmark(point)[0]} · {point.location_id}</Text>
        {dates?.length ? <LocationHistory key={String(latest) + point.location_id + dates.length} frames={dates} point={point} operational={operational}
          onSelectDate={i => { select(keyOf(point)); seekDate(i); }} />
          : <Text>{archive?.error ?? (dates ? 'No forecast history available' : 'Loading forecast history…')}</Text>}
      </View>}
      {point && <View style={s.card}>
        <Text style={s.kicker}>SHAP EXPLANATION · {landmark(point)[0]}</Text>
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
  page: { width: '100%', maxWidth: 1120, alignSelf: 'center', paddingHorizontal: 14, paddingTop: 22, gap: 16, paddingBottom: 60 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  split: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  kicker: { fontSize: 12, letterSpacing: 1.4, fontWeight: '700', color: '#08726F' },
  issue: { fontSize: 15, fontWeight: '700', color: '#164461' },
  note: { fontSize: 14, lineHeight: 20, color: '#486581' },
  day: { flex: 1, alignItems: 'center', backgroundColor: '#EDF4F6', paddingVertical: 8, borderRadius: 10, gap: 3 },
  chip: { paddingHorizontal: 11, paddingVertical: 11, backgroundColor: '#DDEBEF', borderRadius: 9 },
  active: { backgroundColor: '#066E71' },
  title: { fontSize: 28, color: '#102A43', fontWeight: '800' },
  heading: { fontSize: 18, color: '#164461', fontWeight: '700' },
  card: { backgroundColor: 'white', borderRadius: 16, padding: 20, gap: 12 },
});
