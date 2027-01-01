import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useGlobalSearchParams, usePathname } from 'expo-router';
import api from '../services/api';
import { dashboard } from './dashboard-styles';
import { landmark, useLocationFilters } from './LocationTable';
import { cellKey, useHistoricalLocations, type HistoricalCell } from './historical-locations';

const empty: HistoricalCell[] = [];

function useSelection() {
  const path = usePathname();
  const active = path === '/historical' || path === '/analysis';
  const params = useGlobalSearchParams<{ date?: string; latitude?: string; longitude?: string }>();
  const [chosen, setDate] = useState(() => active && params.date && validISODate(params.date) ? params.date : '');
  const [key, setKey] = useState<string | null>(() => {
    const latitude = Number(params.latitude), longitude = Number(params.longitude);
    return active && Number.isFinite(latitude) && Number.isFinite(longitude) ? cellKey({ latitude, longitude }) : null;
  });
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const date = chosen || availableDates[availableDates.length - 1] || '';
  const [dateError, setDateError] = useState('');
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ date: string; cells: HistoricalCell[]; error?: string }>();
  const current = result?.date === date ? result : undefined;
  const cells = current?.cells ?? empty;
  const { points, filters } = useHistoricalLocations(cells);
  const analysisFilters = useLocationFilters(points);

  useEffect(() => {
    if (!active || availableDates.length) return;
    const controller = new AbortController();
    api.get<{ dates: string[] }>('/api/forecast/dates', { signal: controller.signal })
      .then(r => {
        if (controller.signal.aborted) return;
        const dates = r.data.dates.filter(validISODate).sort();
        setAvailableDates(dates);
        setDateError(dates.length ? '' : 'No historical dates available.');
      }).catch(() => {
        if (!controller.signal.aborted) setDateError('Could not load historical dates.');
      });
    return () => controller.abort();
  }, [active, availableDates.length, retry]);

  useEffect(() => {
    if (!active || !date || current) return;
    const controller = new AbortController();
    api.get<{ cells: HistoricalCell[] }>('/api/forecast/map', { params: { date }, signal: controller.signal })
      .then(r => {
        if (!controller.signal.aborted) setResult({ date, cells: r.data.cells });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ date, cells: [], error: 'Could not load coastal data. Check your connection and try again.' });
      });
    return () => controller.abort();
  }, [active, date, current]);

  const requested = points.find(p => cellKey(p) === key);
  // Keep the map's existing first-visible-cell fallback in sync with Analysis.
  const selected = filters.matches.find(p => p === requested) ?? filters.matches[0];
  function select(next: string) {
    const point = points.find(p => cellKey(p) === next);
    if (!point) return;
    const [town, region] = landmark(point);
    for (const f of [filters, analysisFilters]) {
      if (!town.toLowerCase().includes(f.search.trim().toLowerCase())) f.setSearch('');
      if (f.area !== 'All' && f.area !== region) f.setArea('All');
      if (f.productivity !== 'All' && f.productivity !== point.productivity_class) f.setProductivity('All');
    }
    setKey(next);
  }
  function loadDate(next: string) {
    if (next === date) return;
    if (selected) setKey(cellKey(selected));
    setDate(next);
  }
  // Productivity can change across dates even when the coordinates stay fixed.
  const category = requested?.productivity_class;
  const resetMap = filters.setProductivity, resetAnalysis = analysisFilters.setProductivity;
  useEffect(() => {
    if (!category) return;
    resetMap(previous => previous === category ? previous : 'All');
    resetAnalysis(previous => previous === category ? previous : 'All');
  }, [date, category, resetMap, resetAnalysis]);

  return { date, loadDate, availableDates, cells, points, filters, analysisFilters, selected, select,
    retryMap: () => setResult(undefined), dateError, reloadDates: () => { setDateError(''); setRetry(n => n + 1); },
    loading: !current && (!!date || !dateError), apiError: date ? current?.error : dateError };
}

const Selection = createContext<ReturnType<typeof useSelection> | null>(null);
export function HistoricalProvider({ children }: { children: ReactNode }) {
  const value = useSelection();
  return <Selection.Provider value={value}>{children}</Selection.Provider>;
}
export function useHistoricalSelection() {
  const value = useContext(Selection);
  if (!value) throw new Error('Missing historical selection provider');
  return value;
}

function validISODate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function shiftDate(value: string, delta: number) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}
function Btn({ title, onPress, active = false, disabled = false }: {
  title: string; onPress: () => void; active?: boolean; disabled?: boolean;
}) {
  return (
    <TouchableOpacity accessibilityRole="button" onPress={onPress} disabled={disabled}
      accessibilityState={{disabled}} style={[styles.button, active && styles.buttonActive, disabled && {opacity:0.45}]}>
      <Text style={[styles.buttonText, active && { color: '#FFFFFF' }]}>{title}</Text>
    </TouchableOpacity>
  );
}

