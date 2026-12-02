import { useEffect, useState } from 'react'
import api from '../services/api'
import { ALERT_LABELS, alertParams, alertPageInfo, describeAlert, updateAlertFilter, alertRequestKey, currentAlertResult } from '../utils/alerts'

const initialFilters = { status: '', source: 'real', waterBodyId: '', parameter: '', page: 1 }
function Alerts() {
  const [filters, setFilters] = useState(initialFilters)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState(null)
  const [waterBodies, setWaterBodies] = useState([])
  const [directoryError, setDirectoryError] = useState('')
  const key = alertRequestKey(filters, revision)
  const current = currentAlertResult(result, key)
  const loading = !current
  const error = current?.error
  const alerts = current?.alerts || []
  const info = current?.info
  const { status, source, waterBodyId, parameter, page } = filters

  function changeFilter(field, value) {
    setFilters(previous => updateAlertFilter(previous, field, value))
    setRevision(value => value + 1)
  }
  function refresh() { setRevision(value => value + 1) }
  function movePage(offset) {
    setFilters(old => ({ ...old, page: old.page + offset }))
    setRevision(value => value + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    api.get('/alerts', { params: alertParams(filters), signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return
        const info = alertPageInfo(data, filters.page)
        if (info.outOfRange) {
          setFilters(previous => previous === filters ? { ...previous, page: Math.max(1, info.pages) } : previous)
          return
        }
        setResult({ key, alerts: data.alerts || [], info })
      })
      .catch(requestError => {
        if (!controller.signal.aborted) setResult({ key, error: requestError.response?.data?.message || 'Could not load alerts.' })
      })
    return () => controller.abort()
  }, [filters, key])

  useEffect(() => {
    const controller = new AbortController()
    api.get('/water-bodies', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setWaterBodies(data.waterBodies || []) })
      .catch(() => { if (!controller.signal.aborted) setDirectoryError('Water body filter is unavailable. Retry by reopening this page.') })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const onUpdate = () => setRevision(value => value + 1)
    window.addEventListener('hydrogen-readings-updated', onUpdate)
    return () => window.removeEventListener('hydrogen-readings-updated', onUpdate)
  }, [])

  return <section className="page-stack">
    <header className="page-heading">
      <div><p className="section-kicker">MONITORING</p><h2>Alerts</h2><p>Alerts reflect configured sensor limits and low-water conditions detected by the float switch.</p></div>
      <button className="button button-secondary" type="button" onClick={refresh} disabled={loading}>Refresh alerts</button>
    </header>
    <div className="alert-filters">
      <label className="field-group"><span>Status</span><select value={status} onChange={e => changeFilter('status', e.target.value)}><option value="">All</option><option value="active">Active</option><option value="resolved">Resolved</option></select></label>
      <label className="field-group"><span>Water body</span><select value={waterBodyId} onChange={e => changeFilter('waterBodyId', e.target.value)} disabled={Boolean(directoryError)}><option value="">All water bodies</option>{waterBodies.map(body => <option key={body._id} value={body._id}>{body.name}</option>)}</select></label>
      <label className="field-group"><span>Parameter</span><select value={parameter} onChange={e => changeFilter('parameter', e.target.value)}><option value="">All parameters</option>{Object.entries(ALERT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label className="field-group"><span>Reading source</span><select value={source} onChange={e => changeFilter('source', e.target.value)}><option value="real">Device readings</option><option value="simulation">Simulation</option></select></label>
    </div>
    {directoryError && <p className="inline-error" role="alert">{directoryError}</p>}
    {loading && <p className="inline-state" role="status">Loading alerts…</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {!loading && !error && alerts.length === 0 && <div className="empty-panel"><h3>No {status || 'matching'} alerts</h3><p>Alerts appear when sensor readings cross configured limits or water falls below the float switch threshold.</p></div>}
    {!loading && !error && alerts.length > 0 && <div className="alert-list">
      {alerts.map(alert => {
        const view = describeAlert(alert)
        return <article className="alert-row" key={alert._id}>
          <div className="alert-identity">
            <span className={'alert-state alert-state-' + alert.status + (view.water && alert.status === 'active' ? ' alert-water-active' : '')}>{alert.status}</span>
            <h3>{view.label}</h3>
            <p>{alert.waterBodyId?.name || 'Water body'} · {view.source}</p>
            {view.session && <p className="alert-session">Session: {view.session}</p>}
          </div>
          <dl>
            <div><dt>{view.observedLabel}</dt><dd className={view.water && view.observed === 'Low' && alert.status === 'active' ? 'water-level-low' : undefined}>{view.observed}</dd></div>
            <div><dt>{view.thresholdLabel}</dt><dd>{view.threshold}</dd></div>
            <div><dt>Direction</dt><dd>{view.direction}</dd></div>
            <div><dt>Triggered</dt><dd>{view.triggered}</dd></div>
            <div><dt>Last observed</dt><dd>{view.lastObserved}</dd></div>
            {view.resolved !== null && <div><dt>Resolved</dt><dd>{view.resolved}</dd></div>}
            {view.reason && <div><dt>Resolution reason</dt><dd>{view.reason}</dd></div>}
          </dl>
        </article>
      })}
    </div>}
    {!loading && !error && info?.total > 0 && <nav className="alert-pagination" aria-label="Alert history pages">
      <p role="status">{info.total} matching alerts · Page {page} of {info.pages}</p>
      <div><button type="button" className="button button-secondary" disabled={!info.previous} onClick={() => movePage(-1)}>Previous</button>
      <button type="button" className="button button-secondary" disabled={!info.next} onClick={() => movePage(1)}>Next</button></div>
    </nav>}
  </section>
}
export default Alerts
