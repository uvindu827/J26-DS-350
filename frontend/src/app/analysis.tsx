import ExportButton from '../components/ExportButton';
import Relationships from '../components/Relationships';
import LongTermChl from '../components/LongTermChl';
import LocationTable, { landmark } from '../components/LocationTable';
import { cellKey as keyOf } from '../components/historical-locations';
import { dashboard } from '../components/dashboard-styles';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, TextInput, ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { HistoricalDateControls, useHistoricalSelection } from '../components/HistoricalSelection';
import { useRouter } from 'expo-router';
import { DAY, movement, TrendPlot, type Series } from '../components/TrendPlot';
import api from '../services/api';

type EnvKey = 'sst' | 'sss' | 'nitrate' | 'phosphate' | 'silicate';
type RecordItem = {
  date: string;
  predicted_chl_mg_m3: number | null;
  actual_chl_mg_m3: number | null;
  absolute_error_mg_m3: number | null;
  productivity_class: 'Low' | 'Medium' | 'High';
  environment: Record<EnvKey, number | null>;
};
type AnalysisResponse = {
  latitude: number; longitude: number; until_date: string;
  environment_units: 'standardized_model_features' | 'source_values';
  count: number; records: RecordItem[];
};
// Bucket by calendar period, weighting each available day equally.
function aggregate(records: RecordItem[], interval: string, usePredictions: boolean) {
  const groups = new Map<string, RecordItem[]>();
  for (const row of records) {
    const key = row.date.slice(0, interval === 'Monthly' ? 7 : 4);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  return Array.from(groups, ([date, rows]) => {
    const [year, month] = date.split('-').map(Number);
    const expected = month ? new Date(Date.UTC(year, month, 0)).getUTCDate()
      : (Date.UTC(year+1,0,1)-Date.UTC(year,0,1))/DAY;
    const reference = rows.filter(r => r.actual_chl_mg_m3 != null);
    const test = reference.filter(r => r.predicted_chl_mg_m3 != null);
    const sample = usePredictions ? test : reference;
    function mean(values: RecordItem[], read: (r: RecordItem) => number | null) {
      const valid = values.map(read).filter((n): n is number => n != null && Number.isFinite(n));
      return valid.length ? valid.reduce((sum,n) => sum+n,0)/valid.length : null;
    }
    const environment = {} as Record<EnvKey, number | null>;
    for (const {key} of VARIABLES) environment[key] = mean(sample, r => r.environment[key]);
    const coverage = (count: number) => count + '/' + expected + ' days' + (count < expected ? ' · partial' : '');
    return {
      date, environment, coverage: coverage(sample.length), testCoverage: coverage(test.length),
      actual_chl_mg_m3: mean(reference, r=>r.actual_chl_mg_m3),
      // The first test month and year also contain validation days.
      pairedReference: mean(test, r=>r.actual_chl_mg_m3),
      predicted_chl_mg_m3: mean(test, r=>r.predicted_chl_mg_m3),
      absolute_error_mg_m3: mean(test, r=>r.absolute_error_mg_m3),
    };
  });
}

const COLORS = { actual: '#066E71', predicted: '#AF520E', env: '#6645AC' };
// Units recorded in the historical NetCDF preparation notebook.
const sourceUnits: Record<EnvKey, string> = {
  sst: '°C', sss: '10⁻³', nitrate: 'mmol/m³', phosphate: 'mmol/m³', silicate: 'mmol/m³',
};
const VARIABLES: {key: EnvKey; label: string}[] = [
  { key: 'sst', label: 'Sea surface temperature (SST)' },
  { key: 'sss', label: 'Sea surface salinity (SSS)' },
  { key: 'nitrate', label: 'Nitrate (NO₃)' },
  { key: 'phosphate', label: 'Phosphate (PO₄)' },
  { key: 'silicate', label: 'Silicate (Si)' },
];
function Panel({ children, compact }: {children: React.ReactNode; compact?: boolean}) {
  return <View style={[styles.panel, compact && { flex: 1 }]}>{children}</View>;
}
function Choices({ title, items, value, change }: {
  title: string; items: string[]; value: string; change: (v: string) => void;
}) {
  return <View style={{ gap: 7 }}>
    <Text style={styles.caption}>{title}</Text>
    <View style={styles.options}>
      {items.map(item => <TouchableOpacity key={item} accessibilityRole="button"
        accessibilityState={{ selected: value === item }} onPress={() => change(item)}
        style={[styles.button, value === item && styles.active]}>
        <Text style={[styles.buttonText, value === item && { color: 'white' }]}>{item}</Text>
      </TouchableOpacity>)}
    </View>
  </View>;
}

function AnalysisHeader({ showBack = false }: { showBack?: boolean }) {
  const router = useRouter();
  return <View style={styles.header}>
    <View>
      <Text style={styles.kicker}>HISTORICAL CHL AND OCEAN CONDITIONS</Text>
      <Text accessibilityRole="header" style={styles.title}>Research analysis</Text>
    </View>
    {showBack && <TouchableOpacity onPress={() => router.navigate('/historical')}
      accessibilityRole="button" style={styles.button}>
      <Text style={styles.buttonText}>‹ Back to coastal map</Text>
    </TouchableOpacity>}
  </View>;
}

export default function AnalysisScreen() {
  const { date, selected, points, analysisFilters, select, apiError, loading, availableDates, loadDate } = useHistoricalSelection();
  const [showTable, setShowTable] = useState(false);
  const [showTrends, setShowTrends] = useState(false);
  const [threshold, setThreshold] = useState(2);
  const [coverage,setCoverage] = useState('Include partial seasons');
  const [interval, setIntervalChoice] = useState('Daily');
  const [period, setPeriod] = useState('90 days');
  const [factor, setFactor] = useState(VARIABLES[0].label);
  const [source, setSource] = useState('Reference CHL');
  const [view, setView] = useState('Separate scales');
  const [start, setStart] = useState('');
  const first = availableDates[0] || date;
  const from = period === 'Custom' ? start : first;
  const validRange = /^\d{4}-\d{2}-\d{2}$/.test(from) && Number.isFinite(Date.parse(from))
    && new Date(from).toISOString().slice(0,10) === from && from >= first && from <= date;
  const days = period.endsWith('days') ? Math.min(parseInt(period,10), 1 + (Date.parse(date)-Date.parse(first))/DAY) :
    validRange ? 1 + (Date.parse(date)-Date.parse(from))/DAY : 0;
  const latest = availableDates[availableDates.length-1];
  return <ScrollView style={styles.screen} contentContainerStyle={{ paddingBottom: 35 }}>
    <View style={styles.body}>
      <AnalysisHeader showBack />
      <HistoricalDateControls />
      <Panel>
        <View style={styles.header}>
          <View>
            <Text style={styles.kicker}>SELECTED COASTAL CELL</Text>
            {selected && <>
              <Text style={styles.panelTitle}>{landmark(selected).join(' · ')} · {selected.location_id}</Text>
              <Text style={styles.muted}>{selected.latitude.toFixed(4)}° N · {selected.longitude.toFixed(4)}° E</Text>
            </>}
          </View>
          {!!points.length && <TouchableOpacity accessibilityRole="button" accessibilityState={{expanded:showTable}}
            style={styles.button} onPress={() => setShowTable(!showTable)}>
            <Text style={styles.buttonText}>{showTable ? 'Hide location table' : 'Change location'}</Text>
          </TouchableOpacity>}
        </View>
        {!points.length && <Text style={styles.muted}>{apiError ?? (loading ? 'Loading locations…' : 'No cells on this date.')}</Text>}
        {!!points.length && (showTable || !selected) && <LocationTable points={points} filters={analysisFilters}
          operational={false} analysis selected={selected?.location_id ?? ''} onSelect={p => select(keyOf(p))} />}
      </Panel>
      {selected && <>
        <Panel>
          <View style={styles.header}>
            <View>
              <Text style={styles.kicker}>REFERENCE CHL · 1997–2025</Text>
              <Text style={styles.panelTitle}>Long-term trend and anomalies</Text>
            </View>
            <TouchableOpacity accessibilityRole="button" accessibilityState={{expanded:showTrends}}
              style={styles.button} onPress={()=>setShowTrends(!showTrends)}>
              <Text style={styles.buttonText}>{showTrends?'Hide trends':'Explore trends'}</Text>
            </TouchableOpacity>
          </View>
          {showTrends && <ExportButton dataset="analysis" label="Export trends and anomalies" params={{lat:selected.latitude,lon:selected.longitude,end:"2025-12-31",days:10346,interval:"Trend",threshold}}/>}
          {showTrends && <LongTermChl key={keyOf(selected)} latitude={selected.latitude} longitude={selected.longitude}
            threshold={threshold} setThreshold={setThreshold}/>}
        </Panel>
        <Panel>
          <View style={{gap:16}}>
            <View style={styles.header}>
              <Text style={styles.panelTitle}>Compare CHL with ocean conditions</Text>
              {latest && latest !== date && <TouchableOpacity accessibilityRole="button" style={styles.button} onPress={() => loadDate(latest)}>
                <Text style={styles.buttonText}>Use latest historical date · {latest}</Text>
              </TouchableOpacity>}
            </View>
            <Choices title={'Period ending ' + date} value={period} change={setPeriod} items={['7 days','30 days','90 days','365 days','All history','Custom']} />
            {period === 'Custom' && <>
              <Text style={styles.muted}>Start date · {first} to {date}</Text>
              <TextInput accessibilityLabel="Start date" placeholder="YYYY-MM-DD" value={start} onChangeText={setStart} style={styles.button}/>
              {!days && <Text style={styles.notice}>Enter a valid start date within the archive.</Text>}
            </>}
            <Choices title="Aggregation" value={interval} change={setIntervalChoice} items={['Daily','Monthly','Yearly','Seasonal']} />
            {interval === 'Seasonal' && <Choices title="Season coverage" items={['Include partial seasons','Complete seasons only']} value={coverage} change={setCoverage}/>}
            <Choices title="Environmental factor" value={factor} change={setFactor} items={[...VARIABLES.map(v=>v.label),'All factors']} />
            <View style={[styles.options,{columnGap:32}]}>
              <Choices title="Compare against" value={selected.predicted_chl == null ? 'Reference CHL' : source} change={setSource} items={selected.predicted_chl == null ? ['Reference CHL'] : ['Reference CHL','Predicted CHL']} />
              {interval !== 'Seasonal' && <Choices title="Chart view" value={view} change={setView} items={['Separate scales','Overlay trends']} />}
            </View>
          </View>
        </Panel>
        {days > 0 && <ExportButton dataset="analysis" label="Export analysis · all factors" params={{lat:selected.latitude,lon:selected.longitude,end:date,days,interval,complete:coverage==="Complete seasons only",predicted:selected.predicted_chl != null && source==="Predicted CHL",factor,view}}/>}
        {days > 0 && <LocationAnalysis key={keyOf(selected) + date + days} lat={selected.latitude} lon={selected.longitude}
          date={date} coverage={coverage} interval={interval} days={days} factor={factor} source={selected.predicted_chl == null ? 'Reference CHL' : source} relative={view === 'Overlay trends'} />}
      </>}
    </View>
  </ScrollView>;
}

function LocationAnalysis({ coverage, interval, lat, lon, date, days, factor, source, relative }: {
  coverage: string; interval: string; lat: number; lon: number; date: string; days: number; factor: string; source: string; relative: boolean;
}) {
  const [retry, setRetry] = useState(0);
  const [hover, setHover] = useState<string>();
  const [data, setData] = useState<AnalysisResponse | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const {width} = useWindowDimensions();
  const isWide = width >= 940;
  useEffect(() => {
    const controller = new AbortController();
    api.get<AnalysisResponse>('/api/forecast/analysis', {
      params: { date, latitude: lat, longitude: lon, days }, signal: controller.signal,
    }).then(r => { if (!controller.signal.aborted) setData(r.data); })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load this analysis. Check your connection and try again.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); };
  }, [lat, lon, date, days, retry]);
  const cutoff = Date.parse(date) - (days-1)*DAY;
  const daily = useMemo(() => data?.records.filter(r => Date.parse(r.date) >= cutoff && r.date <= date) ?? [], [data, cutoff, date]);
  const grouped = useMemo(() => interval === 'Daily' || interval === 'Seasonal' ? null :
    aggregate(daily, interval, source === 'Predicted CHL'), [daily, interval, source]);
  const records = grouped ?? daily;
  const relationships = useMemo(() => {
    const predicted = source === 'Predicted CHL';
    const sample = records.filter(r => (predicted ? r.predicted_chl_mg_m3 : r.actual_chl_mg_m3) != null);
    return {
      dates: sample.map(r=>r.date),
      variables: [
        {name:source, unit:'mg/m³', values:sample.map(r=>predicted ? r.predicted_chl_mg_m3 : r.actual_chl_mg_m3)},
        ...VARIABLES.map(v=>({name:v.label, unit:data?.environment_units==='source_values'?sourceUnits[v.key]:'z',
          values:sample.map(r=>r.environment[v.key])})),
      ],
    };
  }, [records, source, data]);
  const dates = records.map(r => r.date);
  const cursor = hover && dates.includes(hover) ? dates.indexOf(hover) : dates.length-1;
  const shared = { dates, cursor, coverage: grouped?.[cursor]?.coverage, inspect: (i: number) => setHover(dates[i]) };
  const actual: Series = { name:'Reference CHL', color:COLORS.actual, unit:'mg/m³', values:records.map(r=>r.actual_chl_mg_m3) };
  const predicted: Series = { name:'Predicted CHL', color:COLORS.predicted, unit:'mg/m³', values:records.map(r=>r.predicted_chl_mg_m3) };
  const chl = source === actual.name ? actual : predicted;
  const errors = records.map(r=>r.absolute_error_mg_m3);
  const valid = daily.map(r=>r.absolute_error_mg_m3).filter((n): n is number => n != null);
  const mae = valid.length ? valid.reduce((a,b)=>a+b,0)/valid.length : null;
  if (loading) return <Panel><ActivityIndicator color="#066E71" /><Text style={styles.muted}>Loading historical analysis…</Text></Panel>;
  if (error) return <Panel><Text style={styles.error}>{error}</Text>
    <TouchableOpacity accessibilityRole="button" style={styles.button}
      onPress={() => { setLoading(true); setError(''); setRetry(n => n + 1); }}>
      <Text style={styles.buttonText}>Retry analysis</Text>
    </TouchableOpacity>
  </Panel>;
  if (!records.length) return <Panel><Text style={styles.muted}>No records in this period.</Text></Panel>;
  if (interval === 'Seasonal') return <SeasonalComparison coverage={coverage} daily={daily} source={source} factor={factor}
    original={data?.environment_units === 'source_values'} />;
  return <>
    <View>
      <Text style={styles.kicker}>HISTORICAL COMPARISON</Text>
      <Text style={styles.panelTitle}>{new Date(cutoff).toISOString().slice(0,10)} – {date} · {daily.length} of {days} days available</Text>
      {grouped && <Text style={styles.muted}>{grouped.length} calendar {interval === 'Monthly' ? 'months' : 'years'} · {interval} means use available days within the selected range. Partial periods include fewer days than the full calendar period. {source === 'Predicted CHL' ? 'Environmental means use matching test days.' : ''}</Text>}
      {grouped && records.length === 1 && <Text style={styles.notice}>Choose a longer period or finer aggregation to see a trend.</Text>}
      {!grouped && records.length === 1 && <Text style={styles.notice}>Only one date is available. Choose a later historical date above to see changes over time.</Text>}
      <Text style={styles.muted}>Hover or tap a chart to inspect the same date across all charts. Gaps show missing data.</Text>
      <Text style={styles.muted}>{data?.environment_units === 'source_values' ? 'Environmental values use the original dataset scale. Predictions and errors are available only for test dates.' : 'Environmental values are standardized model inputs (z-scores).'}</Text>
      {relative && <Text style={styles.notice}>Each line uses its own scale from 0 (lowest) to 1 (highest) over paired dates. A constant line sits at 0.5. Compare timing and direction. The labels show original CHL values and factor values.</Text>}
    </View>
    <Relationships key={factor+interval+source} {...relationships} interval={interval}
      initial={Math.max(1,VARIABLES.findIndex(v=>v.label===factor)+1)}/>
    {VARIABLES.filter(v=>factor === 'All factors' || factor === v.label).map(v=>{
      const env: Series = { name:v.label, color:COLORS.env, unit:data?.environment_units === 'source_values' ? sourceUnits[v.key] : 'z', values:records.map(r=>r.environment?.[v.key] ?? null) };
      const { pairs, together, opposite, flat } = movement(chl.values,env.values,dates);
      const compared = together + opposite + flat;
      const paired = [chl,env].map(s=>({...s,values:s.values.map((n,i)=>chl.values[i] == null || env.values[i] == null ? null : n)}));
      return <Panel key={v.key}>
        <Text style={styles.kicker}>{pairs} PAIRED {interval === 'Daily' ? 'DATES' : interval === 'Monthly' ? 'MONTHS' : 'YEARS'}</Text>
        <Text style={styles.panelTitle}>{source} and {v.label}</Text>
        {compared > 0 ? <View style={styles.summary}>
          <Text style={styles.caption}>How often did they move together?</Text>
          <View style={{flexDirection:'row',height:8,borderRadius:4,overflow:'hidden'}}>
            {[together,opposite,flat].map((n,i)=>n > 0 && <View key={i} style={{flex:n,backgroundColor:['#087F83','#7354B5','#8499A6'][i]}} />)}
          </View>
          <View style={styles.options}>
            <Text style={{color:'#066E71'}}>↗↗ Same direction · {together}</Text>
            <Text style={{color:'#6645AC'}}>↗↘ Opposite directions · {opposite}</Text>
            <Text style={{color:'#486581'}}>At least one unchanged · {flat}</Text>
          </View>
          <Text style={styles.small}>Compared {compared} consecutive {interval.toLowerCase()} changes. Moving together does not establish cause and effect.</Text>
        </View> : <Text style={styles.muted}>Two consecutive periods with both values are needed to compare direction.</Text>}
        {relative ? (pairs ? <TrendPlot {...shared} series={paired} relative height={250}/> :
          <Text style={styles.muted}>No paired values available.</Text>) : <>
          <TrendPlot {...shared} series={[chl]} />
          <TrendPlot {...shared} series={[env]} />
        </>}
      </Panel>;
    })}
    {valid.length > 0 && <>
    <View>
      <Text style={styles.kicker}>MODEL PERFORMANCE</Text>
      <Text style={styles.panelTitle}>How close were the XGBoost predictions?</Text>
      <Text style={styles.muted}>Historical test results only. Summary statistics use individual test days. These comparisons do not measure operational forecasts or explain feature contributions.</Text>
    </View>
    <View style={{flexDirection:isWide ? 'row':'column',gap:12}}>
      <Panel compact={isWide}><Text style={styles.kicker}>TEST SAMPLES</Text><Text style={styles.metric}>{valid.length}</Text><Text style={styles.muted}>{valid.length} dates with error values</Text></Panel>
      <Panel compact={isWide}><Text style={styles.kicker}>MEAN ABSOLUTE ERROR</Text><Text style={styles.metric}>{mae?.toFixed(3) ?? '—'}</Text><Text style={styles.muted}>mg/m³ · average difference</Text></Panel>
      <Panel compact={isWide}><Text style={styles.kicker}>LARGEST ABSOLUTE ERROR</Text><Text style={styles.metric}>{valid.length ? Math.max(...valid).toFixed(3) : '—'}</Text><Text style={styles.muted}>mg/m³ · largest difference</Text></Panel>
    </View>
    <Panel>
      <Text style={styles.panelTitle}>Reference versus predicted CHL{grouped ? " · matched test days" : ""}</Text>
      <TrendPlot {...shared} coverage={grouped?.[cursor]?.testCoverage} series={[grouped ? {...actual,values:grouped.map(r=>r.pairedReference)} : actual,predicted]} height={245}/>
    </Panel>
    <Panel>
      <Text style={styles.panelTitle}>{grouped ? interval + ' mean absolute error' : 'Absolute prediction error over time'}</Text>
      <Text style={styles.muted}>Lower values mean the prediction was closer to the reference.</Text>
      <TrendPlot {...shared} coverage={grouped?.[cursor]?.testCoverage} series={[{name:grouped ? 'Mean absolute error' : 'Absolute error',color:'#B04157',values:errors,unit:'mg/m³'}]} />
    </Panel>
    </>}
    <Text style={styles.footer}>FishGuard AI · historical CHL analysis · SHAP explanations for published forecasts are available in the Forecast tab.</Text>
  </>;
}
// Notebook 31.9E. Months are zero-based, relative to the season's ending year.
const seasons = [
  { name:'Northeast monsoon', months:'Dec–Feb', start:-1, end:2, color:'#16669F' },
  { name:'First inter-monsoon', months:'Mar–Apr', start:2, end:4, color:'#884DB0' },
  { name:'Southwest monsoon', months:'May–Sep', start:4, end:9, color:'#087468' },
  { name:'Second inter-monsoon', months:'Oct–Nov', start:9, end:11, color:'#AB5115' },
];

