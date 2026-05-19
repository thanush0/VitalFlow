"""
TCP → WebSocket bridge for ESP32 IV monitors with persistence.

- TCP server on port 5000 accepts multiple ESP32 connections (one JSON line per message).
- Stores latest state and rolling history per device, persisted to backend/devices_log.json.
- WebSocket server on port 8000 (/ws) broadcasts every update and sends current state + history on connect.
- Marks devices OFFLINE if no update is received within OFFLINE_AFTER seconds.
"""

from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass, asdict
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Dict, List, Set

import websockets
from websockets.server import WebSocketServerProtocol

TCP_PORT = 5000
WS_PORT = 8000
HOST = "0.0.0.0"
OFFLINE_AFTER = 10  # seconds
DATA_FILE = Path("backend/devices_log.json")
MAX_HISTORY = 600  # ~10 minutes at 1s cadence
SNAPSHOT_PORT = 8001

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)


@dataclass
class DeviceState:
    device_id: str
    tube: str
    drip_rate: float
    flow_rate: float
    remaining_time: float
    condition: str
    status: str
    patient_status: str
    ts: float


class Hub:
    def __init__(self) -> None:
        self.devices: Dict[str, DeviceState] = {}
        self.history: Dict[str, List[Dict[str, float]]] = {}
        self.ws_clients: Set[WebSocketServerProtocol] = set()
        self.lock = asyncio.Lock()
        self._load()

    async def update_device(self, data: dict) -> None:
        try:
            device = DeviceState(
                device_id=str(data["device_id"]),
                tube=str(data.get("tube", "UNKNOWN")),
                drip_rate=float(data.get("drip_rate", 0)),
                flow_rate=float(data.get("flow_rate", 0)),
                remaining_time=float(data.get("remaining_time", 0)),
                condition=str(data.get("condition", "UNKNOWN")),
                status=str(data.get("status", "UNKNOWN")),
                patient_status=str(data.get("patient_status", "UNKNOWN")),
                ts=float(data.get("ts") or asyncio.get_event_loop().time() * 1000),
            )
        except (KeyError, ValueError, TypeError) as exc:
            logging.warning("Invalid payload dropped: %s (%s)", data, exc)
            return

        async with self.lock:
            self.devices[device.device_id] = device
            entry = {"t": device.ts, "drip_rate": device.drip_rate, "flow_rate": device.flow_rate}
            hist = self.history.setdefault(device.device_id, [])
            hist.append(entry)
            if len(hist) > MAX_HISTORY:
                del hist[:-MAX_HISTORY]
            await self._persist()
            payload = asdict(device)
            payload["history"] = hist
            await self.broadcast(payload)

    async def broadcast(self, payload: dict) -> None:
        if not self.ws_clients:
            return
        message = json.dumps(payload)
        stale: Set[WebSocketServerProtocol] = set()
        for ws in self.ws_clients:
            try:
                await ws.send(message)
            except Exception as exc:  # noqa: BLE001
                logging.warning("Dropping WS client: %s", exc)
                stale.add(ws)
        for ws in stale:
            self.ws_clients.discard(ws)

    async def mark_offline(self) -> None:
        """Periodically mark devices offline when they stop reporting."""
        while True:
            await asyncio.sleep(OFFLINE_AFTER)
            now_ms = asyncio.get_event_loop().time() * 1000
            broadcasts: List[dict] = []
            async with self.lock:
                for dev in self.devices.values():
                    if now_ms - dev.ts > OFFLINE_AFTER * 1000 and dev.status != "OFFLINE":
                        dev.status = "OFFLINE"
                        dev.condition = "UNKNOWN"
                        payload = asdict(dev)
                        payload["history"] = self.history.get(dev.device_id, [])
                        broadcasts.append(payload)
            for payload in broadcasts:
                await self.broadcast(payload)

    async def _persist(self) -> None:
        snapshot = {
            "devices": {k: asdict(v) for k, v in self.devices.items()},
            "history": self.history,
        }
        await asyncio.to_thread(DATA_FILE.parent.mkdir, parents=True, exist_ok=True)
        await asyncio.to_thread(DATA_FILE.write_text, json.dumps(snapshot))

    def _load(self) -> None:
        if not DATA_FILE.exists():
            return
        try:
            raw = json.loads(DATA_FILE.read_text())
            for dev_id, dev_data in raw.get("devices", {}).items():
                self.devices[dev_id] = DeviceState(**dev_data)
            self.history = {k: v for k, v in raw.get("history", {}).items()}
            logging.info("Loaded %d devices from %s", len(self.devices), DATA_FILE)
        except Exception as exc:  # noqa: BLE001
            logging.warning("Failed to load persisted data: %s", exc)


