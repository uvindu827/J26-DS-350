import { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { breakdown, featureName, type Contributions } from './shap-analysis';
import { CompareDays, FeatureRow, Waterfall } from './ShapInterpretation';

export type { Contributions } from './shap-analysis';
type Entry = [string, number];
const color = (value: number) => value >= 0 ? '#ef9651' : '#4bb6df';
const signed = (value: number) => (value > 0 ? '+' : '') + value.toExponential(7);

type Plot = {
  react: (node: HTMLDivElement, data: object[], layout: object, config: object) => Promise<unknown>;
  purge: (node: HTMLDivElement) => void;
};
let library: Promise<Plot> | undefined;
function loadPlot() {
  return library ??= new Promise<Plot>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/chl/plotly-2.35.2.min.js';
    script.onload = () => {
      const plot = (window as Window & { Plotly?: Plot }).Plotly;
      if (plot) resolve(plot);
      else reject(new Error('Plotly unavailable'));
    };
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

function Bars({ title, entries }: { title: string; entries: Entry[] }) {
  const node = useRef<HTMLDivElement>(null);
  const [fallback, setFallback] = useState(Platform.OS !== 'web');
  useEffect(() => {
    const target = node.current;
    if (fallback || !target) return;
    let active = true;
    let instance: Plot | undefined;
    loadPlot().then(plot => {
      if (!active) return;
      instance = plot;
      const labels = entries.map(([name]) => featureName(name)
        .replace('Sea surface temperature','SST').replace('Sea surface salinity','SSS')
        .replace(' days earlier','d lag').replace(' day earlier','d lag')
        .replace('-day standard deviation','d SD').replace('-day mean','d mean'));
      return plot.react(target, [{
        type: 'bar', orientation: 'h', y: labels, x: entries.map(([,v]) => v),
        marker: { color: entries.map(([,v]) => color(v)) },
        customdata: entries.map(([name])=>name),
        hovertemplate: '%{y}<br>%{customdata}<br>Signed SHAP %{x:+.7g}<extra></extra>',
      }], {
        paper_bgcolor: '#304b60', plot_bgcolor: '#304b60', font: { color: '#e9f2fa' },
        margin: { l: 120, r: 20, t: 8, b: 55 },
        xaxis: { title: 'Signed SHAP (log1p CHL)', zeroline: true, zerolinecolor: '#ffffff', rangemode: 'tozero', automargin: true },
        yaxis: { autorange: 'reversed', automargin: true, categoryorder: 'array', categoryarray: labels },
      }, { responsive: true, displaylogo: false });
    }).catch(() => { if (active) setFallback(true); });
    return () => { active = false; instance?.purge(target); };
  }, [entries, fallback]);
  const max = Math.max(...entries.map(([,v]) => Math.abs(v)), Number.EPSILON);
  return <View style={s.chart}>
    <Text style={s.title}>{title}</Text>
    {fallback ? <>
      {entries.map(([name,v]) => <View key={name}>
        <Text style={s.label}>{featureName(name)}  {signed(v)}</Text>
        <View style={{height:14, marginTop:4}}>
          <View style={{position:'absolute',left:'50%',height:14,width:1,backgroundColor:'white'}} />
          <View style={{height:12, width:`${50*Math.abs(v)/max}%`, backgroundColor:color(v),
            marginLeft:`${50+50*Math.min(v,0)/max}%`}} />
        </View>
      </View>)}
      <Text style={s.label}>Signed SHAP (log1p CHL)</Text>
    </> : <div ref={node} role="img" aria-label={title + '. ' + entries.map(([n,v]) => n+' '+signed(v)).join(', ')}
      style={{ width:'100%', height: entries.length === 5 ? 260 : 400 }} />}
  </View>;
}

export default function ShapCharts({ data }: { data: Contributions }) {
  const [expanded, setExpanded] = useState(false);
  const analysis = breakdown(data);
  const features = analysis.features;
  const grouped: Entry[] = analysis.steps.map(step=>[step.group,step.value]);
  if (!analysis.valid) {
    return <Text>Complete SHAP contributions unavailable for this forecast.</Text>;
  }
  return <>
    <Text style={{lineHeight:21}}>Orange raises the prediction and blue lowers it relative to the baseline of {data.base_value_log1p.toFixed(6)} on the log1p CHL scale. These contributions describe model behaviour, not causation.</Text>
    <Waterfall key={[data.issue_date,data.location_id,data.forecast_horizon].join('/')} data={data} analysis={analysis}/>
    <CompareDays data={data}/>
    <Bars title="Grouped contributions (net signed sums)" entries={grouped} />
    <Bars title="Top 12 individual feature contributions" entries={features.slice(0,12)} />
    <TouchableOpacity accessibilityRole="button" accessibilityState={{expanded}} onPress={() => setExpanded(!expanded)}>
      <Text style={{color:'#087F83',fontWeight:'700',paddingVertical:8}}>{expanded ? 'Hide' : 'Show'} all 69 feature contributions</Text>
    </TouchableOpacity>
    {expanded && features.map(entry => <FeatureRow key={entry[0]} entry={entry} data={data} precise/>)}
  </>;
}

const s = StyleSheet.create({
  chart: {backgroundColor:'#304b60',borderRadius:12,padding:12,gap:8},
  title: {color:'#e9f2fa',fontSize:16,textAlign:'center',fontWeight:'600'},
  label: {color:'#e9f2fa',fontSize:13},
});
