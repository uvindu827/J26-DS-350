export const groups = ['Biological', 'Physical', 'Nutrient', 'Temporal', 'Spatial'] as const;
export type Group = typeof groups[number];
export type Contributions = Record<`${Group}_shap_log1p`, number> & {
  individual_shap_log1p: Record<string, number>;
  base_value_log1p: number;
  predicted_chl: number;
  forecast_mode: string;
  issue_date: string;
  target_date: string;
  forecast_horizon: number;
  location_id: string;
  effective_lead_days: number | null;
};

const names: Record<string,string> = {
  chl:'CHL', sst:'Sea surface temperature', sss:'Sea surface salinity',
  nitrate:'Nitrate', phosphate:'Phosphate', silicate:'Silicate',
  year:'Year', month:'Month', day:'Day of month', day_of_year:'Day of year',
  day_of_week:'Day of week', week_of_year:'Week of year',
  latitude_normalized:'Normalized latitude', longitude_normalized:'Normalized longitude',
  latitude_centered:'Latitude relative to center', longitude_centered:'Longitude relative to center',
  spatial_distance_from_center:'Distance from grid center',
};

export function groupOf(name: string): Group {
  const prefix = name.split('_')[0];
  if (prefix==='chl') return 'Biological';
  if (['sst','sss'].includes(prefix)) return 'Physical';
  if (['nitrate','phosphate','silicate'].includes(prefix)) return 'Nutrient';
  if (['latitude','longitude','spatial'].includes(prefix)) return 'Spatial';
  return 'Temporal';
}

export function featureName(name: string) {
  const window = name.match(/^([a-z]+)_(lag|rolling_mean|rolling_std)_(\d+)$/);
  if (window) {
    const [,variable,method,n] = window;
    const label = names[variable] ?? variable;
    if (method==='lag') return label+' · '+n+' day'+(n==='1'?'':'s')+' earlier';
    return label+' · '+n+'-day '+(method==='rolling_std'?'standard deviation':'mean');
  }
  const cycle = name.match(/^(.+)_(sin|cos)$/);
  if (cycle) return names[cycle[1]]+' · '+(cycle[2]==='sin'?'sine':'cosine');
  return names[name] ?? name;
}

export function shift(date: string, days: number) {
  return new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
}

export function lead(d: Contributions) {
  if (d.forecast_mode==='historical_conditional_simulation') return d.forecast_horizon;
  const n = d.effective_lead_days;
  return n!=null && Number.isInteger(n) && n>=d.forecast_horizon ? n : null;
}

export function source(name: string,d: Contributions) {
  const span = name.match(/_(lag|rolling_mean|rolling_std)_(\d+)$/);
  const group = groupOf(name);
  if (group==='Spatial') return 'Derived from the location on the study grid.';
  if (group==='Temporal') return 'Derived from the target date, '+d.target_date+'.';
  const n = span ? Number(span[2]) : 0;
  const lag = span?.[1]==='lag';
  const start = shift(d.target_date,-n);
  const period = !span || lag ? start : start+' to '+shift(d.target_date,-1);
  if (group!=='Biological') return period+' · Environmental model input';
  const distance = lead(d);
  if (distance==null) return period+' · CHL input source unavailable';
  const product = d.forecast_mode==='historical_conditional_simulation' ? 'MY' : 'NRT';
  const counts = new Map<string,number>();
  for (let k=n;k>=(lag?n:1);k--) {
    const type = k>=distance ? product+' satellite product' : k>=d.forecast_horizon ? 'gap estimate' : 'earlier forecast';
    counts.set(type,(counts.get(type)??0)+1);
  }
  return period+' · '+[...counts].map(([type,count])=>lag?type:count+' × '+type).join(' + ');
}

export function breakdown(d: Contributions) {
  const features = Object.entries(d.individual_shap_log1p ?? {}).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1]));
  let total = d.base_value_log1p;
  const steps = groups.map(group=>{
    const before = total;
    const value = d[`${group}_shap_log1p`];
    total += value;
    const members = features.filter(([name])=>groupOf(name)===group);
    return {group,value,before,after:total,members};
  });
  const valid = features.length===69 && features.every(([,v])=>Number.isFinite(v)) &&
    steps.every(s=>s.members.length>0 && Math.abs(s.members.reduce((sum,[,v])=>sum+v,0)-s.value)<1e-6) &&
    Number.isFinite(total) && Number.isFinite(d.predicted_chl) && d.predicted_chl>=0 &&
    Math.abs(total-Math.log1p(d.predicted_chl))<1e-5;
  return {features,steps,total,valid};
}