hub = Hub()


class SnapshotHandler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        if self.path != "/snapshot":
            self.send_response(404)
            self.end_headers()
            return
        try:
            if DATA_FILE.exists():
                content = DATA_FILE.read_text()
            else:
                content = json.dumps({"devices": {}, "history": {}})
            encoded = content.encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(encoded)
        except Exception as exc:  # noqa: BLE001
            logging.error("Snapshot error: %s", exc)
            self.send_response(500)
            self.end_headers()


def start_snapshot_server() -> ThreadingHTTPServer:
    server = ThreadingHTTPServer((HOST, SNAPSHOT_PORT), SnapshotHandler)
    thread = asyncio.to_thread(server.serve_forever, poll_interval=0.5)
    asyncio.get_event_loop().create_task(thread)
    logging.info("Snapshot HTTP server on %s:%s (/snapshot)", HOST, SNAPSHOT_PORT)
    return server


async def handle_tcp(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    addr = writer.get_extra_info("peername")
    logging.info("TCP connected: %s", addr)
    try:
        while not reader.at_eof():
            line = await reader.readline()
            if not line:
                break
            try:
                data = json.loads(line.decode().strip())
            except json.JSONDecodeError:
                logging.warning("Bad JSON from %s: %s", addr, line)
                continue
            await hub.update_device(data)
    except Exception as exc:  # noqa: BLE001
        logging.error("TCP handler error: %s", exc)
    finally:
        writer.close()
        await writer.wait_closed()
        logging.info("TCP disconnected: %s", addr)


async def handle_ws(ws: WebSocketServerProtocol) -> None:
    logging.info("WS connected: %s", ws.remote_address)
    hub.ws_clients.add(ws)
    try:
        # Send current state (with history) on connect
        async with hub.lock:
            for dev in hub.devices.values():
                payload = asdict(dev)
                payload["history"] = hub.history.get(dev.device_id, [])
                await ws.send(json.dumps(payload))
        async for _ in ws:
            # Broadcast-only; we ignore inbound messages.
            pass
    except Exception as exc:  # noqa: BLE001
        logging.warning("WS error: %s", exc)
    finally:
        hub.ws_clients.discard(ws)
        logging.info("WS disconnected: %s", ws.remote_address)


async def main() -> None:
    tcp_server = await asyncio.start_server(handle_tcp, HOST, TCP_PORT)
    ws_server = await websockets.serve(handle_ws, HOST, WS_PORT, ping_interval=20, ping_timeout=20)
    snapshot_server = start_snapshot_server()

    logging.info("TCP server listening on %s:%s", HOST, TCP_PORT)
    logging.info("WS server listening on %s:%s (path /ws)", HOST, WS_PORT)
    logging.info("Snapshot available at http://%s:%s/snapshot", HOST, SNAPSHOT_PORT)

    offline_task = asyncio.create_task(hub.mark_offline())

    async with tcp_server, ws_server:
        await asyncio.gather(tcp_server.serve_forever(), ws_server.wait_closed(), offline_task)
    snapshot_server.shutdown()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        logging.info("Server stopped")
