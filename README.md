# HydroGen

IoT-based water quality monitoring system.

## Features

- Temperature monitoring
- TDS monitoring (ppm)
- pH monitoring
- Categorical float-switch water level (Normal, Low, Unknown)
- Multiple water body management
- ESP8266 integration
- Real-time dashboard
- Automated alerts

## Technology Stack

- React + Vite
- Node.js + Express
- MongoDB
- ESP8266
- Git and GitHub

## Development status

Stage 4 software integration is complete (4 of 10 roadmap stages; 40% equally weighted estimate). Water-level ingestion, alerts, simulations, dashboard and history are verified; physical ESP8266/float-switch wiring, polarity, calibration and live hardware telemetry are not yet verified. Deployment is also pending.

- [Development tracker](DEVELOPMENT_TRACKER.md)

The ongoing development branch is `blob-development`; `main` remains stable. Next milestone: Stage 5 dashboard improvements. Use isolated test databases for synthetic tests and never commit credentials.
