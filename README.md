# 💧 VitalFlow: Real-time IV Monitoring Dashboard

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react)](https://react.dev/)
[![Python](https://img.shields.io/badge/Python-3.10+-3776AB?logo=python)](https://www.python.org/)
[![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite)](https://vitejs.dev/)

**VitalFlow** is a high-performance, multi-device Intravenous (IV) monitoring system. It bridges the gap between hardware (ESP32-based pumps) and medical staff, providing a real-time, low-latency dashboard for tracking drip rates, flow volumes, and critical patient safety alerts.

---

## 🏗 System Architecture

The project employs a robust three-tier architecture designed for reliability and real-time responsiveness:

1.  **Hardware Tier (Edge):** ESP32 microcontrollers simulate/monitor IV pumps, sending JSON payloads over raw TCP.
2.  **Bridge Tier (Middleware):** A Python-based `asyncio` server acts as a TCP-to-WebSocket gateway. It handles:
    *   **Persistence:** State is logged to `devices_log.json` to survive restarts.
    *   **Heartbeat:** Monitors device health and marks pumps `OFFLINE` after 10s of inactivity.
    *   **Snapshot API:** An auxiliary HTTP server for rapid dashboard "warm starts."
3.  **Visualization Tier (Frontend):** A modern React 19 SPA using `recharts` for high-frequency data visualization and `Lucide-React` for intuitive iconography.

---

## 🚀 Quick Start

### Prerequisites
*   **Node.js** v18+
*   **Python** v3.10+
*   **Hardware/Simulator:** Python `websockets` library (`pip install websockets`)

### 1. Backend Setup (The Bridge)
```bash
# Install Python dependencies
pip install websockets

# Start the TCP -> WS Bridge
# Port 5000 (TCP Inbound) | Port 8000 (WS Outbound) | Port 8001 (Snapshot API)
python backend/server.py
```

### 2. Frontend Setup (The Dashboard)
```bash
# Install dependencies
npm install

# Start the development server
npm run dev
```
Visit `http://localhost:3000`.

### 3. Simulation (Optional)
To test the dashboard without hardware:
```bash
python backend/simulate.py --devices 5
```

---

## 🛠 Tech Stack

*   **Frontend:** React 19, TypeScript, Tailwind CSS, Lucide Icons.
*   **Visuals:** Recharts (Area charts with custom gradients).
*   **Animation:** Framer Motion (Transitioning cards and alerts).
*   **Backend:** Python 3.10+, `asyncio`, `websockets`.
*   **Communication:** Raw TCP (Hardware -> Bridge), WebSockets (Bridge -> Frontend).

---

## 📡 Hardware Integration

VitalFlow expects a newline-delimited JSON payload over TCP.

### Payload Schema
```json
{
  "device_id": "IV_102",
  "tube": "LIQUID",
  "drip_rate": 42.5,
  "flow_rate": 1.8,
  "remaining_time": 450,
  "condition": "FLOWING",
  "status": "NORMAL",
  "patient_status": "STABLE"
}
```

### Status Definitions
| Status | Condition | Dashboard Indicator |
| :--- | :--- | :--- |
| `NORMAL` | Optimal flow | Emerald Green |
| `EMPTY` | Bag empty alert | Red Pulse |
| `BLOCKAGE` | Occlusion detected | Yellow Warning |
| `HIGH_FLOW` | Rate above threshold | Orange Alert |
| `OFFLINE` | Connection lost | Slate Gray |

---

## 🗺 Roadmap

- [ ] **Auth Layer:** Role-based access for nurses and administrators.
- [ ] **Historical Analytics:** Persistent database (PostgreSQL/TimescaleDB) for long-term patient reports.
- [ ] **Alert Escalation:** Integration with Twilio/Telegram for remote notifications.
- [ ] **Dockerization:** Containerize bridge and frontend for easy deployment.

---

## 📄 License
Distributed under the MIT License. See `LICENSE` for more information.

---
<p align="center">Developed with ❤️ for Medical Excellence.</p>
