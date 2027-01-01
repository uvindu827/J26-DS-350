import { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import api from '../services/api';
import { breakdown, featureName, groups, lead, shift, source, type Contributions, type Group } from './shap-analysis';

type Analysis = ReturnType<typeof breakdown>;
const percent = (n:number): `${number}%` => `${n}%`;
const signed = (value:number) => (value>0?'+':'')+(value && Math.abs(value)<0.0001 ? value.toExponential(2) : value.toFixed(5));
const tone = (value:number) => value<0?'#12628A':value>0?'#A3430A':'#486581';
const fill = (value:number) => value<0?'#4BB6DF':'#EF9651';
const days = (n:number) => n===1 ? '1 day' : n+' days';

export function FeatureRow({entry:[name,value],data,precise=false}: {entry:[string,number];data:Contributions;precise?:boolean}) {
  return <View style={s.feature}>
    <View style={s.row}>
      <Text style={s.bold}>{featureName(name)}</Text>
      <Text style={[s.number,{color:tone(value)}]}>{precise ? (value>0?'+':'')+value.toExponential(7) : signed(value)}</Text>
    </View>
    <Text style={s.note}>{name} · {source(name,data)}</Text>
  </View>;
}

export function Waterfall({data,analysis}:{data:Contributions;analysis:Analysis}) {
  const {steps,total} = analysis;
  const strongest = steps.reduce((a,b)=>Math.abs(a.value)>=Math.abs(b.value)?a:b);
  const [chosen,choose] = useState<Group>(strongest.group);
  const selected = steps.find(r=>r.group===chosen)!;
  const base = data.base_value_log1p;
  const levels = [base,...steps.map(r=>r.after)];
  const min = Math.min(...levels), range = Math.max(...levels)-min || 1;
  const pos = (v:number) => 3+94*(v-min)/range;
  const distance = lead(data);
  const gap = distance==null ? 0 : distance-data.forecast_horizon;
  const recursive = data.forecast_horizon-1;
  return <View style={s.panel}>
    <Text style={s.title}>How the prediction was built</Text>
    <Text style={s.note}>Issued {data.issue_date} · Day {data.forecast_horizon} · Target {data.target_date}</Text>
    <Text style={s.body}>{strongest.group} inputs have the largest net contribution ({signed(strongest.value)}). The bars show successive additions on the log1p CHL scale. Select a group to inspect its inputs.</Text>
    <View style={s.row}><Text style={s.bold}>Model baseline</Text><Text style={s.number}>{base.toFixed(6)}</Text></View>
    {steps.map(step=><TouchableOpacity key={step.group} accessibilityRole="button" accessibilityState={{selected:chosen===step.group}}
      accessibilityLabel={step.group+' contribution '+signed(step.value)}
      style={[s.step,chosen===step.group && s.active]} onPress={()=>choose(step.group)}>
      <Text style={s.group}>{step.group}</Text>
      <View style={s.track}>
        <View style={[s.rule,{left:percent(pos(step.before)),top:0,height:'50%'}]}/>
        <View style={[s.rule,{left:percent(pos(step.after)),bottom:0,height:'50%'}]}/>
        <View style={{position:'absolute',height:13,borderRadius:3,backgroundColor:fill(step.value),
          left:percent(pos(Math.min(step.before,step.after))),width:percent(Math.abs(step.value)*94/range)}}/>
      </View>
      <Text style={[s.delta,{color:tone(step.value)}]}>{signed(step.value)}</Text>
    </TouchableOpacity>)}
    <View style={s.row}><Text style={s.bold}>Model output</Text><Text style={s.number}>{total.toFixed(6)}</Text></View>
    <Text style={s.body}>Predicted CHL = exp({total.toFixed(6)}) − 1 ≈ {data.predicted_chl.toFixed(4)} mg/m³</Text>
    <Text style={s.note}>The baseline is the model’s starting value. Group order is for display only. Group and individual values summarize the same contributions.</Text>
    <View style={s.inset}>
      <Text style={s.bold}>{chosen} · {selected.members.length} inputs</Text>
      <Text style={s.note}>Running total {selected.before.toFixed(6)} → {selected.after.toFixed(6)} · Largest three by absolute SHAP</Text>
      {selected.members.slice(0,3).map(entry=><FeatureRow key={entry[0]} entry={entry} data={data}/>)}
    </View>
    {distance!=null && <Text style={s.body}>The last {data.forecast_mode==='prospective_operational'?'near-real-time (NRT)':'multi-year (MY)'} CHL input was {shift(data.target_date,-distance)}, {days(distance)} before the target.
      {gap>0?' The model estimated CHL for '+days(gap)+' through the issue date.':''}
      {recursive>0?' It also used '+days(recursive)+' of earlier forecasts from this issue.':''}
      {distance>1?' Errors in these estimates can carry forward.':''}</Text>}
  </View>;
}

function Comparison({data}:{data:Contributions}) {
  const [items,setItems] = useState<Contributions[]>();
  const [failed,setFailed] = useState(false);
  const [attempt,retry] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    Promise.all([1,2,3].map(async horizon=>{
      if (horizon===data.forecast_horizon) return data;
      const target = shift(data.issue_date,horizon);
      const response = await api.get<Contributions>('/api/research/explainability',{
        signal:controller.signal,params:{mode:data.forecast_mode,issue_date:data.issue_date,
          target_date:target,location_id:data.location_id,horizon}});
      const r = response.data;
      if (r.issue_date!==data.issue_date || r.forecast_mode!==data.forecast_mode || r.location_id!==data.location_id ||
          r.forecast_horizon!==horizon || r.target_date!==target || !breakdown(r).valid) throw Error('Incomplete comparison');
      return r;
    })).then(rows=>{if(!controller.signal.aborted)setItems(rows);})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[data,attempt]);
  if (failed) return <TouchableOpacity accessibilityRole="button" onPress={()=>{setFailed(false);retry(n=>n+1);}}>
    <Text style={s.link}>Three-day comparison unavailable · Retry</Text></TouchableOpacity>;
  if (!items) return <Text style={s.note}>Loading contributions for this issue…</Text>;
  const max = Math.max(Number.EPSILON,...items.flatMap(d=>groups.map(g=>Math.abs(d[`${g}_shap_log1p`]))));
  return <View style={s.panel}>
    <Text style={s.title}>Day 1–3 · {data.location_id}</Text>
    <Text style={s.note}>Same issue · {data.issue_date}. Each column explains its own prediction. The center line marks zero on one shared log1p CHL scale.</Text>
    <View style={s.columns}>{items.map(d=><View key={d.target_date} style={[s.cell,d===data && s.active]}>
      <Text style={s.bold}>Day {d.forecast_horizon}</Text>
      <Text style={s.small}>{d.target_date}</Text>
      <Text style={s.bold}>{d.predicted_chl.toFixed(4)}</Text>
      <Text style={s.small}>mg/m³</Text>
    </View>)}</View>
    {groups.map(g=><View key={g}>
      <Text style={s.bold}>{g}</Text>
      <View style={s.columns}>{items.map(d=>{
        const v=d[`${g}_shap_log1p`];
        return <View key={d.target_date} style={[s.cell,d===data && s.active]}>
          <View style={{width:'100%',height:20,justifyContent:'center'}}>
            <View style={[s.rule,{left:'50%',height:20}]}/>
            <View style={{height:10,backgroundColor:fill(v),width:percent(49*Math.abs(v)/max),marginLeft:percent(50+49*Math.min(0,v)/max)}}/>
          </View>
          <Text style={[s.small,{color:tone(v)}]}>{signed(v)}</Text>
        </View>;
      })}</View>
    </View>)}
    <Text style={s.bold}>Largest individual contribution each day</Text>
    {items.map(d=><View key={d.target_date}>
      <Text style={s.note}>Day {d.forecast_horizon} · {d.target_date}</Text>
      <FeatureRow entry={breakdown(d).features[0]} data={d}/>
    </View>)}
  </View>;
}

