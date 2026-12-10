'use client';

import React, { useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import type { RunReportFeatureCsiItem } from '@/lib/report/buildRunReport';

interface FeatureOverlayChartProps {
  features: RunReportFeatureCsiItem[];
}

export default function FeatureOverlayChart({ features }: FeatureOverlayChartProps) {
  const [selectedKey, setSelectedKey] = useState<string>(
    features.length > 0 ? features[0].key : ''
  );

  if (!features || features.length === 0) {
    return null;
  }

  const activeFeature = features.find(f => f.key === selectedKey) || features[0];
  const bins = activeFeature?.bins;
  const hasBins = Array.isArray(bins) && bins.length > 0;

  const isCrit = activeFeature.status === 'CRITICAL';
  const isWarn = activeFeature.status === 'WARNING';

  const statusBadgeClass = isCrit
    ? 'bg-rose-500/20 text-rose-400 border-rose-500/30'
    : isWarn
    ? 'bg-amber-500/20 text-amber-400 border-amber-500/30'
    : 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30';

  return (
    <section className="bg-slate-900 border border-slate-800 rounded-2xl p-6 mb-6 shadow-sm print-card print:p-4">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-300 print-text-dark flex items-center gap-2">
            <span>📊</span>
            <span>กราฟเทียบการกระจายรายตัวแปร (Reference vs Current Overlay)</span>
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            เปรียบเทียบสัดส่วนประชากรในแต่ละช่วง (Bin) ระหว่างข้อมูลอ้างอิง (Reference) และข้อมูลงวดปัจจุบัน (Current)
          </p>
        </div>

        <div className="flex items-center gap-2 no-print">
          <label htmlFor="overlay-feature-select" className="text-xs text-slate-400">
            เลือกตัวแปร (เรียงตาม CSI สูงสุด):
          </label>
          <select
            id="overlay-feature-select"
            value={activeFeature.key}
            onChange={e => setSelectedKey(e.target.value)}
            className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-indigo-500 font-medium"
          >
            {features.map(f => (
              <option key={f.key} value={f.key}>
                {f.displayName} (CSI: {f.csiValue !== null ? f.csiValue.toFixed(4) : '—'}) [{f.statusLabel}]
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Selected Feature Summary Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-950/60 border border-slate-800 rounded-xl p-3.5 mb-4 text-xs">
        <div className="flex items-center gap-3">
          <span className="font-bold text-slate-100">{activeFeature.displayName}</span>
          {activeFeature.displayName !== activeFeature.key && (
            <span className="font-mono text-[11px] text-slate-500">({activeFeature.key})</span>
          )}
          <span className={`px-2 py-0.5 rounded border text-[10px] font-bold ${statusBadgeClass}`}>
            {activeFeature.statusLabel}
          </span>
        </div>

        <div className="flex items-center gap-4 font-mono">
          <div>
            <span className="text-slate-500 font-sans mr-1.5">ค่า CSI:</span>
            <span className={`font-bold ${isCrit ? 'text-rose-400' : isWarn ? 'text-amber-400' : 'text-emerald-400'}`}>
              {activeFeature.csiValue !== null ? activeFeature.csiValue.toFixed(4) : '—'}
            </span>
          </div>
          <div className="text-slate-400">
            <span className="text-slate-500 font-sans mr-1">เกณฑ์เตือน/วิกฤต:</span>
            <span>
              {typeof activeFeature.warnThreshold === 'number'
                ? activeFeature.warnThreshold.toFixed(2)
                : activeFeature.warnThreshold}
              {' / '}
              {typeof activeFeature.critThreshold === 'number'
                ? activeFeature.critThreshold.toFixed(2)
                : activeFeature.critThreshold}
            </span>
          </div>
        </div>
      </div>

      {!hasBins ? (
        <div className="bg-slate-950/40 border border-slate-800 rounded-xl p-8 text-center text-xs text-slate-400">
          <p className="text-base mb-1">ℹ️ รอบนี้ไม่มีข้อมูลการกระจายเก็บไว้</p>
          <p className="text-slate-500">
            ไม่พบข้อมูลสัดส่วน bin ของตัวแปรนี้ในบันทึกรอบเก่า จึงไม่สามารถวาดกราฟเปรียบเทียบได้
          </p>
        </div>
      ) : (
        <div className="w-full h-[280px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={bins}
              margin={{ top: 10, right: 20, left: 0, bottom: 20 }}
              barGap={4}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10, fill: '#94a3b8' }}
                interval={0}
                angle={bins.length > 6 ? -20 : 0}
                textAnchor={bins.length > 6 ? 'end' : 'middle'}
                height={bins.length > 6 ? 50 : 30}
              />
              <YAxis
                tick={{ fontSize: 10, fill: '#94a3b8' }}
                tickFormatter={v => `${v}%`}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  borderColor: '#334155',
                  borderRadius: '0.75rem',
                  fontSize: '12px',
                  color: '#f1f5f9',
                }}
                formatter={(value: unknown, name: unknown) => [
                  `${Number(value).toFixed(2)}%`,
                  String(name),
                ]}
              />
              <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} />
              <Bar
                dataKey="referencePct"
                name="อ้างอิง (Reference %)"
                fill="#64748b"
                fillOpacity={0.75}
                radius={[4, 4, 0, 0]}
              />
              <Bar
                dataKey="actualPct"
                name="งวดปัจจุบัน (Current %)"
                fill="#6366f1"
                fillOpacity={0.9}
                radius={[4, 4, 0, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
