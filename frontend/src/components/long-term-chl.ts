export type Observation = { date: string; actual_chl_mg_m3: number | null };
const mean = (values: number[]) => values.reduce((a,b)=>a+b,0)/values.length;

// Equal weight per month in each calendar-month baseline. Preserve gaps in the time axis.
export function longTermChl(records: Observation[]) {
  const buckets = new Map<string,number[]>();
  for (const {date,actual_chl_mg_m3: value} of records) {
    if (value == null || !Number.isFinite(value) || value < 0) continue;
    const key = date.slice(0,7);
    if (!buckets.has(key)) buckets.set(key,[]);
    buckets.get(key)!.push(value);
  }
  const months = Array.from({length: 340}, (_,i)=>{
    const start = new Date(Date.UTC(1997,8+i,1));
    const date = start.toISOString().slice(0,7);
    const expected = new Date(Date.UTC(1997,9+i,0)).getUTCDate();
    const values = buckets.get(date) ?? [];
    return {date,expected,count:values.length,month:start.getUTCMonth(),
      value: values.length >= expected*0.8 ? mean(values) : null};
  });
  const baseline = Array.from({length:12},(_,m)=>{
    const values = months.flatMap(row=>row.month===m && row.value!=null ? [row.value] : []);
    const avg = values.length ? mean(values) : null;
    const sd = avg!=null && values.length>1
      ? Math.sqrt(values.reduce((sum,v)=>sum+(v-avg)**2,0)/(values.length-1)) : 0;
    return {avg,sd,years:values.length};
  });
  const rows = months.map((row,i)=>{
    const {avg,sd,years} = baseline[row.month];
    const delta = row.value!=null && avg!=null ? row.value-avg : null;
    const window = months.slice(Math.max(0,i-11),i+1).flatMap(m=>m.value==null?[]:[m.value]);
    return {...row,avg,years,delta,z:delta!=null && sd>0 ? delta/sd : null,
      rolling:window.length===12 ? mean(window) : null};
  });
  // Fit deseasonalized monthly CHL against elapsed months, including skipped months in elapsed time.
  const pairs = rows.flatMap(({delta},i)=>delta==null?[]:[{i,delta}]);
  const center = mean(pairs.map(p=>p.i));
  const variance = pairs.reduce((sum,p)=>sum+(p.i-center)**2,0);
  const slope = variance ? 120*pairs.reduce((sum,p)=>sum+(p.i-center)*p.delta,0)/variance : null;
  return {rows,slope,used:pairs.length};
}
