import { memo, useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Line, Path, Text as Label } from 'react-native-svg';
import { dashboard } from './dashboard-styles';

export type Variable = { name: string; unit: string; values: (number | null)[] };
const labels = ['CHL','SST','SSS','NO₃','PO₄','Si'];
type Point = { x:number; y:number; date:string };

// Online centered sums avoid cancellation for small changes in temperature and salinity.
function pearson(a: Variable, b: Variable) {
  let n=0, mx=0, my=0, xx=0, yy=0, xy=0;
  a.values.forEach((x,i)=>{
    const y=b.values[i];
    if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) return;
    n++;
    const dx=x-mx, dy=y-my;
    mx+=dx/n;
    my+=dy/n;
    xx+=dx*(x-mx);
    yy+=dy*(y-my);
    xy+=dx*(y-my);
  });
  return n < 3 || xx <= 0 || yy <= 0 ? null : Math.max(-1,Math.min(1,xy/Math.sqrt(xx*yy)));
}

function tint(r:number|null) {
  if (r == null) return '#EDF1F4';
  const end = r < 0 ? [163,64,19] : [0,99,102];
  return 'rgb('+end.map(c=>Math.round(248+(c-248)*Math.abs(r))).join(',')+')';
}

export default memo(function Relationships({variables,dates,initial,interval}:{
  variables:Variable[]; dates:string[]; initial:number; interval:string;
}) {
  const [pair,setPair]=useState([0,initial]);
  const [y,x]=pair;
  const matrix=useMemo(()=>variables.map(a=>variables.map(b=>pearson(a,b))),[variables]);
  const points=useMemo(()=>{
    const result:Point[]=[];
    dates.forEach((date,i)=>{
      const a=variables[x].values[i], b=variables[y].values[i];
      if (a!=null && b!=null && Number.isFinite(a) && Number.isFinite(b)) result.push({x:a,y:b,date});
    });
    return result;
  },[dates,variables,x,y]);
  const wide=useWindowDimensions().width>=950;
  const r=matrix[y][x];
  return <View style={dashboard.panel}>
    <Text style={dashboard.kicker}>RELATIONSHIPS · {interval.toUpperCase()} · {variables[0].name.toUpperCase()}</Text>
    <View style={{flexDirection:wide?'row':'column',gap:22}}>
      <View style={wide?{width:385}:undefined}>
        <Text style={dashboard.panelTitle}>Pearson correlation matrix</Text>
        <Text style={dashboard.muted}>Select a cell to plot the pair. The full matrix includes all five environmental factors.</Text>
        <View style={{marginVertical:10,gap:3}}>
          <View style={s.row}><View style={s.cell}/>{labels.map(l=><Text key={l} style={s.label}>{l}</Text>)}</View>
          {matrix.map((row,i)=><View key={i} style={s.row}>
            <Text style={s.label}>{labels[i]}</Text>
            {row.map((v,j)=>{
              const active=(i===y && j===x) || (i===x && j===y);
              const value=v==null?'—':v.toFixed(2);
              return <Pressable key={j} accessibilityRole="button" disabled={i===j}
                accessibilityState={{selected:active,disabled:i===j}}
                accessibilityLabel={labels[i]+' and '+labels[j]+', '+value}
                onPress={()=>setPair(i===0||j===0?[0,i||j]:[i,j])}
                style={[s.cell,{backgroundColor:tint(v),borderColor:active?'#102A43':'transparent'}]}>
                <Text adjustsFontSizeToFit numberOfLines={1} style={{fontSize:wide?13:11,fontWeight:'600',color:Math.abs(v??0)>.62?'white':'#102A43'}}>{value}</Text>
              </Pressable>;
            })}
          </View>)}
        </View>
        <View style={s.row}>{[-1,-.75,-.5,-.25,0,.25,.5,.75,1].map(v=><View key={v} style={{flex:1,height:8,backgroundColor:tint(v)}}/>)}</View>
        <View style={dashboard.header}>{['−1 Opposite','0 No linear link','+1 Together'].map(l=><Text key={l} style={s.note}>{l}</Text>)}</View>
      </View>
      <View style={wide?{flex:1,minWidth:0}:undefined}>
        <Text style={dashboard.panelTitle}>{variables[y].name} vs {variables[x].name}</Text>
        <Text style={dashboard.muted}>Pearson r = {r?.toFixed(3) ?? '—'} · {points.length} paired observation{points.length===1?'':'s'}</Text>
        {points.length>0 && <Scatter key={x+'-'+y} points={points} a={variables[x]} b={variables[y]}/>}
        {r==null && <Text style={dashboard.muted}>Correlation requires at least three paired observations and variation in both variables.</Text>}
      </View>
    </View>
    <Text style={dashboard.muted}>Each point represents {interval==='Daily'?'one day':interval==='Seasonal'?'one season in one year':'one '+(interval==='Monthly'?'month':'year')+'’s mean'}. Only periods with the selected CHL source are included. Shared seasonality can influence correlation. Correlation alone does not establish cause.</Text>
  </View>;
});

