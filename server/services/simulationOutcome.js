// Rejected invalid-scenario samples are expected; persistence failures never become completed.
function applySampleResult(session, result, now) {
  if (result.ok) session.samplesGenerated += 1
  else if (!(session.scenario === 'invalid' && Array.isArray(result.validationErrors) && result.validationErrors.length > 0)) {
    session.status = 'interrupted'
    session.lastError = 'Sample could not be stored'
    session.stoppedAt = now
  }
  if (session.status === 'stopping' || (session.status === 'running' && session.samplesAttempted >= session.sampleCount)) {
    session.status = session.status === 'stopping' ? 'stopped' : 'completed'
    session.stoppedAt = now
  }
}

module.exports = { applySampleResult }