export function HistoricalDateControls() {
  const { date, dateError, reloadDates, apiError, retryMap } = useHistoricalSelection();
  if (!date) return <View style={styles.panel}>
    <Text style={styles.muted}>{dateError || 'Loading latest historical date…'}</Text>
    {!!dateError && <Btn title="Retry" onPress={reloadDates} />}
  </View>;
  return <>
    <DateControls key={date} />
    {!!apiError && <Btn title="Retry coastal data" onPress={retryMap} />}
  </>;
}

function DateControls() {
  const { date, availableDates, loadDate, cells } = useHistoricalSelection();
  const [open, setOpen] = useState(false);
  const [dateInput, setDateInput] = useState(date);
  const first = availableDates[0];
  const last = availableDates[availableDates.length - 1];
  const [dateError, setDateError] = useState('');
  function applyDate() {
    const trimmed = dateInput.trim();
    if (!validISODate(trimmed)) {
      setDateError('Use a valid date in YYYY-MM-DD format.');
      return;
    }
    if (trimmed < first || trimmed > last) {
      setDateError(`Choose a date from ${first} to ${last}.`);
      return;
    }
    if (!availableDates.includes(trimmed)) {
      setDateError(`No records for ${trimmed}. Choose an available date in the calendar.`);
      return;
    }
    setDateError('');
    setDateInput(trimmed);
    loadDate(trimmed);
  }
  function changeDate(delta: number) {
    const shifted = shiftDate(date, delta);
    if (!availableDates.includes(shifted)) {
      setDateError(`No records for ${shifted}. Use “${delta < 0 ? 'Previous available' : 'Next available'}” to skip the gap.`);
      return;
    }
    setDateInput(shifted);
    setDateError('');
    loadDate(shifted);
  }
  function moveAvailable(delta: number) {
    const dates = availableDates;
    if (!dates.length) return;
    const pos = dates.indexOf(date);
    const nextIndex = pos < 0
      ? (delta > 0 ? dates.findIndex(x => x > date) : dates.reduce((acc, x, i) => x < date ? i : acc, -1))
      : pos + delta;
    if (nextIndex < 0 || nextIndex >= dates.length) return;
    setDateInput(dates[nextIndex]);
    loadDate(dates[nextIndex]);
    setDateError('');
  }

  return (
        <View style={styles.panel}>
          <View style={styles.header}>
            <View>
              <Text style={styles.kicker}>HISTORICAL DATE</Text>
              <Text style={styles.panelTitle}>{date}</Text>
              {!!cells.length && <Text style={styles.muted}>{cells[0].data_split === 'test' ? 'Test · XGBoost predictions and references' :
                (cells[0].data_split === 'train' ? 'Training' : 'Validation') + ' · Reference CHL only'}</Text>}
            </View>
            <View style={styles.controls}>
            <Btn title="−1 day" disabled={date <= first || !last || date > last} onPress={() => changeDate(-1)} />
            <TextInput accessibilityLabel="Date YYYY-MM-DD" value={dateInput}
              onChangeText={setDateInput} onSubmitEditing={applyDate}
              placeholder="YYYY-MM-DD" style={styles.dateInput} />
            {!!availableDates.length && <Btn title={open ? 'Close calendar' : 'Calendar'} active={open}
              onPress={() => setOpen(!open)} />}
            <Btn title="Apply date" onPress={applyDate} disabled={!first} active />
            <Btn title="+1 day" disabled={date >= last || !first || date < first} onPress={() => changeDate(1)} />
          </View>
          </View>
          {availableDates.length > 2000 && <View style={styles.controls}>
            <Text style={styles.muted}>Jump to start of</Text>
            <Btn title="Training" onPress={() => loadDate(availableDates[0])} />
            <Btn title="Validation" onPress={() => loadDate('2017-07-10')} />
            <Btn title="Test" onPress={() => loadDate('2021-10-05')} />
            <Btn title="Latest" onPress={() => loadDate(availableDates[availableDates.length-1])} />
          </View>}
          {open && <Calendar dates={availableDates} selected={date} choose={value => {
            setOpen(false);
            setDateError('');
            setDateInput(value);
            loadDate(value);
          }} />}
          {availableDates.length > 0 && (
            <View style={[styles.controls, styles.browse]}>
              <Text style={styles.muted}>Browse historical dates</Text>
              <Btn title="‹ Previous available" disabled={date <= first} onPress={() => moveAvailable(-1)} />
              <Btn title="Next available ›" disabled={date >= last} onPress={() => moveAvailable(1)} />
              <Text style={styles.muted}>{availableDates.length} dates in local historical data</Text>
            </View>
          )}
          {dateError ? <Text style={styles.error}>{dateError}</Text> : null}
          <Text style={styles.muted}>Archive · {availableDates[0]} to {availableDates[availableDates.length-1]} · Missing dates are left blank.</Text>
        </View>

  );
}
const referenceColors = {
  Available: { backgroundColor: '#C8F1DC', color: '#075B3E' },
  Pending: { backgroundColor: '#FFE4AB', color: '#804000' },
  Partial: { backgroundColor: '#E5DFFF', color: '#523C91' },
  Unavailable: { backgroundColor: '#DFE6EC', color: '#354B5C' },
};
export type ReferenceStatus = keyof typeof referenceColors;

