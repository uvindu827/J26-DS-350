// Plotly 2.35.2 and the marine grid come from the final 31.9P-16T handoff.
const Plotly = window.Plotly;
const el = id => document.getElementById(id),
  colors = {
    Low: '#2878b5',
    Medium: '#e7a32b',
    High: '#b83246'
  };
const oceanScale = [[0, '#000080'], [.15, '#0000ff'], [.35, '#00cfff'], [.50, '#00d650'], [.65, '#ffff00'], [.82, '#ff7900'], [1, '#a00000']];

const plot = el('plot');
const send = message => window.parent.postMessage(message, location.origin);
const grid = fetch('./marine-grid.json').then(response => response.json());
let drawing = Promise.resolve();
let latestFrame;
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.origin !== location.origin ||
      event.data?.type !== 'chl-frame') return;
  // Skip superseded slider positions while Plotly is rendering.
  latestFrame = event.data;
  drawing = drawing.then(() => {
    if (latestFrame === event.data) return draw(event.data);
  }).catch(() => send({type:'chl-fallback'}));
});
async function draw({records, visibleIds, selected, low, high, bottom, top, field, markers, continuous, intervals}) {
    const data = await grid;
    const lookup = new Map(records.map(p => [p.location_id, p]));
    const points = data.locations.map(([id, x, y]) => {
      const p = lookup.get(id);
      if (!p || Math.abs(p.longitude - x) > 1e-6 || Math.abs(p.latitude - y) > 1e-6 || (!markers && !Number.isFinite(p.z)) || p.target_date !== records[0].target_date) throw Error('Forecast does not match the approved marine grid');
      return p;
    });
    if (records.length !== points.length) throw Error('Unexpected forecast size');

    const L = data.locations;
    const x = L.map(a => a[1]), y = L.map(a => a[2]);
    const z = points.map(p => p.z);
    const lo = low, hi = Math.max(high, lo + 1e-6);
    const zlo = Math.max(0, bottom - (hi - lo) * .05), zhi = Math.max(top, hi) * 1.05;
    const visible = new Set(visibleIds);
    const filtered = visible.size !== points.length;
    const traces = [];
    if (!markers) {
      const m = data.mesh, v = z, flat = Array(m.x.length * m.y.length).fill(null);
      for (let j = 0; j < m.indices.length; j++) {
        flat[m.indices[j]] = m.vertices[j].reduce((a, k, t) => a + v[k] * m.weights[j][t], 0);
      }
      const zz = m.y.map((_, j) => flat.slice(j * m.x.length, (j + 1) * m.x.length));
      traces.push({
        type: 'surface',
        name: 'Interpolated '+field,
        x: m.x,
        y: m.y,
        z: zz,
        colorscale: oceanScale,
        cmin: lo,
        cmax: hi,
        connectgaps: false,
        // Preserve the original interpolation grid as context for matching markers.
        opacity: filtered ? .24 : .94,
        hoverinfo: filtered ? 'skip' : 'all',
        lighting: {
          ambient: .55,
          diffuse: .85,
          specular: .35,
          roughness: .55,
          fresnel: .15
        },
        lightposition: {
          x: 100,
          y: 200,
          z: 300
        },
        colorbar: {
          title: 'CHL mg/m³'
        },
        hovertemplate: filtered ? null : 'Interpolated CHL %{z:.4f} mg/m³<br>Visualization only<extra></extra>'
      });

    }

    const groups = continuous ? [[field, null]] : Object.entries(colors);
    for (const [category, color] of groups) {
      const indices = points.flatMap((p,i) =>
        visible.has(p.location_id) && Number.isFinite(z[i]) && (continuous || p.category === category) ? [i] : []);
      if (!indices.length) continue;
      const pick = values => indices.map(i => values[i]);
      const trace = {
        type:'scatter3d', mode:'markers', name:category+' · '+indices.length,
        x:pick(x), y:pick(y), z:pick(z),
        customdata:indices.map(i=>L[i][0]),
        marker:{size:indices.map(i=>L[i][0]===selected?10:6), color, opacity:.95},
        text:indices.map(i=>points[i].category+(intervals ?
          '<br>Interval '+points[i].lower_chl.toFixed(4)+'–'+points[i].upper_chl.toFixed(4)+' mg/m³' : '')),
        hovertemplate:'%{customdata} · %{text}<br>'+field+' %{z:.4f} mg/m³<extra></extra>'
      };
      if (continuous) Object.assign(trace.marker, {color:trace.z, colorscale:oceanScale,
        cmin:lo,cmax:hi,showscale:markers,colorbar:{title:'CHL mg/m³'}});
      if (intervals) trace.error_z = {
        type:'data',symmetric:false,visible:true,color:'#c0d6e6',thickness:1,
        array:indices.map(i=>points[i].upper_chl-z[i]),
        arrayminus:indices.map(i=>z[i]-points[i].lower_chl)
      };
      traces.push(trace);
    }
    const xr = [Math.min(...x), Math.max(...x)],
      yr = [Math.min(...y), Math.max(...y)],
      zr = [zlo, zhi];
    const corners = [];
    for (const a of xr) for (const b of yr) for (const c of zr) corners.push([a, b, c]);
    const ex = [],
      ey = [],
      ez = [];
    for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) {
      if (corners[i].filter((v, k) => v !== corners[j][k]).length !== 1) continue;
      ex.push(corners[i][0], corners[j][0], null);
      ey.push(corners[i][1], corners[j][1], null);
      ez.push(corners[i][2], corners[j][2], null);
    }
    traces.push({
      type: 'scatter3d',
      mode: 'lines',
      x: ex,
      y: ey,
      z: ez,
      line: {
        color: '#dbe9f2',
        width: 3
      },
      hoverinfo: 'skip',
      showlegend: false,
      name: 'Axis frame'
    });
    const axis = (title, range, format) => ({
      title: {
        text: title,
        font: {
          size: 17,
          color: '#ffffff'
        }
      },
      range,
      autorange: false,
      uirevision: zlo + ':' + zhi,
      tickformat: format,
      tickfont: {
        size: 13,
        color: '#ffffff'
      },
      showbackground: true,
      backgroundcolor: '#30495b',
      showgrid: true,
      gridcolor: '#7893a6',
      gridwidth: 1,
      showline: true,
      linecolor: '#e0edf5',
      linewidth: 2,
      ticks: 'outside',
      tickcolor: '#e0edf5',
      ticklen: 5,
      zeroline: false,
      nticks: 6
    });
    await Plotly.react('plot', traces, {
      margin: {
        l: 12,
        r: 30,
        b: 18,
        t: 15
      },
      paper_bgcolor: '#203649',
      font: {
        color: '#e9f2fa'
      },
      uirevision: 'chl',
      scene: {
        xaxis: axis('Longitude (°E)', xr, '.2f'),
        yaxis: axis('Latitude (°N)', yr, '.2f'),
        zaxis: axis('CHL (mg/m³)', zr, '.3~f'),
        camera: {
          eye: {
            x: 1.12,
            y: 1.12,
            z: .88
          }
        },
        uirevision: 'chl-camera',
        aspectmode: 'manual',
        aspectratio: {
          x: 1,
          y: 1,
          z: .85
        }
      },
      legend: {
        orientation: 'h'
      }
    }, {
      responsive: true,
      displaylogo: false
    });

    if (!plot.querySelector('canvas')) throw Error('WebGL unavailable');
    el('status').hidden = true;
    plot.removeAllListeners('plotly_click');
    plot.on('plotly_click', event => {
      const id = event.points[0]?.customdata;
      if (visible.has(id)) send({type:'chl-location',id});
    });
    plot.removeAllListeners('plotly_webglcontextlost');
    plot.on('plotly_webglcontextlost', () => send({type:'chl-fallback'}));
}
