import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import api from '../services/api';
import { dashboard as d } from './dashboard-styles';
import { TrendPlot } from './TrendPlot';
import { longTermChl, type Observation } from './long-term-chl';

const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const signed = (v:number, digits=3) => (v>0?'+':'')+v.toFixed(digits);
const high='#A44413', low='#1764A0';
type History = ReturnType<typeof longTermChl>;
type Sensitivity = { threshold:number; setThreshold:(value:number)=>void };

export default function LongTermChl({latitude,longitude,...sensitivity}:Sensitivity & {latitude:number;longitude:number}) {
  const [history,setHistory] = useState<History>();
  const [failed,setFailed] = useState(false);
  const [retry,setRetry] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    api.get<{records:Observation[]}>('/api/forecast/analysis',{
      params:{latitude,longitude,date:'2025-12-31',days:10346},signal:controller.signal,
    }).then(({data})=>{
      if (controller.signal.aborted) return;
      const result = longTermChl(data.records);
      if (!result.used || !data.records.some(r=>r.date.startsWith('1997'))) throw Error('Incomplete archive');
      setHistory(result);
    }).catch(()=>{if (!controller.signal.aborted) setFailed(true);});
    return ()=>controller.abort();
  },[latitude,longitude,retry]);
  if (failed) return <Pressable accessibilityRole="button" onPress={()=>{setFailed(false);setRetry(n=>n+1);}}>
    <Text style={d.muted}>Full history unavailable. Tap to retry.</Text></Pressable>;
  return history ? <Report {...history} {...sensitivity}/> : <ActivityIndicator color="#066E71"/>;
}

