import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';

export type Point = {
  references?: { product: string; version: string; reference_chl: number; signed_error: number; reference_category: string }[] | null;
  latitude: number; longitude: number; location_id: string; target_date: string;
  predicted_chl: number; productivity_category: 'Low' | 'Medium' | 'High';
  lower_chl: number; upper_chl: number; actual_chl_reference: number | null;
};

// Coastal landmarks for both grids. Southernmost rows extend beyond the coast.
// These are orientation aids, not station names or maritime boundaries.
const rows: Record<string, [string, string]> = {
  '5.8333': ['Galle (SW)', 'Southern'],
  '5.9167': ['Galle (SW)', 'Southern'],
  '6.0000': ['Galle', 'Southern'],
  '6.0833': ['Dodanduwa', 'Southern'],
  '6.1667': ['Hikkaduwa', 'Southern'],
  '6.2500': ['Ambalangoda', 'Southern'],
  '6.3333': ['Kosgoda', 'Southern'],
  '6.4167': ['Bentota', 'Southern'],
  '6.5000': ['Beruwala', 'Western'],
  '6.5833': ['Kalutara', 'Western'],
  '6.6667': ['Wadduwa', 'Western'],
  '6.7500': ['Panadura', 'Western'],
  '6.8333': ['Mount Lavinia', 'Western'],
  '6.9167': ['Colombo', 'Western'],
};
type TablePoint = Omit<Point, 'lower_chl' | 'upper_chl' | 'predicted_chl'> & { predicted_chl: number | null };
export const landmark = (p: Pick<Point, 'latitude'>) => rows[p.latitude.toFixed(4)] ?? ['Unmapped', '—'];

const columns = ['Location ID', 'Offshore from', 'Region', 'Predicted CHL', 'Reference CHL', 'Error', 'Productivity'];
const widths = [104, 158, 104, 130, 150, 128, 124];
const tones = { Low: '#2166A2', Medium: '#885000', High: '#006954' };
const formatError = (n: number) => (n > 0 ? '+' : '') + n.toFixed(4);

function comparison(p: TablePoint, operational: boolean) {
  if (!operational) {
    const value = p.actual_chl_reference;
    return value == null ? ['Unavailable', '—'] : [value.toFixed(4), p.predicted_chl == null ? '—' : formatError(p.predicted_chl - value)];
  }
  if (!p.references?.length) return [p.references ? 'Pending' : 'Unavailable', '—'];
  return [
    p.references.map(r => r.product + '  ' + r.reference_chl.toFixed(4)).join('\n'),
    p.references.map(r => formatError(r.signed_error)).join('\n'),
  ];
}

function Options({label, options, value, change}: {
  label: string; options: string[]; value: string; change: (next: string) => void;
}) {
  return <View style={{gap:5}}>
    <Text style={s.caption}>{label}</Text>
    <View style={s.choices}>
      {options.map(option => <TouchableOpacity key={option} accessibilityRole="button"
        accessibilityLabel={label + ' · ' + option} accessibilityState={{selected: option === value}}
        onPress={() => change(option)} style={[s.option, option === value && {backgroundColor:'#087F83'}]}>
        <Text style={{fontWeight:'600',color:option === value ? 'white' : '#164461'}}>{option}</Text>
      </TouchableOpacity>)}
    </View>
  </View>;
}

export function useLocationFilters<T extends TablePoint>(points?: T[]) {
  const [search, setSearch] = useState('');
  const [area, setArea] = useState('All');
  const [productivity, setProductivity] = useState('All');
  const query = search.trim().toLowerCase();
  const matches = useMemo(() => (points ?? []).filter(p => {
    const [town, region] = landmark(p);
    return town.toLowerCase().includes(query) && (area === 'All' || region === area)
      && (productivity === 'All' || p.productivity_category === productivity);
  }), [points, query, area, productivity]);
  return { matches, search, setSearch, area, setArea, productivity, setProductivity };
}

