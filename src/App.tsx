import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Activity,
  BellRing,
  CheckCircle2,
  Cpu,
  Droplets,
  Filter,
  Flame,
  Gauge,
  Network,
  PauseCircle,
  Play,
  RadioTower,
  Search,
  ShieldAlert,
  Signal,
  Thermometer,
  TimerReset,
  XCircle
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';

type Status = 'NORMAL' | 'EMPTY' | 'BLOCKAGE' | 'HIGH_FLOW' | 'OFFLINE';

type Condition = 'FLOWING' | 'STOPPED' | 'UNKNOWN';

interface DeviceMessage {
  device_id: string;
  tube: 'AIR' | 'LIQUID';
  drip_rate: number;
  flow_rate: number;
  remaining_time: number;
  condition: Condition;
  status: Status;
  patient_status: string;
  ts?: number;
}

interface DeviceState extends DeviceMessage {
  lastSeen: number;
  history: { t: number; drip_rate: number; flow_rate: number }[];
}

interface AlertItem {
  id: string;
  deviceId: string;
  status: Status;
  message: string;
  time: number;
}

const statusColors: Record<Status, string> = {
  NORMAL: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  EMPTY: 'bg-red-100 text-red-800 border-red-200',
  BLOCKAGE: 'bg-yellow-100 text-yellow-800 border-yellow-200',
  HIGH_FLOW: 'bg-orange-100 text-orange-800 border-orange-200',
  OFFLINE: 'bg-slate-100 text-slate-700 border-slate-200'
};

const statusDot: Record<Status, string> = {
  NORMAL: 'bg-emerald-500',
  EMPTY: 'bg-red-500',
  BLOCKAGE: 'bg-yellow-500',
  HIGH_FLOW: 'bg-orange-500',
  OFFLINE: 'bg-slate-400'
};

const WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:8000/ws';
const SNAPSHOT_URL = import.meta.env.VITE_SNAPSHOT_URL || 'http://localhost:8001/snapshot';

function formatTime(ts: number) {
  return new Date(ts).toLocaleTimeString();
}

const MAX_HISTORY = 120; // 2 minutes at 1s cadence
const OFFLINE_THRESHOLD = 7000; // ms