function Scatter({points,a,b}:{points:Point[]; a:Variable; b:Variable}) {
  const [width,setWidth]=useState(0);
  const [focus,setFocus]=useState<number>();
  const chart=useMemo(()=>{
    function bounds(k:'x'|'y'){
      const values=points.map(p=>p[k]);
      const lo=Math.min(...values), hi=Math.max(...values);
      const pad=(hi-lo)*.04 || .01;
      return [lo-pad,hi+pad];
    }
    const [left,right]=bounds('x'), [low,high]=bounds('y');
    const dots=points.map(p=>({x:56+(width-81)*(p.x-left)/(right-left),y:220-204*(p.y-low)/(high-low)}));
    // One SVG path keeps the full daily archive interactive without thousands of elements.
    const path=dots.map(p=>'M'+p.x.toFixed(1)+' '+p.y.toFixed(1)+'h0.1').join('');
    return {left,right,low,high,dots,path};
  },[points,width]);
  const item=focus==null?null:points[focus];
  const dot=focus==null?null:chart.dots[focus];
  function inspect(x:number,y:number) {
    let distance=Infinity, index=0;
    chart.dots.forEach((p,i)=>{
      const d=(p.x-x)**2+(p.y-y)**2;
      if(d<distance){distance=d;index=i;}
    });
    setFocus(index);
  }
  const plot=width>100 && <Svg width={width} height={248} pointerEvents="none">
        {[0,.25,.5,.75,1].map(t=><Line key={t} x1={56} x2={width-25} y1={220-204*t} y2={220-204*t} stroke="#DBE7EE"/>)}
        {[0,.25,.5,.75,1].map(t=><Label key={t} x={50} y={224-204*t} textAnchor="end" fontSize={11} fill="#486581">{(chart.low+t*(chart.high-chart.low)).toFixed(3)}</Label>)}
        {(width<360?[0,.5,1]:[0,.25,.5,.75,1]).map(t=><Label key={t} x={56+t*(width-81)} y={239} textAnchor="middle" fontSize={11} fill="#486581">{(chart.left+t*(chart.right-chart.left)).toFixed(3)}</Label>)}
        <Path d={chart.path} fill="none" stroke="#087477" strokeLinecap="round" strokeWidth={points.length>500?3:6} opacity={.75}/>
        {dot && <Circle cx={dot.x} cy={dot.y} r={6} fill="#C45319" stroke="white" strokeWidth={2}/>}
      </Svg>;
  return <View>
    <Text style={s.note}>Y · {b.name} ({b.unit})</Text>
    <View onLayout={e=>setWidth(e.nativeEvent.layout.width)}>
      {Platform.OS==='web' ?
        <button aria-label="Scatter plot" style={{width:'100%',height:248,background:'transparent',border:0,padding:0,cursor:'crosshair'}}
          onClick={e=>{
            const rect=e.currentTarget.getBoundingClientRect();
            inspect(e.clientX-rect.left,e.clientY-rect.top);
          }}>{plot}</button> :
        <Pressable accessibilityLabel="Scatter plot" onPress={e=>inspect(e.nativeEvent.locationX,e.nativeEvent.locationY)}>{plot}</Pressable>}
    </View>
    <Text style={[s.note,{textAlign:'center'}]}>X · {a.name} ({a.unit})</Text>
    <Text style={dashboard.muted}>{item?item.date+' · X '+item.x.toFixed(4)+' '+a.unit+' · Y '+item.y.toFixed(4)+' '+b.unit:'Select a point to inspect its period and values.'}</Text>
  </View>;
}

const s=StyleSheet.create({
  row:{flexDirection:'row',alignItems:'center',gap:2},
  label:{flex:1,textAlign:'center',fontSize:11,fontWeight:'700',color:'#164461'},
  cell:{flex:1,height:38,alignItems:'center',justifyContent:'center',borderRadius:5,borderWidth:2},
  note:{fontSize:12,color:'#486581',marginTop:6},
});
