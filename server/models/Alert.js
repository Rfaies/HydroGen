const mongoose = require('mongoose')

const alertSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    waterBodyId: { type: mongoose.Schema.Types.ObjectId, ref: 'WaterBody', required: true },
    deviceId: { type: String, required: true },
    parameter: {
      type: String,
      enum: ['temperature', 'tds', 'pH', 'waterLevel'],
      required: true
    },
    observedValue: { type: Number, required: function () { return this.parameter !== 'waterLevel' } },
    observedState: { type: String, enum: ['low'], required: function () { return this.parameter === 'waterLevel' } },
    thresholdSnapshot: {
      min: { type: Number, required: function () { return this.parameter !== 'waterLevel' } },
      max: { type: Number, required: function () { return this.parameter !== 'waterLevel' } }
    },
    violationDirection: {
      type: String,
      enum: ['below_minimum', 'above_maximum', 'unknown', 'low_water'],
      required: true
    },
    triggeredAt: { type: Date, required: true },
    lastObservedAt: { type: Date, required: true },
    status: { type: String, enum: ['active', 'resolved'], default: 'active', index: true },
    resolvedAt: { type: Date, default: null },
    resolutionReason: {
      type: String,
      enum: ['within_range', 'limits_changed', 'monitoring_disabled', 'violation_changed', 'water_level_normal', null],
      default: null
    },
    dataSource: { type: String, enum: ['real', 'simulation'], default: 'real', index: true },
    simulationSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SimulationSession',
      default: null
    },
    monitoringLimitsVersion: { type: Number, default: 0 },

    // Legacy fields remain readable during migration and for older clients.
    value: { type: Number },
    threshold: { type: Number },
    message: { type: String }
  },
  { timestamps: true }
)

alertSchema.pre('validate', function () {
  if (this.parameter === 'waterLevel') {
    if (this.violationDirection !== 'low_water') this.invalidate('violationDirection', 'Water level alerts require low_water')
    for (const field of ['observedValue', 'value', 'threshold', 'thresholdSnapshot.min', 'thresholdSnapshot.max']) {
      if (this.get(field) != null) this.invalidate(field, 'Water level alerts must not contain numeric measurements or limits')
    }
  } else {
    if (this.observedState != null) this.invalidate('observedState', 'Only water level alerts support observedState')
    if (this.violationDirection === 'low_water') this.invalidate('violationDirection', 'low_water requires waterLevel')
  }
})

alertSchema.index({ userId: 1, status: 1, triggeredAt: -1 })
alertSchema.index({ userId: 1, waterBodyId: 1, parameter: 1, status: 1 })
alertSchema.index(
  {
    userId: 1,
    waterBodyId: 1,
    parameter: 1,
    violationDirection: 1,
    dataSource: 1,
    simulationSessionId: 1
  },
  {
    unique: true,
    partialFilterExpression: { status: 'active', violationDirection: { $exists: true } }
  }
)
alertSchema.index(
  { userId: 1, dataSource: 1, simulationSessionId: 1 },
  { partialFilterExpression: { dataSource: 'simulation' } }
)

module.exports = mongoose.model('Alert', alertSchema)