export default function App() {
  const [devices, setDevices] = useState<Record<string, DeviceState>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Status | 'ALL'>('ALL');
  const wsRef = useRef<WebSocket | null>(null);
  const retryRef = useRef<number>(0);

  useEffect(() => {
    connectWs();
    const offlineTimer = setInterval(markOffline, 2000);
    // warm start from persisted snapshot (non-blocking)
    fetchSnapshot();
    return () => {
      clearInterval(offlineTimer);
      wsRef.current?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connectWs = () => {
    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;

    ws.onopen = () => {
      retryRef.current = 0;
    };

    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as DeviceMessage & { history?: { t: number; drip_rate: number; flow_rate: number }[] };
        if (!payload.device_id) return;
        const ts = payload.ts ?? Date.now();
        setDevices((prev) => {
          const prevDevice = prev[payload.device_id];
          const incomingHistory = payload.history ?? prevDevice?.history ?? [];
          const historyFromPayload = incomingHistory.length
            ? incomingHistory.slice(-MAX_HISTORY)
            : [
                ...(prevDevice?.history || []),
                { t: ts, drip_rate: payload.drip_rate, flow_rate: payload.flow_rate }
              ].slice(-MAX_HISTORY);

          const lastPrev = prevDevice?.history?.[prevDevice.history.length - 1];
          const lastIncoming = historyFromPayload[historyFromPayload.length - 1];
          const historyUnchanged =
            prevDevice?.history &&
            prevDevice.history.length === historyFromPayload.length &&
            lastPrev?.t === lastIncoming?.t &&
            lastPrev?.drip_rate === lastIncoming?.drip_rate &&
            lastPrev?.flow_rate === lastIncoming?.flow_rate;

          const samePayloadFields =
            prevDevice &&
            prevDevice.status === payload.status &&
            prevDevice.drip_rate === payload.drip_rate &&
            prevDevice.flow_rate === payload.flow_rate &&
            prevDevice.remaining_time === payload.remaining_time &&
            prevDevice.condition === payload.condition &&
            prevDevice.patient_status === payload.patient_status &&
            prevDevice.tube === payload.tube;

          if (prevDevice && historyUnchanged && samePayloadFields) {
            return prev;
          }

          const nextDevice: DeviceState = {
            ...payload,
            lastSeen: ts,
            history: historyFromPayload
          };

          return {
            ...prev,
            [payload.device_id]: nextDevice
          };
        });
        setSelectedId((prev) => prev || payload.device_id);
        maybeAddAlert(payload);
      } catch (err) {
        console.error('WS parse error', err);
      }
    };

    ws.onclose = () => {
      const backoff = Math.min(1000 * 2 ** retryRef.current, 15000);
      retryRef.current += 1;
      setTimeout(connectWs, backoff);
    };
  };

  const markOffline = () => {
    const now = Date.now();
    setDevices((prev) => {
      let changed = false;
      const next: Record<string, DeviceState> = {};
      for (const [id, d] of Object.entries(prev)) {
        const offline = now - d.lastSeen > OFFLINE_THRESHOLD && d.status !== 'OFFLINE';
        if (offline) changed = true;
        next[id] = offline ? { ...d, status: 'OFFLINE', condition: 'UNKNOWN' } : d;
      }
      return changed ? next : prev;
    });
  };

  const maybeAddAlert = (d: DeviceMessage) => {
    if (!['EMPTY', 'BLOCKAGE', 'HIGH_FLOW'].includes(d.status)) return;
    const time = Date.now();
    setAlerts((prev) => [
      {
        id: `${d.device_id}-${time}`,
        deviceId: d.device_id,
        status: d.status,
        message: `${d.device_id} -> ${d.status}`,
        time
      },
      ...prev
    ].slice(0, 50));
  };

  const deviceList = useMemo(() => {
    const arr = Object.values(devices);
    return arr
      .filter((d) => (filter === 'ALL' ? true : d.status === filter))
      .filter((d) =>
        d.device_id.toLowerCase().includes(search.toLowerCase()) ||
        d.patient_status.toLowerCase().includes(search.toLowerCase())
      )
      .sort((a, b) => {
        const priority = (s: Status) =>
          s === 'EMPTY' || s === 'BLOCKAGE' ? 0 :
          s === 'HIGH_FLOW' ? 1 :
          s === 'OFFLINE' ? 2 : 3;
        return priority(a.status) - priority(b.status) || b.lastSeen - a.lastSeen;
      });
  }, [devices, filter, search]);

  const selected = selectedId ? devices[selectedId] : undefined;

  const summary = useMemo(() => {
    const total = Object.keys(devices).length;
    const critical = Object.values(devices).filter((d) =>
      ['EMPTY', 'BLOCKAGE', 'HIGH_FLOW'].includes(d.status)
    ).length;
    const offline = Object.values(devices).filter((d) => d.status === 'OFFLINE').length;
    return { total, critical, offline };
  }, [devices]);

  const fetchSnapshot = async () => {
    try {
      const res = await fetch(SNAPSHOT_URL, { cache: 'no-store' });
      if (!res.ok) return;
      const snap = await res.json() as {
        devices: Record<string, DeviceMessage & { ts: number }>;
        history: Record<string, { t: number; drip_rate: number; flow_rate: number }[]>;
      };
      const now = Date.now();
      setDevices((prev) => {
        const merged = { ...prev };
        Object.entries(snap.devices || {}).forEach(([id, dev]) => {
          merged[id] = {
            ...dev,
            lastSeen: dev.ts ?? now,
            history: (snap.history?.[id] || []).slice(-MAX_HISTORY)
          };
        });
        return merged;
      });
      if (!selectedId) {
        const first = Object.keys(snap.devices || {})[0];
        if (first) setSelectedId(first);
      }
    } catch (err) {
      console.warn('snapshot fetch failed', err);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      <aside className="w-72 bg-white border-r border-slate-200 h-screen sticky top-0 flex flex-col">
        <div className="p-6 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white flex items-center justify-center shadow-lg shadow-blue-200">
              <Droplets size={26} />
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-400 uppercase tracking-[0.2em]">IV MONITOR</p>
              <h1 className="text-xl font-black tracking-tight">Realtime Dashboard</h1>
            </div>
          </div>
        </div>
        <div className="p-4 space-y-4">
          <div className="flex items-center gap-2 px-3 py-2.5 bg-slate-100 rounded-2xl">
            <Network size={18} className="text-blue-600" />
            <div className="text-xs">
              <p className="font-bold">WebSocket</p>
              <p className="text-slate-500 truncate">{WS_URL}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search device or patient"
                className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-200 outline-none text-sm"
              />
            </div>
            <button
              onClick={() => setFilter('ALL')}
              className={`p-2 rounded-xl border ${filter === 'ALL' ? 'bg-blue-600 text-white border-blue-600' : 'border-slate-200 text-slate-600'}`}
              title="Clear filter"
            >
              <Filter size={16} />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2 text-xs">
            {(['ALL', 'NORMAL', 'EMPTY', 'BLOCKAGE', 'HIGH_FLOW', 'OFFLINE'] as const).map((s) => (
              <button
                key={s}
                onClick={() => setFilter(s as Status | 'ALL')}
                className={`px-2 py-2 rounded-xl border text-center ${
                  filter === s
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'border-slate-200 text-slate-600 bg-white'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
          <div className="space-y-3">
            <SummaryTile
              icon={<Signal className="text-emerald-600" size={18} />}
              label="Total Devices"
              value={summary.total}
              tone="emerald"
            />
            <SummaryTile
              icon={<ShieldAlert className="text-red-600" size={18} />}
              label="Critical"
              value={summary.critical}
              tone="red"
            />
            <SummaryTile
              icon={<TimerReset className="text-slate-600" size={18} />}
              label="Offline"
              value={summary.offline}
              tone="slate"
            />
          </div>
        </div>
        <div className="mt-auto p-4 border-t border-slate-100">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <RadioTower size={16} />
            <span>Updates every second • Auto reconnect</span>
          </div>
        </div>
      </aside>

      <main className="flex-1 p-8 space-y-8 overflow-y-auto h-screen">
        <header className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <h2 className="text-2xl font-bold">Live Devices</h2>
            <span className="px-3 py-1 text-xs rounded-full bg-blue-100 text-blue-700 border border-blue-200">
              {deviceList.length} visible
            </span>
          </div>
          <p className="text-sm text-slate-500">Streaming in real-time from ESP32 TCP gateway</p>
        </header>

        <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {deviceList.map((d) => (
            <DeviceCard
              key={d.device_id}
              device={d}
              selected={selectedId === d.device_id}
              onSelect={() => setSelectedId(d.device_id)}
            />
          ))}
          {deviceList.length === 0 && (
            <div className="col-span-full bg-white border border-dashed border-slate-200 rounded-2xl p-10 text-center text-slate-500">
              Waiting for data... send TCP JSON to port 5000.
            </div>
          )}
        </section>

        {deviceList.length > 1 && (
          <section className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs uppercase text-slate-500 font-semibold tracking-[0.2em]">Fleet Trends</p>
                <h3 className="text-lg font-bold">Multi-device live charts</h3>
              </div>
              <span className="text-xs text-slate-500">Showing drip + flow per device (last {MAX_HISTORY}s)</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {deviceList.map((d) => (
                <div key={`${d.device_id}-charts`} className="border border-slate-100 rounded-xl p-3 bg-slate-50">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${statusDot[d.status]}`} />
                      <p className="text-sm font-semibold text-slate-800">{d.device_id}</p>
                    </div>
                    <span className="text-[11px] text-slate-500">{new Date(d.lastSeen).toLocaleTimeString()}</span>
                  </div>
                  <div className="h-16">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={d.history}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                        <XAxis dataKey="t" hide />
                        <YAxis hide domain={['auto', 'auto']} />
                        <Area
                          type="natural"
                          connectNulls
                          dataKey="drip_rate"
                          stroke="#2563eb"
                          fill="#2563eb22"
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          isAnimationActive={false}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="h-16 mt-2">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={d.history}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                        <XAxis dataKey="t" hide />
                        <YAxis hide domain={['auto', 'auto']} />
                        <Area
                          type="natural"
                          connectNulls
                          dataKey="flow_rate"
                          stroke="#f97316"
                          fill="#f9731622"
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          isAnimationActive={false}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {selected && (
          <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="bg-white rounded-2xl border border-slate-200 p-6 lg:col-span-2 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <p className="text-xs uppercase text-slate-500 font-semibold tracking-[0.2em]">Live Trends</p>
                  <h3 className="text-lg font-bold">{selected.device_id}</h3>
                </div>
                <div className={`px-3 py-1 text-xs rounded-full border ${statusColors[selected.status]}`}>
                  {selected.status}
                </div>
              </div>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="50%">
                  <AreaChart data={selected.history}>
                    <defs>
                      <linearGradient id="drip" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#2563eb" stopOpacity={0.25}/>
                        <stop offset="95%" stopColor="#2563eb" stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false}/>
                    <XAxis dataKey="t" tickFormatter={(t) => new Date(t).toLocaleTimeString()} stroke="#94a3b8" fontSize={12}/>
                    <YAxis yAxisId="left" stroke="#2563eb" fontSize={12}/>
                    <Tooltip labelFormatter={(t) => formatTime(Number(t))}/>
                    <Area
                      yAxisId="left"
                      type="natural"
                      connectNulls
                      dataKey="drip_rate"
                      stroke="#2563eb"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="url(#drip)"
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
                <ResponsiveContainer width="100%" height="50%">
                  <AreaChart data={selected.history}>
                    <defs>
                      <linearGradient id="flow" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#f97316" stopOpacity={0.25}/>
                        <stop offset="95%" stopColor="#f97316" stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false}/>
                    <XAxis dataKey="t" tickFormatter={(t) => new Date(t).toLocaleTimeString()} stroke="#94a3b8" fontSize={12}/>
                    <YAxis stroke="#f97316" fontSize={12}/>
                    <Tooltip labelFormatter={(t) => formatTime(Number(t))}/>
                    <Area
                      type="natural"
                      connectNulls
                      dataKey="flow_rate"
                      stroke="#f97316"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="url(#flow)"
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Cpu size={18} className="text-slate-500"/>
                    <p className="text-sm font-semibold">Device Details</p>
                  </div>
                  <div className={`px-2 py-1 text-[10px] rounded-full border ${statusColors[selected.status]}`}>
                    {selected.condition}
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-3 mt-4 text-sm">
                  <Detail label="Tube" value={selected.tube}/>
                  <Detail label="Drip Rate" value={`${selected.drip_rate} drops/min`}/>
                  <Detail label="Flow Rate" value={`${selected.flow_rate} ml/s`}/>
                  <Detail label="Remaining" value={`${selected.remaining_time}s`}/>
                  <Detail label="Patient" value={selected.patient_status}/>
                  <Detail label="Last Seen" value={formatTime(selected.lastSeen)}/>
                </dl>
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
                <div className="flex items-center gap-2 mb-3">
                  <BellRing size={18} className="text-amber-500"/>
                  <p className="text-sm font-semibold">Alerts</p>
                </div>
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {alerts
                    .filter((a) => a.deviceId === selected.device_id)
                    .map((a) => (
                      <div key={a.id} className={`flex items-center gap-3 px-3 py-2 rounded-xl border ${statusColors[a.status]}`}>
                        <span className={`w-2 h-2 rounded-full ${statusDot[a.status]}`}/>
                        <div className="text-xs">
                          <p className="font-semibold">{a.message}</p>
                          <p className="text-slate-500">{formatTime(a.time)}</p>
                        </div>
                      </div>
                    ))}
                  {alerts.filter((a) => a.deviceId === selected.device_id).length === 0 && (
                    <p className="text-xs text-slate-500">No alerts.</p>
                  )}
                </div>
              </div>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

const SummaryTile = React.memo(function SummaryTile({
  icon,
  label,
  value,
  tone
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  tone: 'emerald' | 'red' | 'slate';
}) {
  const colors =
    tone === 'emerald'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-100'
      : tone === 'red'
      ? 'bg-red-50 text-red-700 border-red-100'
      : 'bg-slate-50 text-slate-700 border-slate-100';
  return (
    <div className={`flex items-center gap-3 p-3 rounded-xl border ${colors}`}>
      <div className="p-2 bg-white rounded-lg shadow-sm border border-white/60">{icon}</div>
      <div>
        <p className="text-xs uppercase tracking-[0.2em] font-semibold text-slate-500">{label}</p>
        <p className="text-xl font-black">{value}</p>
      </div>
    </div>
  );
});

const DeviceCard = React.memo(function DeviceCard({
  device,
  selected,
  onSelect
}: {
  device: DeviceState;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      onClick={onSelect}
      className={`w-full text-left bg-white border rounded-2xl p-4 shadow-sm transition-all ${
        selected ? 'ring-2 ring-blue-200 border-blue-300' : 'border-slate-200 hover:-translate-y-0.5 hover:shadow-md'
      }`}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className={`w-2.5 h-2.5 rounded-full ${statusDot[device.status]}`}/>
          <p className="font-semibold text-slate-800">{device.device_id}</p>
        </div>
        <div className={`text-[11px] px-2 py-1 rounded-full border ${statusColors[device.status]}`}>
          {device.status}
        </div>
      </div>
      <p className="text-xs text-slate-500 mt-1">Patient: {device.patient_status}</p>

      <div className="grid grid-cols-2 gap-3 text-sm mt-4">
        <Metric icon={<Gauge size={14}/>} label="Drip" value={`${device.drip_rate} drops/min`}/>
        <Metric icon={<Flame size={14}/>} label="Flow" value={`${device.flow_rate} ml/s`}/>
        <Metric icon={<Thermometer size={14}/>} label="Tube" value={device.tube}/>
        <Metric icon={<TimerReset size={14}/>} label="Remaining" value={`${device.remaining_time}s`}/>
      </div>

      <div className="flex items-center justify-between mt-4 text-xs text-slate-500">
        <span className="flex items-center gap-1">
          <Activity size={14} /> {device.condition}
        </span>
        <span>{new Date(device.lastSeen).toLocaleTimeString()}</span>
      </div>
    </button>
  );
});

const Metric = React.memo(function Metric({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2 bg-slate-50 rounded-xl px-3 py-2 border border-slate-100">
      <div className="text-slate-500">{icon}</div>
      <div>
        <p className="text-[11px] uppercase tracking-[0.2em] text-slate-500 font-semibold">{label}</p>
        <p className="text-sm font-semibold">{value}</p>
      </div>
    </div>
  );
});

const Detail = React.memo(function Detail({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="bg-slate-50 border border-slate-100 rounded-xl px-3 py-2">
      <p className="text-[11px] uppercase tracking-[0.2em] text-slate-500 font-semibold">{label}</p>
      <p className="text-sm font-semibold text-slate-900">{value}</p>
    </div>
  );
});