function seasonalGroups(daily: RecordItem[], predicted: boolean) {
  const years = new Map<number, RecordItem[][]>();
  for (const row of daily) {
    const chl = predicted ? row.predicted_chl_mg_m3 : row.actual_chl_mg_m3;
    if (chl == null || !Number.isFinite(chl)) continue;
    const month = Number(row.date.slice(5,7)) - 1;
    const year = Number(row.date.slice(0,4)) + (month === 11 ? 1 : 0);
    const index = month === 11 ? 0 : seasons.findIndex(s => month < s.end);
    if (!years.has(year)) years.set(year, seasons.map(() => []));
    years.get(year)![index].push(row);
  }
  return Array.from(years, ([year, groups]) => ({
    year: String(year),
    groups: groups.map((rows, i) => {
      const {start,end} = seasons[i];
      const expected = (Date.UTC(year,end,1) - Date.UTC(year,start,1))/DAY;
      return {rows, expected, complete:rows.length === expected};
    }),
  }));
}

function SeasonalComparison({coverage, daily, source, factor, original}: {
  coverage: string; daily: RecordItem[]; source: string; factor: string; original: boolean;
}) {
  const [hover,setHover] = useState('');
  const predicted = source === 'Predicted CHL';
  const groups = useMemo(() => seasonalGroups(daily,predicted), [daily,predicted]);
  const completeOnly = coverage === 'Complete seasons only';
  const selected = useMemo(() => groups.filter(y => y.groups.some(g =>
    completeOnly ? g.complete : g.rows.length > 0)), [groups,completeOnly]);
  const dates = selected.map(y => y.year);
  const cursor = dates.includes(hover) ? dates.indexOf(hover) : dates.length-1;
  const metrics = useMemo(() => {
    const fields = [
      {name:source, unit:'mg/m³', read:(r:RecordItem) => predicted ? r.predicted_chl_mg_m3 : r.actual_chl_mg_m3},
      ...VARIABLES.map(v=>({
        name:v.label, unit:original ? sourceUnits[v.key] : 'z', read:(r:RecordItem)=>r.environment[v.key],
      })),
    ];
    return fields.map(field => ({
      ...field,
      series: seasons.map(({name,color},i) => {
        const values = selected.map(y => {
          const group = y.groups[i];
          if (!group.rows.length || (completeOnly && !group.complete)) return null;
          const samples = group.rows.map(field.read);
          if (samples.some(n=>n == null || !Number.isFinite(n))) return null;
          return samples.reduce<number>((sum,n)=>sum+(n ?? 0),0)/samples.length;
        });
        const valid = values.filter((n): n is number => n != null);
        const mean = valid.length ? valid.reduce((sum,n)=>sum+n,0)/valid.length : null;
        return {name,color,unit:field.unit,values,mean};
      }),
    }));
  },[selected,source,predicted,original,completeOnly]);
  const relationships = useMemo(() => {
    const periods = selected.flatMap((year,i)=>year.groups.flatMap((group,j)=>
      group.rows.length && (!completeOnly || group.complete) ? [{i,j,date:seasons[j].name+' · '+year.year}] : []));
    return {
      dates: periods.map(p=>p.date),
      variables: metrics.map(m=>({name:m.name,unit:m.unit,values:periods.map(p=>m.series[p.j].values[p.i])})),
    };
  },[selected,completeOnly,metrics]);
  const counts = seasons.map((_,i) => {
    const present = groups.map(y=>y.groups[i]).filter(g=>g.rows.length);
    const full = present.filter(g=>g.complete).length;
    return {full,partial:present.length-full};
  });
  return <>
    <Panel>
      <Text style={styles.kicker}>SEASONAL COMPARISON · SRI LANKA</Text>
      <Text style={styles.panelTitle}>{daily[0].date} – {daily[daily.length-1].date}</Text>
      <Text style={styles.muted}>December belongs to the following year’s Northeast monsoon. Each season is averaged over available days, then each year contributes equally to its seasonal mean.</Text>
      {predicted && <Text style={styles.notice}>All variables use days with test predictions only.</Text>}
      <Text style={styles.muted}>Partial seasons have missing days or extend outside the selected dates. Use All history to compare long-term patterns.</Text>
      <View style={[styles.options,{marginTop:12}]}>
        {seasons.map((s,i)=><View key={s.name} style={styles.seasonCard}>
          <Text style={{color:s.color,fontWeight:'700'}}>{s.name}</Text>
          <Text style={styles.caption}>{s.months}</Text>
          <Text style={styles.small}>{counts[i].full} complete · {counts[i].partial} partial</Text>
        </View>)}
      </View>
      {dates.length > 0 && <Text style={styles.muted}>Bars show means across the selected years. Inspect a point on any chart to compare that year across variables. Each variable has its own scale.</Text>}
    </Panel>
    {!!dates.length && <Relationships key={factor+source+coverage} {...relationships} interval="Seasonal"
      initial={Math.max(1,VARIABLES.findIndex(v=>v.label===factor)+1)}/>}
    {!dates.length ? <Text style={styles.notice}>No seasons meet this selection. Expand the date range or include partial seasons.</Text> :
      metrics.filter(m=>m.name===source || factor==='All factors' || factor===m.name).map(({name,unit,series})=>{
        const min = Math.min(0,...series.map(s=>s.mean ?? 0));
        const scale = Math.max(0,...series.map(s=>s.mean ?? 0)) - min || 1;
        return <Panel key={name}>
          <Text style={styles.panelTitle}>{name} · {unit}</Text>
          <View style={{gap:11,marginVertical:16}}>
            {series.map(s=><View key={s.name}>
              <View style={styles.header}>
                <Text style={styles.caption}>{s.name}</Text>
                <Text style={{color:s.color,fontWeight:'700'}}>{s.mean == null ? 'No data' : s.mean.toFixed(3)}</Text>
              </View>
              <View style={styles.seasonTrack}>
                <View style={{height:9,borderRadius:5,backgroundColor:s.color,marginLeft:`${100*(Math.min(0,s.mean ?? 0)-min)/scale}%`,width:`${100*Math.abs(s.mean ?? 0)/scale}%`}}/>
              </View>
            </View>)}
          </View>
          <Text style={styles.kicker}>SEASON MEANS BY ENDING YEAR</Text>
          <TrendPlot dates={dates} series={series} cursor={cursor} inspect={i=>setHover(dates[i])} height={230}/>
          <Text style={styles.small}>{selected[cursor].groups.map((g,i)=>g.rows.length && (!completeOnly || g.complete)
            ? seasons[i].months+' '+g.rows.length+'/'+g.expected+' days' : '').filter(Boolean).join(' · ')}</Text>
        </Panel>;
      })}
  </>;
}

const styles=StyleSheet.create({
  ...dashboard,
  seasonCard:{flexGrow:1,flexBasis:185,borderRadius:10,padding:12,gap:4,backgroundColor:'#F2F7F9'},
  seasonTrack:{marginTop:5,height:9,borderRadius:5,backgroundColor:'#EAF1F5'},
  notice: { color: '#34566A', fontSize: 14, lineHeight: 21, marginTop: 12, backgroundColor: '#DDEBEF', padding: 12, borderRadius: 9 },
  error:{color:'#BA443D',fontSize:14,fontWeight:'700'},
  metric:{color:'#066E71',fontSize:29,fontWeight:'800',marginTop:6},
  caption:{fontWeight:'700',color:'#164461'},
  small:{fontSize:13,lineHeight:18,color:'#486581'},
  options:{flexDirection:'row',flexWrap:'wrap',gap:8},
  summary:{marginVertical:12,padding:14,gap:9,backgroundColor:'#F2F7F9',borderRadius:12},
});
