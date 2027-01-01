import { useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { Point } from './LocationTable';
import SpatialPlot from './SpatialPlot';

type Field = 'Predicted CHL' | 'MY reference' | 'NRT reference';
type Frame = {points: Point[]};
type Props = {
  settings: ReturnType<typeof useSurfaceSettings>;
  points: Point[]; matches: Point[]; frames: Frame[]; selected: string;
  onSelect: (p: Point) => void;
  horizons: boolean; changePlayback: (fixed: boolean) => void;
};

function value(p: Point, field: Field) {
  if (field === 'Predicted CHL') return p.predicted_chl;
  if (field === 'MY reference' && p.actual_chl_reference != null) return p.actual_chl_reference;
  const product = field === 'MY reference' ? 'MY' : 'NRT';
  return p.references?.find(r => r.product === product)?.reference_chl ?? null;
}

function Toggle({title, options, active, choose}: {
  title: string; options: string[]; active: string; choose: (v: string) => void;
}) {
  return <View style={s.group}>
    <Text style={s.caption}>{title}</Text>
    <View style={s.row}>{options.map(label => <TouchableOpacity key={label} accessibilityRole="button"
      accessibilityState={{selected:active===label}} style={[s.button,active===label && s.active]}
      onPress={()=>choose(label)}>
      <Text style={[s.text,active===label && s.dark]}>{label}</Text>
    </TouchableOpacity>)}</View>
  </View>;
}

export function useSurfaceSettings() {
  const [open,setOpen] = useState(false);
  const [field,setField] = useState<Field>('Predicted CHL');
  const [continuous,setContinuous] = useState(false);
  const [adaptive,setAdaptive] = useState(false);
  const [markers,setMarkers] = useState(false);
  const [intervals,setIntervals] = useState(false);
  return { open,setOpen,field,setField,continuous,setContinuous,adaptive,setAdaptive,markers,setMarkers,intervals,setIntervals };
}

export default function SurfaceControls({settings,points,matches,frames,selected,onSelect,horizons,changePlayback}: Props) {
  const { open,setOpen,field,setField,continuous,setContinuous,adaptive,setAdaptive,markers,setMarkers,intervals,setIntervals } = settings;
  const predicted = field==='Predicted CHL';
  const bars = predicted && intervals;
  const scale = useMemo(() => {
    let low = Infinity, high = -Infinity, bottom = Infinity, top = -Infinity;
    for (const frame of adaptive ? [{points}] : [...frames,{points}]) {
      for (const p of frame.points) {
        const z = value(p,field);
        if (z==null || !Number.isFinite(z)) continue;
        low = Math.min(low,z);
        high = Math.max(high,z);
        bottom = Math.min(bottom,bars ? p.lower_chl : z);
        top = Math.max(top,bars ? p.upper_chl : z);
      }
    }
    return {low,high,bottom,top};
  },[adaptive,frames,points,field,bars]);

  const samples = useMemo(()=>points.map(p=>{
    const z = value(p,field);
    // Same frozen training thresholds as the scientific archive.
    const category = z==null ? null : z<0.2126709519 ? 'Low' : z>0.4330995018 ? 'High' : 'Medium';
    return {...p,z,category:predicted ? p.productivity_category : category};
  }),[points,field,predicted]);
  const ids = new Set(matches.map(p=>p.location_id));
  const available = samples.filter(p=>p.z!=null && Number.isFinite(p.z));
  const visible = available.filter(p=>ids.has(p.location_id));
  const partial = available.length<points.length;
  const focus = visible.find(p=>p.location_id===selected);
  const unavailable = field==='NRT reference' && points.some(p=>p.actual_chl_reference!=null)
    ? 'Historical simulations have MY references only.'
    : points.every(p=>p.references==null) ? 'Reference data unavailable.' : 'Reference CHL pending for this date.';
  const web = Platform.OS==='web';
  return <>
    <View style={s.panel}>
      <View style={[s.row,{justifyContent:'space-between'}]}>
        <Text style={s.text}>{field} · {adaptive ? 'Adaptive' : 'Global'} scale{bars?' · Intervals':''}</Text>
        <TouchableOpacity accessibilityRole="button" accessibilityState={{expanded:open}}
          onPress={()=>setOpen(!open)} style={s.button}><Text style={s.text}>{open?'Hide controls':'3D controls'}</Text></TouchableOpacity>
      </View>
      {open && <>
        <View style={[s.row,{gap:16}]}>
          <Toggle title="Surface field" options={['Predicted CHL','MY reference','NRT reference']} active={field} choose={v=>setField(v as Field)}/>
          <Toggle title="Playback" options={['Dates','Horizons']} active={horizons?'Horizons':'Dates'} choose={v=>changePlayback(v==='Horizons')}/>
          {web && <Toggle title="Marker color" options={['Productivity','Concentration']} active={continuous?'Concentration':'Productivity'} choose={v=>setContinuous(v==='Concentration')}/>}
          <Toggle title="Scale" options={['Global','Adaptive']} active={adaptive?'Adaptive':'Global'} choose={v=>setAdaptive(v==='Adaptive')}/>
          {web && <Toggle title="Geometry" options={['Surface + points','Points only']} active={markers?'Points only':'Surface + points'} choose={v=>setMarkers(v==='Points only')}/>}
          {predicted && <Toggle title="Prediction intervals" options={['Off','Show intervals']} active={bars?'Show intervals':'Off'} choose={v=>setIntervals(v==='Show intervals')}/>}
        </View>
        <Text style={s.caption}>Global uses the selected field across the timeline. Adaptive uses this frame. The surface interpolates between sample locations for visualization only.</Text>
        <Text style={s.caption}>MY = Multi-Year · NRT = Near-Real-Time. Filters use forecast classifications. SHAP explains predictions only.</Text>
      </>}
      {!predicted && <Text style={s.caption}>{available.length} of {points.length} reference values · {visible.length} visible{focus?' · '+focus.location_id+' '+focus.z!.toFixed(4)+' mg/m³':''}{partial && available.length?' · Incomplete grid, points only':''}</Text>}
      {bars && <Text style={s.caption}>Vertical bars show provisional forecast bounds in mg/m³.{focus?' '+focus.location_id+' · '+focus.lower_chl.toFixed(4)+'–'+focus.upper_chl.toFixed(4):''}</Text>}
    </View>
    {available.length ? <SpatialPlot points={samples} matches={visible} selected={selected} onSelect={onSelect}
      {...scale} continuous={continuous} markers={markers || partial} intervals={bars} field={field}/>
      : <View style={{padding:32,minHeight:220,justifyContent:'center'}}><Text style={s.text}>{unavailable}</Text>
        <TouchableOpacity accessibilityRole="button" onPress={()=>setField('Predicted CHL')}><Text style={s.caption}>Show predicted CHL →</Text></TouchableOpacity></View>}
  </>;
}

const s = StyleSheet.create({
  panel:{paddingHorizontal:14,paddingTop:12,gap:10},
  group:{gap:5},
  row:{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:6},
  caption:{color:'#BDEEE8',fontSize:13,lineHeight:19},
  text:{color:'white',fontWeight:'600',fontSize:14},
  button:{backgroundColor:'#385469',borderRadius:8,paddingHorizontal:11,paddingVertical:10},
  active:{backgroundColor:'#8DEADA'},
  dark:{color:'#102A43'},
});
