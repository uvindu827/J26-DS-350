import ExportButton from './ExportButton';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import api from '../services/api';
import { dashboard as d } from './dashboard-styles';

type Publication = {
  issue: string; complete: boolean;
  review: null | { automatic: boolean; decision: string; approved_utc: string; policy: string; reasons: string[] };
  latest_job: null | { issue: string; status: string; validation: string | null };
};
type Scores = { mae: number; rmse: number; bias: number; r2: number | null; agreement_pct: number };
type Sample = { pairs: number; unique_references: number; dates: number; model: Scores; persistence: Scores };
type Product = {
  product: string; version: string; first: string; last: string;
  overall: Sample; horizons: Record<string, Sample>;
};
type Report = { through: string; products: Product[] };

function useReport<T>(path: string, revision: number) {
  const [state, setState] = useState<{path:string; data?:T; failed?:boolean}>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api.get<T>('/api/research/'+path,{signal:controller.signal})
      .then(({data})=>{ if (!controller.signal.aborted) setState({path,data}); })
      .catch(()=>{ if (!controller.signal.aborted) setState({path,failed:true}); });
    return ()=>controller.abort();
  },[path,revision]);
  return state?.path === path ? state : undefined;
}

const jobLabel: Record<string,string> = {
  REVIEW:'awaiting review', DECLINED:'approval declined', STARTED:'retrieval started',
  SCREENED:'screened', BLOCKED:'publication blocked', PUBLISHED:'published',
};
const colors: Record<string,string> = { GREEN:'#006954', AMBER:'#885000', RED:'#A22F3D' };
const stamp = new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Colombo',dateStyle:'medium',timeStyle:'short'});

export default function PublicationPanel({issue,revision}:{issue:string;revision:number}) {
  const [open,setOpen] = useState(false);
  const [day,setDay] = useState(0);
  const status = useReport<Publication>('publication?issue_date='+issue,revision);
  const validation = useReport<Report>(open?'validation':'',revision);
  const review = status?.data?.review;
  const job = status?.data?.latest_job;
  const title = status?.failed ? 'Publication details unavailable' : !status?.data ? 'Checking publication…'
    : !review ? 'Archived issue · No local approval record'
    : (review.automatic?'Automatically published':'Manually approved') + ' · Screen ' + review.decision;
  return <View style={{gap:8}}>
    <View style={d.header}>
      <Text style={[d.buttonText,{color:colors[review?.decision??'']??'#164461'}]}>{title}</Text>
      <TouchableOpacity accessibilityRole="button" accessibilityState={{expanded:open}} style={d.button}
        onPress={()=>setOpen(!open)}>
        <Text style={d.buttonText}>{open?'Hide verification':'Forecast verification'}</Text>
      </TouchableOpacity>
    </View>
    {status?.data && !status.data.complete && <Text style={s.warning}>Incomplete forecast grid for {issue}.</Text>}
    {job && job.status!=='PUBLISHED' && job.issue>=issue &&
      <Text style={s.warning}>Latest run · {job.issue} · {jobLabel[job.status]}. Displaying published issue {issue}.</Text>}
    {job?.validation==='VALIDATION_FAILED' && <Text style={s.warning}>Reference update failed on {job.issue}. Performance results may be incomplete.</Text>}
    {open && <View style={s.box}>
      <Text style={d.kicker}>PUBLICATION · {issue}</Text>
      {review && <>
        <Text style={d.muted}>{review.policy} · Approved {stamp.format(new Date(review.approved_utc))} Sri Lanka time</Text>
        {review.reasons.map(reason=><Text key={reason} style={s.warning}>{reason}</Text>)}
      </>}
      <Text style={d.muted}>Screening compares satellite products. The figures below evaluate earlier forecasts across all operational issues and locations.</Text>
      <Text style={d.panelTitle}>Prospective forecast performance</Text>
      {validation?.failed ? <Text style={s.warning}>Validation report unavailable. Use Refresh to retry.</Text>
        : !validation?.data ? <Text style={d.muted}>Loading comparisons…</Text>
        : !validation.data.products.length ? <Text style={d.muted}>Awaiting matched satellite references.</Text> : <>
          <Text style={d.muted}>Target dates through {validation.data.through}. Each product has its own reference coverage.</Text>
          <View style={s.row}>
            {['All horizons','Day 1 only','Day 2 only','Day 3 only'].map((label,i)=>
              <TouchableOpacity key={i} accessibilityRole="button" accessibilityState={{selected:i===day}}
                onPress={()=>setDay(i)} style={[d.button,day===i&&d.active]}>
                <Text style={[d.buttonText,day===i&&{color:'white'}]}>{label}</Text>
              </TouchableOpacity>)}
          </View>
          <ExportButton dataset="validation" label="Export validation" params={{through:validation.data.through,horizon:day}}/>
          {validation.data.products.map(p=><Comparison key={p.product+p.version} product={p} day={day}/>)}
          <Text style={d.muted}>Persistence uses the last available CHL value. Lower MAE and RMSE indicate smaller errors. Positive bias indicates overprediction. Errors are in mg/m³.</Text>
          <Text style={d.muted}>Satellite references are not independent field measurements. Different horizons can share a reference. Each forecast–reference pair has equal weight. Results are descriptive.</Text>
        </>}
    </View>}
  </View>;
}

function Comparison({product:p,day}:{product:Product;day:number}) {
  const sample = day ? p.horizons[String(day)] : p.overall;
  const fields: [keyof Scores,string][] = [['mae','MAE'],['rmse','RMSE'],['bias','Bias'],['r2','R²'],['agreement_pct','Class agreement']];
  return <View style={s.product}>
    <Text style={d.buttonText}>{p.product==='MY'?'Multi-year (MY)':'Near-real-time (NRT)'} · {p.version}</Text>
    <Text style={d.muted}>Product coverage · {p.first} to {p.last}</Text>
    {sample ? <>
      <Text style={d.muted}>{sample.dates} dates · {sample.pairs} pairs · {sample.unique_references} unique references</Text>
      <View style={s.line}>{['Metric','Model','Persistence'].map(label=><Text key={label} style={[d.buttonText,s.cell]}>{label}</Text>)}</View>
      {fields.map(([key,label])=><View key={key} style={s.line}>
        <Text style={[s.cell,{color:'#486581'}]}>{label}</Text>
        {[sample.model,sample.persistence].map((score,i)=><Text key={i} style={s.cell}>
          {score[key]==null?'—':key==='agreement_pct'?score[key].toFixed(2)+'%':score[key].toFixed(5)}
        </Text>)}
      </View>)}
    </> : <Text style={d.muted}>No matched references for this horizon.</Text>}
  </View>;
}
const s=StyleSheet.create({
  warning:{color:'#865006',fontSize:14,lineHeight:20},
  box:{backgroundColor:'#EEF4F6',padding:12,borderRadius:12,gap:8},
  row:{flexDirection:'row',flexWrap:'wrap',gap:6},
  product:{backgroundColor:'white',padding:10,borderRadius:10},
  line:{flexDirection:'row',alignItems:'center',paddingVertical:7,borderBottomWidth:1,borderColor:'#DFE8ED'},
  cell:{flex:1,fontSize:13,color:'#164461',fontVariant:['tabular-nums']},
});