export function CompareDays({data}:{data:Contributions}) {
  const [open,setOpen] = useState(false);
  return <>
    <TouchableOpacity accessibilityRole="button" accessibilityState={{expanded:open}} onPress={()=>setOpen(!open)}>
      <Text style={s.link}>{open?'Hide three-day comparison':'Compare Day 1, 2 and 3 contributions'}</Text>
    </TouchableOpacity>
    {open && <Comparison data={data} key={[data.forecast_mode,data.issue_date,data.location_id,data.forecast_horizon].join('/')}/>}
  </>;
}

const s = StyleSheet.create({
  panel:{borderRadius:14,padding:14,backgroundColor:'#F0F6F8',gap:9},
  inset:{backgroundColor:'white',borderRadius:10,padding:12,gap:6},
  title:{color:'#102A43',fontSize:18,fontWeight:'700'},
  body:{color:'#25455C',fontSize:14,lineHeight:21},
  note:{color:'#486581',fontSize:13,lineHeight:19},
  row:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',justifyContent:'space-between',gap:6},
  bold:{color:'#163E54',fontWeight:'700',fontSize:14},
  number:{fontVariant:['tabular-nums'],color:'#163E54',fontWeight:'700'},
  link:{color:'#066E71',fontWeight:'700',paddingVertical:11},
  step:{flexDirection:'row',alignItems:'center',borderRadius:8,paddingHorizontal:6,minHeight:42,backgroundColor:'white'},
  active:{backgroundColor:'#D5ECEB'},
  group:{width:75,fontSize:13,color:'#163E54',fontWeight:'600'},
  track:{flex:1,height:42,justifyContent:'center'},
  rule:{position:'absolute',width:1,backgroundColor:'#698797'},
  delta:{width:77,textAlign:'right',fontSize:12,fontVariant:['tabular-nums'],fontWeight:'700'},
  feature:{paddingVertical:8,borderTopWidth:1,borderColor:'#D7E4EA',gap:4},
  columns:{flexDirection:'row',gap:5},
  cell:{flex:1,alignItems:'center',borderRadius:8,backgroundColor:'white',paddingVertical:6,gap:2},
  small:{color:'#486581',fontSize:12,fontVariant:['tabular-nums']},
});