function Report({rows,slope,used,threshold,setThreshold}:History & Sensitivity) {
  const [cursor,setCursor] = useState(rows.length-1);
  const [expanded,setExpanded] = useState(false);
  const current=rows[cursor];
  const flagged=rows.filter(r=>r.z!=null && Math.abs(r.z)>=threshold);
  const highs=flagged.filter(r=>r.z! > 0);
  const lows=flagged.filter(r=>r.z! < 0);
  const dates=rows.map(r=>r.date);
  return <View style={{gap:12,marginTop:12}}>
    <Text style={d.muted}>Reference CHL · September 1997 – December 2025. This view always uses the full archive for the selected location, independently of the comparison filters below.</Text>
    <View style={s.wrap}>
      <View style={[s.card,{flexBasis:230}]}>
        <Text style={d.kicker}>TREND PER DECADE</Text>
        <Text style={s.metric}>{slope==null?'—':signed(slope,4)} mg/m³</Text>
        <Text style={s.note}>Linear trend after removing calendar-month averages</Text>
      </View>
      {[{count:highs.length, direction:'above',color:high},{count:lows.length,direction:'below',color:low}].map(({count,direction,color})=>
        <View key={direction} style={[s.card,{flexBasis:210}]}>
          <Text style={[d.kicker,{color}]}>{direction.toUpperCase()} AVERAGE</Text>
          <Text style={[s.metric,{color}]}>{count} {count===1?'month':'months'}</Text>
          <Text style={s.note}>At least {threshold} standard deviations {direction} average</Text>
        </View>)}
    </View>
    <Text style={d.panelTitle}>Monthly CHL and trailing 12-month mean</Text>
    <Text style={s.note}>{used} of {rows.length} months meet the 80% daily coverage rule. The rolling mean requires 12 consecutive qualifying months. The slope is descriptive and does not establish statistical significance.</Text>
    <TrendPlot dates={dates} cursor={cursor} inspect={setCursor} height={255}
      series={[{name:'Monthly CHL',color:'#087478',unit:'mg/m³',values:rows.map(r=>r.value)},
        {name:'12-month mean',color:'#6B46AB',unit:'mg/m³',values:rows.map(r=>r.rolling)}]}/>
    <Text style={d.panelTitle}>Unusual months</Text>
    <Text style={s.note}>Each monthly mean is compared with the same calendar month across qualifying years. The score is the difference divided by the sample standard deviation. Flags are exploratory, not significance tests.</Text>
    <View style={s.wrap}>
      {[1.5,2,3].map(t=><Pressable key={t} accessibilityRole="button" accessibilityState={{selected:threshold===t}}
        style={[d.button,threshold===t && d.active]} onPress={()=>setThreshold(t)}>
        <Text style={[d.buttonText,threshold===t && {color:'white'}]}>±{t} SD</Text>
      </Pressable>)}
    </View>
    <View style={s.card}>
      <Text style={d.kicker}>{current.date} · {current.count}/{current.expected} days · {current.years} baseline years</Text>
      <Text style={d.panelTitle}>{current.delta==null?'Insufficient coverage':signed(current.delta)+' mg/m³ from average'}</Text>
      <Text style={s.note}>Monthly CHL {current.value?.toFixed(3)??'—'} · {months[current.month]} average {current.avg?.toFixed(3)??'—'} mg/m³ · Score {current.z==null?'—':signed(current.z,2)+' SD'}</Text>
    </View>
    <Text style={s.note}>Select a flagged month to inspect its values. Orange indicates higher CHL and blue indicates lower CHL.</Text>
    {[highs,lows].map((list,i)=><View key={i} style={s.wrap}>
      <Text style={[d.buttonText,{color:i?low:high}]}>{i?'Below':'Above'}</Text>
      {!list.length && <Text style={s.note}>None at this threshold</Text>}
      {list.slice().sort((a,b)=>Math.abs(b.z!)-Math.abs(a.z!)).map(r=>
        <Pressable key={r.date} accessibilityRole="button" onPress={()=>setCursor(dates.indexOf(r.date))}
          style={[d.button,{backgroundColor:i?'#E4F2FC':'#FFF0E6'}]}>
          <Text style={[d.buttonText,{color:i?low:high}]}>{r.date} · {signed(r.z!,2)}</Text>
        </Pressable>)}
    </View>)}
    <Pressable accessibilityRole="button" accessibilityState={{expanded}} style={d.button} onPress={()=>setExpanded(!expanded)}>
      <Text style={d.buttonText}>{expanded?'Hide':'Show'} monthly anomaly heatmap</Text>
    </Pressable>
    {expanded && <>
      <Text style={s.note}>Darker colors show larger departures. Outlines mark flagged months. Gray cells have insufficient coverage or fall outside the archive.</Text>
      <ScrollView horizontal>
        <View style={{gap:3}}>
          <View style={s.line}><Text style={s.year}>Year</Text>{months.map(m=><Text key={m} style={s.month}>{m}</Text>)}</View>
          {Array.from({length:29},(_,y)=><View key={y} style={s.line}>
            <Text style={s.year}>{1997+y}</Text>
            {months.map((m,j)=>{
              const index=y*12+j-8;
              const r=rows[index], z=r?.z;
              const strength=z==null?0:Math.min(1,Math.abs(z)/3);
              return <Pressable key={m} disabled={!r} accessibilityRole="button" accessibilityLabel={r?.date??m+' 1997 unavailable'}
                onPress={()=>setCursor(index)} style={[s.tile,{backgroundColor:z==null?'#DDE3E7':z<0?'rgba(23,100,160,'+strength+')':'rgba(164,68,19,'+strength+')',
                  borderColor:cursor===index?'#102A43':z!=null && Math.abs(z)>=threshold?'#3D5365':'transparent'}]}>
                <Text style={{fontSize:11,color:strength>.65?'white':'#102A43'}}>{z==null?'—':signed(z,1)}</Text>
              </Pressable>;
            })}
          </View>)}
        </View>
      </ScrollView>
    </>}
  </View>;
}

const s=StyleSheet.create({
  wrap:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',gap:8},
  card:{flexGrow:1,backgroundColor:'#F1F7F9',padding:14,borderRadius:12,gap:5},
  metric:{fontSize:21,fontWeight:'700',color:'#164461'},
  note:{fontSize:13,color:'#486581',lineHeight:19},
  line:{flexDirection:'row',gap:3,alignItems:'center'},
  month:{textAlign:'center',width:47,fontWeight:'600',color:'#164461'},
  year:{width:42,fontWeight:'600',color:'#164461'},
  tile:{width:47,height:31,alignItems:'center',justifyContent:'center',borderRadius:4,borderWidth:2},
});
