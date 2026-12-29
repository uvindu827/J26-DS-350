import { useMemo } from 'react';
import { landmark, useLocationFilters, type Point } from './LocationTable';

export type HistoricalCell = {
  date: string; latitude: number; longitude: number;
  data_split: 'train' | 'validation' | 'test'; predicted_chl_mg_m3: number | null; actual_chl_mg_m3: number | null;
  productivity_class: Point['productivity_category']; prediction_type: string;
};

export const cellKey = (cell: Pick<HistoricalCell, 'latitude' | 'longitude'>) =>
  cell.latitude.toFixed(6) + ':' + cell.longitude.toFixed(6);

// The full test grid has 14 latitude rows spaced 1/12 degree apart.
// The first six have nine longitudes and the remaining eight have six.
// Number by grid position so filtering or missing records never renumber a cell.
function gridId(cell: HistoricalCell) {
  const row = Math.round(cell.latitude * 12) - 70;
  const column = Math.round(cell.longitude * 12) - 952;
  const index = Math.min(row, 6) * 9 + Math.max(0, row - 6) * 6 + column + 1;
  return 'LOC_' + String(index).padStart(3, '0');
}

export function useHistoricalLocations(cells: HistoricalCell[]) {
  const points = useMemo(() => cells.map(cell => {
    const [town, region] = landmark(cell);
    const id = gridId(cell);
    return {
      ...cell, location_id: id, target_date: cell.date, label: id + ' · Off ' + town + ' · ' + region,
      predicted_chl: cell.predicted_chl_mg_m3, actual_chl_reference: cell.actual_chl_mg_m3,
      productivity_category: cell.productivity_class,
    };
  }), [cells]);
  const filters = useLocationFilters(points);
  return { points, filters };
}