export default function LocationTable<T extends TablePoint>({ points, filters, selected, operational, onSelect, analysis = false }: {
  points: T[]; filters: ReturnType<typeof useLocationFilters<T>>; selected: string; operational: boolean; onSelect: (p: T) => void; analysis?: boolean;
}) {
  const list = useRef<ScrollView>(null);
  const [order, setOrder] = useState('Default');
  const { matches, search, setSearch, area, setArea, productivity, setProductivity } = filters;
  const visible = [...matches];
  if (order !== 'Default') {
    const direction = order === 'Highest first' ? -1 : 1;
    visible.sort((a,b) => direction * ((a.predicted_chl ?? a.actual_chl_reference ?? 0) - (b.predicted_chl ?? b.actual_chl_reference ?? 0))
      || a.location_id.localeCompare(b.location_id));
  }
  const index = visible.findIndex(p => p.location_id === selected);
  const previousSelection = useRef(selected);
  const clicked = useRef<string | null>(null);
  const height = Math.max(58, ...points.map(p => (p.references?.length ?? 0) * 20 + 12));
  useEffect(() => {
    if (previousSelection.current !== selected && clicked.current !== selected && index >= 0) {
      list.current?.scrollTo({ y: Math.max(0, index - 2) * height, animated: false });
    }
    previousSelection.current = selected;
    clicked.current = null;
  }, [index, selected, height]);
  useEffect(() => {
    list.current?.scrollTo({y:0, animated:false});
  }, [search, area, productivity, order]);
  function reset() {
    setSearch('');
    setArea('All');
    setProductivity('All');
    setOrder('Default');
  }
  return <View style={s.card}>
    <Text style={s.title}>{points.length} coastal locations · {points[0]?.target_date}</Text>
    <Text style={s.note}>{analysis ? 'Select a row to update the analysis below.' : 'Select a row to highlight its position.'} Towns mark approximate coastal areas by latitude. Region refers to the town’s province.</Text>
    <Text style={s.note}>CHL and error in mg/m³ · Error = prediction − reference. {operational
      ? 'NRT = near-real-time satellite product. MY = reprocessed product. Errors follow the same order.'
      : 'Historical references may not be independent observations.'}</Text>
    <View style={{paddingHorizontal:16,gap:12}}>
      <View style={[s.row,{gap:10}]}>
        <TextInput accessibilityLabel="Search by location name" placeholder="Search by location name"
          placeholderTextColor="#587289" autoCorrect={false} value={search} onChangeText={setSearch}
          style={s.search} />
        <TouchableOpacity accessibilityRole="button" onPress={reset} style={s.option}>
          <Text style={s.caption}>Reset</Text>
        </TouchableOpacity>
      </View>
      <View style={[s.choices,{gap:16}]}>
        <Options label="Region" options={['All','Western','Southern']} value={area} change={setArea} />
        <Options label="Productivity" options={['All','Low','Medium','High']} value={productivity} change={setProductivity} />
        <Options label={points[0]?.predicted_chl === null ? 'Reference CHL' : 'Predicted CHL'} options={['Default','Highest first','Lowest first']} value={order} change={setOrder} />
      </View>
      <Text accessibilityLiveRegion="polite" style={s.caption}>{visible.length} of {points.length} locations</Text>
    </View>
    {visible.length === 0 ? <Text style={[s.note,{paddingBottom:18}]}>No matching locations. Change your search or reset the filters.</Text> :
    <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{flexGrow:1}}>
      <View style={{minWidth: widths.reduce((a,b) => a+b, 0), flexGrow:1}}>
        <View style={[s.row, {backgroundColor:'#164461',height:44}]}>
          {columns.map((name,i) => <Text key={name} style={[s.cell,{width:widths[i],color:'white',fontWeight:'700'}]}>{name}</Text>)}
        </View>
        <ScrollView ref={list} nestedScrollEnabled style={{height: Math.min(360,visible.length*height)}}>
          {visible.map((p,i) => {
            const [town, region] = landmark(p);
            const active = p.location_id === selected;
            const [reference, error] = comparison(p, operational);
            const values = [p.location_id, town, region, p.predicted_chl?.toFixed(4) ?? '—', reference, error, p.productivity_category];
            return <TouchableOpacity key={p.location_id} accessibilityRole="button" accessibilityState={{selected:active}}
              accessibilityLabel={values.join(', ')} onPress={() => {
                if (!active) clicked.current = p.location_id;
                onSelect(p);
              }} style={[s.row, {height,backgroundColor:active ? '#CCF3EE' : i%2 ? '#F1F7FA' : 'white'}]}>
              {values.map((v,j) => <Text key={columns[j]} style={[s.cell,{width:widths[j]},
                (j===0 || j===6 || active) && {fontWeight:'700'},j===6 && {color:tones[p.productivity_category]}]}>
                {v}{j===1 && <Text style={s.coords}>{'\n'+p.latitude.toFixed(3)+'°N '+p.longitude.toFixed(3)+'°E'}</Text>}
              </Text>)}
              {active && <View style={{position:'absolute',left:0,width:4,height,backgroundColor:'#087F83'}} />}
            </TouchableOpacity>;
          })}
        </ScrollView>
      </View>
    </ScrollView>}
  </View>;
}

const s = StyleSheet.create({
  choices:{flexDirection:'row',flexWrap:'wrap',gap:5},
  caption:{fontSize:13,fontWeight:'700',color:'#164461'},
  option:{paddingHorizontal:10,paddingVertical:10,borderRadius:9,backgroundColor:'#EAF3F7'},
  search:{flex:1,minWidth:0,borderWidth:1,borderColor:'#B5CEDA',borderRadius:9,padding:10,color:'#173A50'},
  card:{backgroundColor:'white',borderRadius:16,overflow:'hidden',paddingTop:16,gap:9},
  title:{color:'#164461',fontWeight:'700',fontSize:18,paddingHorizontal:16},
  note:{color:'#405B70',lineHeight:19,fontSize:13,paddingHorizontal:16},
  row:{flexDirection:'row',alignItems:'center'},
  cell:{flexGrow:1,color:'#173A50',fontSize:13,paddingHorizontal:10,lineHeight:20,fontVariant:['tabular-nums']},
  coords:{color:'#48687D',fontSize:11,fontWeight:'400'},
});
