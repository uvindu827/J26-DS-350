import { useMemo, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Text as Label } from 'react-native-svg';
import type { Point } from './LocationTable';

type Frame = { target: string; points: Point[] };
const day = 86400000;
const colors = ['#087F83', '#C55012', '#6246B8', '#2267AD'];

export function historySeries(frames: Frame[], id: string, operational: boolean) {
  const rows = frames.map(f => f.points.find(p => p.location_id === id));
  const series = [{ name: 'Predicted', values: rows.map(p => p?.predicted_chl ?? null) }];
  if (operational || rows.some(p => p?.references?.length)) {
    const products = new Set(rows.flatMap(p => p?.references?.map(r => r.product) ?? []));
    for (const product of [...products].sort().reverse()) {
      series.push({ name: product + ' reference', values: rows.map(p =>
        p?.references?.find(r => r.product === product)?.reference_chl ?? null) });
    }
  }
  if (rows.some(p => p?.actual_chl_reference != null)) {
    series.push({ name: 'Historical reference', values: rows.map(p => p?.actual_chl_reference ?? null) });
  }
  return series;
}

export default function LocationHistory({ frames, point, operational, onSelectDate }: {
  frames: Frame[]; point: Point; operational: boolean; onSelectDate: (index: number) => void;
}) {
  const [width, setWidth] = useState(0);
  const [cursor, setCursor] = useState<number>();
  const series = useMemo(() => historySeries(frames, point.location_id, operational),
    [frames, point.location_id, operational]);
  const times = frames.map(f => Date.parse(f.target));
  const last = times.length - 1;
  const span = times[last] - times[0];
  const x = (i: number) => span ? 54 + (times[i] - times[0]) / span * (width - 90) : width / 2;
  const values = series.flatMap(s => s.values).filter((v): v is number => v != null);
  const min = Math.min(...values), max = Math.max(...values);
  const padding = Math.max((max - min) * 0.1, 0.001);
  const low = Math.max(0, min - padding), high = max + padding;
  const y = (v: number) => 194 - 176 * (v - low) / (high - low);
  const selected = Math.max(0, frames.findIndex(f => f.target === point.target_date));
  const active = cursor ?? selected;
  function nearest(offset: number) {
    return times.reduce((best, _, i) => Math.abs(x(i) - offset) < Math.abs(x(best) - offset) ? i : best, 0);
  }
  function choose(i: number) {
    setCursor(undefined);
    onSelectDate(i);
  }
  const ticks = Math.max(1, Math.min(last, Math.floor((width - 90) / 85)));
  const plot = width > 90 && <Svg width={width} height={230} pointerEvents="none">
    {[0,1,2,3,4].map(i => {
      const value = low + (high - low) * i / 4;
      return <Line key={i} x1={54} x2={width-36} y1={y(value)} y2={y(value)} stroke="#DAE5EC" />;
    })}
    {[0,1,2,3,4].map(i => <Label key={i} x={46} y={198-i*44} textAnchor="end" fill="#486581" fontSize={11}>
      {(low + (high-low)*i/4).toFixed(3)}
    </Label>)}
    {Array.from({ length: last ? ticks+1 : 1 }, (_, j) => {
      const i = Math.round(j * last / ticks);
      return <Label key={i} x={x(i)} y={217} fontSize={11} textAnchor="middle" fill="#486581">
        {new Date(times[i]).toLocaleDateString('en-GB', {day:'numeric',month:'short',timeZone:'UTC'})}
      </Label>;
    })}
    <Line x1={x(selected)} x2={x(selected)} y1={10} y2={194} stroke="#164461" />
    {active !== selected && <Line x1={x(active)} x2={x(active)} y1={10} y2={194} stroke="#829AB1" strokeDasharray="4 4" />}
    {series.map(({name,values}, j) => {
      const path = values.map((v,i) => v == null ? '' :
        (values[i-1] == null || times[i]-times[i-1] > day ? 'M' : 'L') + x(i) + ' ' + y(v)).join(' ');
      return <Path key={name} d={path} fill="none" stroke={colors[j]} strokeWidth={2} strokeDasharray={j ? '6 3' : undefined} />;
    })}
    {series.flatMap(({name,values}, j) => values.map((v,i) => v == null || (last > 45 && i !== active && values[i-1] != null && values[i+1] != null)
      ? null : <Circle key={name+i} cx={x(i)} cy={y(v)} r={i === active ? 5 : 3} fill={colors[j]} stroke="white" />))}
  </Svg>;
  return <>
    <Text style={{ color: '#486581' }}>{frames[0].target} – {frames[last].target} · Latest forecast per target date · mg/m³</Text>
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ height: 230 }}>
      {Platform.OS === 'web' ?
        <div role="slider" aria-label="CHL history date" tabIndex={0}
          aria-valuemin={0} aria-valuemax={last} aria-valuenow={selected} aria-valuetext={frames[selected].target}
          style={{ cursor: 'pointer', height: 230 }}
          onPointerMove={e => setCursor(nearest(e.nativeEvent.offsetX))}
          onPointerLeave={() => setCursor(undefined)}
          onClick={e => choose(nearest(e.nativeEvent.offsetX))}
          onKeyDown={e => {
            const keys: Record<string, number> = { ArrowLeft: selected-1, ArrowRight: selected+1,
              ArrowDown: selected-1, ArrowUp: selected+1, Home: 0, End: last };
            if (Object.hasOwn(keys, e.key)) {
              e.preventDefault();
              choose(Math.max(0, Math.min(last, keys[e.key])));
            }
          }}>{plot}</div> :
        <Pressable accessibilityRole="adjustable" accessibilityLabel="CHL history date"
          accessibilityValue={{ min: 0, max: last, now: selected, text: frames[selected].target }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={e => choose(e.nativeEvent.actionName === 'increment' ?
            Math.min(last, selected+1) : Math.max(0, selected-1))}
          onPress={e => choose(nearest(e.nativeEvent.locationX))}>{plot}</Pressable>}
    </View>
    <View style={{flexDirection:'row',flexWrap:'wrap',gap:16}}>
      <Text style={{fontWeight:'700',color:'#164461'}}>{frames[active].target}</Text>
      {series.map(({name,values}, j) => <Text key={name} style={{color:colors[j],fontWeight:'600'}}>
        ● {name} {values[active]?.toFixed(4) ?? '—'}
      </Text>)}
    </View>
    <Text style={{color:'#486581'}}>Click or tap a date to update the maps and table. Gaps indicate unavailable data.</Text>
  </>;
}
