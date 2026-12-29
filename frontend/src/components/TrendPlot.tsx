import { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Text as Label } from 'react-native-svg';

export const DAY = 86400000;
export type Sample = number | null;
export type Series = { name: string; color: string; values: Sample[]; unit: string };
const numeric = (n: Sample): n is number => n !== null && Number.isFinite(n);

// Use calendar indices so leap years and unequal month lengths stay adjacent.
function timeIndex(key: string) {
  if (key.length === 4) return Number(key);
  if (key.length === 7) return Number(key.slice(0,4))*12 + Number(key.slice(5));
  return Date.parse(key)/DAY;
}

export function movement(chl: Sample[], factor: Sample[], dates: string[]) {
  let together = 0, opposite = 0, flat = 0, pairs = 0;
  for (let i = 0; i < dates.length; i++) {
    const a = chl[i], b = factor[i], prevA = chl[i-1], prevB = factor[i-1];
    if (!numeric(a) || !numeric(b)) continue;
    pairs++;
    if (!numeric(prevA) || !numeric(prevB) || timeIndex(dates[i])-timeIndex(dates[i-1]) !== 1) continue;
    const product = (a-prevA)*(b-prevB);
    if (product > 0) together++;
    else if (product < 0) opposite++;
    else flat++;
  }
  return { together, opposite, flat, pairs };
}

function normalize(values: Sample[]) {
  const valid = values.filter(numeric);
  const min = Math.min(...valid), max = Math.max(...valid);
  return values.map(v => !numeric(v) ? null : min === max ? 0.5 : (v-min)/(max-min));
}

export function TrendPlot({ coverage, dates, series, cursor, inspect, relative = false, height = 182 }: {
  coverage?: string; dates: string[]; series: Series[]; cursor: number; inspect: (index: number) => void;
  relative?: boolean; height?: number;
}) {
  const [width, setWidth] = useState(0);
  const times = dates.map(timeIndex);
  const last = dates.length-1;
  const span = times[last]-times[0];
  const left = 59, right = 15, top = 12, bottom = height-30;
  const x = (i: number) => span ? left + (times[i]-times[0])/span*(width-left-right) : width/2;
  const lines = series.map(s => relative ? normalize(s.values) : s.values);
  const valid = lines.flat().filter(numeric);
  if (!valid.length) return <Text style={styles.note}>No values available for this period.</Text>;
  const min = Math.min(...valid), max = Math.max(...valid);
  const pad = Math.max((max-min)*0.08, 0.002);
  const low = relative ? 0 : series[0].unit === 'mg/m³' ? Math.max(0, min-pad) : min-pad;
  const high = relative ? 1 : max+pad;
  const y = (n: number) => bottom-(n-low)/(high-low)*(bottom-top);
  const tickCount = Math.max(1, Math.min(last, Math.floor((width-left-right)/100)));
  function pick(offset: number) {
    inspect(times.reduce((best, _, i) => Math.abs(offset-x(i)) < Math.abs(offset-x(best)) ? i : best, 0));
  }
  const plot = width > 90 && <Svg width={width} height={height} pointerEvents="none">
    {[0,1,2,3,4].map(i => {
      const value = low+(high-low)*i/4;
      return <Line key={i} x1={left} x2={width-right} y1={y(value)} y2={y(value)} stroke="#DDE9ED" />;
    })}
    {[0,1,2,3,4].map(i => {
      const value = low+(high-low)*i/4;
      return <Label key={i} x={left-8} y={y(value)+4} fontSize={11} fill="#486581" textAnchor="end">
        {value.toFixed(high-low < 0.1 ? 3 : 2)}
      </Label>;
    })}
    {Array.from({ length: last ? tickCount+1 : 1 }, (_, n) => {
      const i = Math.round(n*last/tickCount);
      return <Label key={i} x={x(i)} y={height-8} fill="#486581" fontSize={11}
        textAnchor={!last ? 'middle' : i === last ? 'end' : i === 0 ? 'start' : 'middle'}>
        {dates[i].length < 10 ? dates[i] : new Date(dates[i]).toLocaleDateString('en-GB',span > 365 ? {month:'short', year:'numeric',timeZone:'UTC'} : {day:'numeric',month:'short',timeZone:'UTC'})}
      </Label>;
    })}
    <Line x1={x(cursor)} x2={x(cursor)} y1={top} y2={bottom} stroke="#66879B" strokeDasharray="4 3" />
    {lines.map((values,j) => {
      const path = values.map((v,i) => !numeric(v) ? '' :
        (!numeric(values[i-1]) || times[i]-times[i-1] > 1 ? 'M' : 'L') + x(i) + ' ' + y(v)).join(' ');
      return path.trim() ? <Path key={j} d={path} stroke={series[j].color} fill="none" strokeWidth={2.3}
        strokeLinejoin="round" strokeDasharray={j === 1 ? '7 3' : undefined} /> : null;
    })}
    {lines.flatMap((values,j) => values.map((v,i) => {
      if (!numeric(v)) return null;
      const isolated = (!numeric(values[i-1]) || times[i]-times[i-1] > 1)
        && (!numeric(values[i+1]) || times[i+1]-times[i] > 1);
      if (i !== cursor && last > 30 && !isolated) return null;
      return <Circle key={j+'-'+i} cx={x(i)} cy={y(v)} r={i === cursor ? 5 : 2.8}
        fill={series[j].color} stroke="white" />;
    }))}
  </Svg>;
  const name = series.map(s => s.name).join(' and ');
  return <View style={{gap:6,marginTop:12}}>
    <View style={styles.legend}>
      {series.map((s,i) => <Text key={s.name} style={{color:s.color,fontWeight:'700'}}>
        {i === 1 ? '┄ ' : '━ '}{s.name}  {s.values[cursor]?.toFixed(3) ?? '—'} {s.unit}
      </Text>)}
      <Text style={styles.note}>{dates[cursor]}{coverage ? ' · ' + coverage : ''}</Text>
    </View>
    <View style={{height}} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {Platform.OS === 'web' ?
        <div tabIndex={0} role="slider" aria-label={name+' date'} aria-valuemin={0} aria-valuemax={last}
          aria-valuenow={cursor} aria-valuetext={dates[cursor]} style={{cursor:'crosshair',height}}
          onPointerMove={e => pick(e.nativeEvent.offsetX)} onClick={e => pick(e.nativeEvent.offsetX)}
          onKeyDown={e => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              inspect(Math.max(0,Math.min(last,cursor+(e.key === 'ArrowLeft' ? -1 : 1))));
            }
          }}>{plot}</div> :
        <Pressable accessibilityLabel={name+' date'} onPress={e => pick(e.nativeEvent.locationX)}>{plot}</Pressable>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  legend: { flexDirection:'row',flexWrap:'wrap',gap:14,alignItems:'center' },
  note: {color:'#486581',fontSize:13},
});