export function Calendar({ dates, selected, choose, referenceStatus }: {
  dates: string[]; selected: string; choose: (value: string) => void;
  referenceStatus?: ReadonlyMap<string, ReferenceStatus>;
}) {
  const available = new Set(dates);
  const months = [...new Set(dates.map(d => d.slice(0, 7)))];
  const initial = months.findIndex(m => m >= selected.slice(0, 7));
  const [index, setIndex] = useState(initial < 0 ? months.length - 1 : initial);
  const month = months[index];
  const start = new Date(month + '-01T00:00:00Z');
  const offset = (start.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth()+1, 0)).getUTCDate();
  const title = start.toLocaleDateString('en-GB', { year: 'numeric', month: 'long', timeZone: 'UTC' });
  function arrow(delta: number, symbol: string, name: string) {
    const next = Math.max(0, Math.min(months.length - 1, index + delta));
    return <TouchableOpacity accessibilityRole="button" accessibilityLabel={name} disabled={next === index}
      onPress={() => setIndex(next)} style={[styles.arrow, next === index && { opacity: 0.3 }]}>
      <Text style={styles.buttonText}>{symbol}</Text>
    </TouchableOpacity>;
  }
  return <View style={styles.calendar}>
    <View style={styles.week}>
      {arrow(-12, '«', 'Back 12 available months')}
      {arrow(-1, '‹', 'Previous month')}
      <Text accessibilityLiveRegion="polite" style={[styles.buttonText, {flex:1,textAlign:'center'}]}>{title}</Text>
      {arrow(1, '›', 'Next month')}
      {arrow(12, '»', 'Forward 12 available months')}
    </View>
    <View style={styles.week}>
      {['Mo','Tu','We','Th','Fr','Sa','Su'].map(day =>
        <Text key={day} style={[styles.kicker, {flex:1,textAlign:'center'}]}>{day}</Text>)}
    </View>
    {Array.from({length: Math.ceil((count+offset)/7)}, (_, week) =>
      <View key={week} style={styles.week}>
        {Array.from({length:7}, (_, col) => {
          const day = week*7 + col + 1 - offset;
          if (day < 1 || day > count) return <View key={col} style={{flex:1}} />;
          const value = month + '-' + String(day).padStart(2,'0');
          const disabled = !available.has(value);
          const active = selected === value;
          const status = referenceStatus?.get(value);
          const tone = status && referenceColors[status];
          return <TouchableOpacity key={col} accessibilityRole="button"
            accessibilityLabel={'Select '+value+(status ? ', reference CHL '+status.toLowerCase() : '')}
            accessibilityState={{selected:active,disabled}} disabled={disabled} onPress={() => choose(value)}
            style={[styles.day, tone && {backgroundColor:tone.backgroundColor, marginHorizontal:1},
              active && (tone ? styles.selectedDay : styles.active), disabled && {opacity:0.3}]}>
            <Text style={[styles.buttonText, tone ? {color:tone.color} : active && {color:'white'}]}>{day}</Text>
          </TouchableOpacity>;
        })}
      </View>)}
    {referenceStatus && <View style={styles.controls}>
      <Text style={styles.buttonText}>Reference CHL</Text>
      {Array.from(new Set(referenceStatus.values())).map(status =>
        <Text key={status} style={[styles.legend, referenceColors[status]]}>{status}</Text>)}
    </View>}
    <Btn title="Latest available" onPress={() => choose(dates[dates.length-1])} />
  </View>;
}

const styles = StyleSheet.create({
  calendar: {width:'100%',maxWidth:380,alignSelf:'center',backgroundColor:'#F4F8FA',borderRadius:14,padding:10,gap:6,marginTop:14},
  week: {flexDirection:'row',alignItems:'center'},
  day: {flex:1,alignItems:'center',paddingVertical:10,borderRadius:9},
  selectedDay: {borderWidth:2,borderColor:'#102A43',paddingVertical:8},
  legend: {fontSize:13,fontWeight:'600',paddingHorizontal:8,paddingVertical:5,borderRadius:6},
  arrow: {padding:10,alignItems:'center',minWidth:32},
  ...dashboard,
  buttonActive: dashboard.active,
  controls: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  browse: { marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#DFE8ED' },
  dateInput: { backgroundColor: '#F5F9FA', borderWidth: 1, borderColor: '#DFE8ED', borderRadius: 9, color: '#102A43', paddingVertical: 11, paddingHorizontal: 13, fontSize: 14, minWidth: 155 },
  error: { color: '#BA443D', marginTop: 12, fontWeight: '600', fontSize: 13 },
});
