import { useState } from 'react';
import { Linking, Platform, Text, TouchableOpacity, View } from 'react-native';
import api from '../services/api';
import { dashboard as d } from './dashboard-styles';

type Props = {
  label: string;
  dataset: 'historical' | 'analysis' | 'forecast' | 'validation';
  params: Record<string, string | number | boolean>;
};

export default function ExportButton({ label, dataset, params }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function download() {
    setBusy(true);
    setError(false);
    try {
      const url = api.getUri({ url: '/api/research/exports/' + dataset, params });
      if (Platform.OS !== 'web') {
        await Linking.openURL(url);
        return;
      }
      const result = await api.get<Blob>(url, { responseType: 'blob', timeout: 90000 });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(result.data);
      link.download = ['fishguard', dataset, params.issue ?? params.day ?? params.through ?? params.end,
        params.interval].filter(Boolean).join('-') + '.zip';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return <View style={{alignSelf:'flex-start'}}>
    <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={download} style={d.button}>
      <Text style={d.buttonText}>{busy ? 'Preparing ZIP…' : label}</Text>
    </TouchableOpacity>
    {error && <Text accessibilityRole="alert" style={d.muted}>Export unavailable. Check the selection and retry.</Text>}
  </View>;
}
