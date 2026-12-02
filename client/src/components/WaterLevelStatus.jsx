import { useMemo } from 'react'
import { CartesianGrid, Scatter, ScatterChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { WATER_LEVEL_STATES, normalizeWaterLevel, waterLevelLabel, waterLevelTick, buildWaterLevelHistory, countWaterLevelSamples, waterLevelTimeDomain } from '../utils/waterLevel'

const descriptions = {
  normal: 'At or above the float switch threshold',
  low: 'Below the float switch threshold',
  unknown: 'Switch measurement unavailable'
}
const colors = { normal: '#18794e', low: '#b42318', unknown: '#68756c' }

export function WaterLevelCard({ reading, formatTimestamp }) {
  const state = normalizeWaterLevel(reading?.waterLevel)
  return (
    <article className="metric-card">
      <div className="metric-card-heading">
        <h3>Water Level</h3>
        <span className="metric-unit">Float switch</span>
      </div>
      <p className={'metric-value water-level-' + state}>{reading ? waterLevelLabel(state) : 'No reading'}</p>
      <p className="metric-timestamp">{reading ? 'Recorded ' + formatTimestamp(reading.recordedAt) : 'No stored sample'}</p>
      <p className={'water-level-note water-level-' + state}>{reading ? descriptions[state] : 'No water level measurement available'}</p>
    </article>
  )
}

function SampleTooltip({ active, payload, formatTimestamp }) {
  const sample = payload?.[0]?.payload
  if (!active || !sample) return null
  return (
    <div style={{ background: '#fff', color: '#24332B', border: '1px solid #E5E9E2', padding: 10 }}>
      <p>{formatTimestamp(sample.timestamp)}</p>
      <p>Water level: {waterLevelLabel(sample.waterLevel)}</p>
      <p>Source: {sample.dataSource === 'simulation' ? 'Simulation' : 'Device'}</p>
      {sample.simulationSessionId && <p>Session: {sample.simulationSessionId}</p>}
    </div>
  )
}

export function WaterLevelHistory({ data, formatTimestamp, formatChartTime }) {
  const samples = useMemo(() => buildWaterLevelHistory(data), [data])
  const counts = useMemo(() => countWaterLevelSamples(samples), [samples])
  return (
    <article className="chart-panel">
      <header className="chart-heading">
        <div><p className="chart-kicker">FLOAT SWITCH SERIES</p><h3>Water level history</h3></div>
      </header>
      {samples.length > 0 ? (
        <>
          <div className="chart-plot" role="img" aria-label="Water level history showing individual Normal, Low and Unknown samples">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 12, right: 16, bottom: 4, left: 0 }}>
                <CartesianGrid stroke="#E5E9E2" vertical={false} />
                <XAxis dataKey="timestamp" type="number" scale="time"
                  domain={waterLevelTimeDomain(samples)}
                  tickFormatter={formatChartTime} tick={{ fill: '#68756C', fontSize: 10 }} minTickGap={24} tickLine={false} />
                <YAxis dataKey="position" type="number" domain={[-0.25, 2.25]} ticks={[0, 1, 2]}
                  tickFormatter={waterLevelTick} width={62} tick={{ fill: '#68756C', fontSize: 10 }} tickLine={false} />
                <Tooltip content={<SampleTooltip formatTimestamp={formatTimestamp} />} />
                {WATER_LEVEL_STATES.map(state => (
                  <Scatter key={state} name={waterLevelLabel(state)} data={samples.filter(sample => sample.waterLevel === state)}
                    fill={colors[state]} isAnimationActive={false} />
                ))}
              </ScatterChart>
            </ResponsiveContainer>
          </div>
          <dl className="water-level-counts">
            {WATER_LEVEL_STATES.map(state => (
              <div key={state}><dt className={'water-level-' + state}>{waterLevelLabel(state)} samples</dt><dd>{counts[state].toLocaleString()}</dd></div>
            ))}
          </dl>
          <p className="chart-statistics-note">Individual stored states only. No water depth or continuous level is inferred between samples.</p>
        </>
      ) : <p className="chart-statistics-note">No water level samples with a valid timestamp in this range.</p>}
    </article>
  )
}
