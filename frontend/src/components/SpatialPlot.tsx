import { useEffect, useRef, useState } from 'react';
import { Platform, Text, TouchableOpacity, View } from 'react-native';
import Svg, { Circle, G, Line, Text as Label } from 'react-native-svg';

import type { Point } from './LocationTable';

type Sample = Point & { z: number | null; category: string | null };
const colors = { Low: '#3379B6', Medium: '#C27A13', High: '#00856E' };

type Props = {
  field: string; continuous: boolean; markers: boolean; intervals: boolean; bottom: number; top: number;
  low: number; high: number; points: Sample[]; matches: Sample[]; selected: string; onSelect: (p: Sample) => void;
};

export default function SpatialPlot(props: Props) {
  return Platform.OS === 'web' ? <MarineSurface {...props} /> : <ColumnPlot {...props} />;
}

function MarineSurface(props: Props) {
  const { points, matches, selected, onSelect, low, high, field, continuous, markers, intervals, bottom, top } = props;
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'chl-fallback') setFallback(true);
      if (event.data?.type === 'chl-location') {
        const point = matches.find(p => p.location_id === event.data.id);
        if (point) onSelect(point);
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [matches, onSelect]);
  useEffect(() => {
    if (ready) frame.current?.contentWindow?.postMessage(
      { type: 'chl-frame', records: points, visibleIds: matches.map(p => p.location_id), selected, low, high, field, continuous, markers, intervals, bottom, top }, window.location.origin);
  }, [points, matches, selected, low, high, field, continuous, markers, intervals, bottom, top, ready]);
  if (fallback) return <ColumnPlot {...props} />;
  return <iframe ref={frame} src="/chl/explorer.html" title="3D chlorophyll concentration"
    onLoad={() => setReady(true)} onError={() => setFallback(true)}
    style={{ width: '100%', height: 'clamp(420px, 65vh, 700px)', border: 0, borderRadius: 16 }} />;
}

function ColumnPlot({ points, matches, selected, onSelect, top: ceiling, field, intervals }: Props) {
  const [angle, rotate] = useState(-35);
  const a = angle * Math.PI / 180;
  const east = points.map(p => p.longitude);
  const north = points.map(p => p.latitude);
  const west = Math.min(...east), south = Math.min(...north);
  const width = Math.max(...east) - west, depth = Math.max(...north) - south;
  const scale = 420 / Math.hypot(width, depth);

  // Orthographic camera with a fixed elevation. North points away at zero rotation.
  function project(lon: number, lat: number) {
    const x = (lon - west - width / 2) * scale;
    const y = (lat - south - depth / 2) * scale;
    const distance = x * Math.sin(a) + y * Math.cos(a);
    return { x: 290 + x * Math.cos(a) - y * Math.sin(a), y: 274 - distance * .52 };
  }
  const samples = matches.map(p => ({ p, ...project(p.longitude, p.latitude) }))
    .sort((l, r) => l.y - r.y);
  const grid = Array.from({ length: 5 }, (_, i) => i / 4);
  return <View style={{ backgroundColor: '#F8FCFE', borderRadius: 16, padding: 12, gap: 8 }}>
    <Text style={{ color: '#164461', fontWeight: '700' }}>CHL concentration · mg/m³</Text>
    <View style={{ width:'100%', maxWidth:720, aspectRatio:580/430, alignSelf:'center' }}>
    <Svg width="100%" height="100%" viewBox="0 0 580 430">
      {grid.map(t => {
        const u = project(west + width*t, south), v = project(west + width*t, south+depth);
        const l = project(west, south+depth*t), r = project(west+width, south+depth*t);
        return <G key={t} stroke="#BDD4DF">
          <Line x1={u.x} y1={u.y} x2={v.x} y2={v.y}/>
          <Line x1={l.x} y1={l.y} x2={r.x} y2={r.y}/>
        </G>;
      })}
      {[[west+width/2,south, south+'° N'],[west+width/2,south+depth,(south+depth).toFixed(2)+'° N'],
        [west,south+depth/2,west+'° E'],[west+width,south+depth/2,(west+width).toFixed(3)+'° E']].map(([lon,lat,name]) => {
          const {x,y} = project(Number(lon),Number(lat));
          return <Label key={name} x={290+(x-290)*1.28} y={278+(y-274)*1.28}
            textAnchor="middle" fill="#456780" fontSize={14}>{name}</Label>;
        })}
      <Line x1={18} x2={18} y1={22} y2={162} stroke="#456780"/>
      {[0,.5,1].map(t => <Label key={t} x={25} y={166-140*t} fill="#456780" fontSize={14}>
        {(t*ceiling).toFixed(2)}</Label>)}
      {samples.map(({p,x,y}) => {
        const top = y - 140*(p.z ?? 0)/Math.max(ceiling,1e-6);
        const active = p.location_id === selected;
        const color = colors[p.category as keyof typeof colors];
        return <G key={p.location_id} onPress={() => onSelect(p)}>
          <Line x1={x} x2={x} y1={y} y2={top} stroke={active ? '#102A43' : color} strokeWidth={active ? 5 : 3} />
          {intervals && <Line x1={x} x2={x} y1={y-140*p.lower_chl/ceiling} y2={y-140*p.upper_chl/ceiling} stroke="#506b86" strokeWidth={2}/>}
          <Circle cx={x} cy={y} r={3} fill="#637F91"/>
          <Circle cx={x} cy={top} r={active ? 9 : 7} fill={color}
            stroke={active ? '#102A43' : 'white'} strokeWidth={active ? 3 : 1.5}/>
        </G>;
      })}
    </Svg>
    </View>
    <View style={{ flexDirection:'row', gap:16, flexWrap:'wrap' }}>
      {Object.entries(colors).map(([name,color]) => <Text key={name} style={{color,fontWeight:'700'}}>
        ● {name} {matches.filter(p => p.category === name).length}</Text>)}
    </View>
    <Text>Column view · Height shows {field} at each sampled coordinate.</Text>
    <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>
      {['↶ Rotate', 'Reset view', 'Rotate ↷'].map((label,i) => <TouchableOpacity key={label}
        accessibilityRole="button" onPress={() => rotate(i === 1 ? -35 : angle + (i-1)*20)}
        style={{backgroundColor:'#DBEDF3',padding:12,borderRadius:10}}><Text>{label}</Text></TouchableOpacity>)}
    </View>
  </View>;
}
