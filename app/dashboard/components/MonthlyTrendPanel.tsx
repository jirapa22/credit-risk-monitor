'use client';

import React, { useMemo, useState } from 'react';
import {
  ComposedChart,
  Line,
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import {
  buildMonthlyTrendData,
  type TrendInputLog,
  type MonthlyTrendPoint,
} from '@/lib/report/trendData';

interface MonthlyTrendPanelProps {
  logs: TrendInputLog[];
  modelId?: string;
}

type TrendMetricTab = 'psi' | 'bad_rate' | 'auc';

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: MonthlyTrendPoint }>;
  activeTab: TrendMetricTab;
}

function MonthlyTrendTooltip({ active, payload, activeTab }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0].payload;

  return (
    <div className="bg-slate-900 border border-slate-700/90 rounded-xl p-3 shadow-2xl text-xs space-y-1.5 max-w-xs z-50">
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1">
        <span className="font-bold text-cyan-300 font-mono">{pt.period}</span>
        <span
          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
            pt.isBlocked
              ? 'bg-fuchsia-500/20 text-fuchsia-300 border border-fuchsia-500/30'
              : pt.verdict === 'CRITICAL'
              ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
              : pt.verdict === 'WARNING'
              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
              : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
          }`}
        >
          {pt.isBlocked ? 'ถูกบล็อก / INVALID' : pt.verdict}
        </span>
      </div>

      <div className="text-[11px] text-slate-300 truncate" title={pt.fileName}>
        📁 {pt.fileName}
      </div>
      {pt.totalRoundsInPeriod > 1 && (
        <div className="text-[10px] text-indigo-300">
          แสดงรอบล่าสุด (จากทั้งหมด {pt.totalRoundsInPeriod} รอบในงวดนี้)
        </div>
      )}

      {pt.isBlocked ? (
        <div className="text-[11px] text-fuchsia-300 bg-fuchsia-950/30 p-2 rounded border border-fuchsia-500/20">
          รอบนี้ข้อมูลไม่ผ่านเกณฑ์การตรวจสอบ (แสดงแยกเป็นจุด ไม่เชื่อมต่อเส้นแนวโน้ม)
        </div>
      ) : (
        <div className="space-y-1 font-mono text-[11px] bg-slate-950/50 p-2 rounded border border-slate-800">
          {activeTab === 'psi' && (
            <>
              <div className="flex justify-between">
                <span className="text-slate-400 font-sans">PSI รวม:</span>
                <span className="font-bold text-indigo-300">
                  {pt.psi !== null ? pt.psi.toFixed(4) : '—'}
                </span>
              </div>
              <div className="flex justify-between text-[10px] text-slate-500">
                <span className="font-sans">เกณฑ์เฝ้าระวัง / วิกฤต (รอบนี้):</span>
                <span>
                  {pt.psiWarningThreshold.toFixed(2)} / {pt.psiCriticalThreshold.toFixed(2)}
                </span>
              </div>
            </>
          )}

          {activeTab === 'bad_rate' && (
            <div className="flex justify-between">
              <span className="text-slate-400 font-sans">Bad Rate จริง:</span>
              <span className="font-bold text-rose-300">
                {pt.badRatePct !== null ? `${pt.badRatePct.toFixed(2)}%` : 'ไม่มีข้อมูลเฉลย'}
              </span>
            </div>
          )}

          {activeTab === 'auc' && (
            <>
              <div className="flex justify-between">
                <span className="text-slate-400 font-sans">AUC (ROC):</span>
                <span className="font-bold text-emerald-300">
                  {pt.auc !== null ? pt.auc.toFixed(4) : 'ไม่มีข้อมูลเฉลย'}
                </span>
              </div>
              {pt.aucThreshold !== null && (
                <div className="flex justify-between text-[10px] text-slate-500">
                  <span className="font-sans">เกณฑ์ขั้นต่ำ AUC:</span>
                  <span>{pt.aucThreshold.toFixed(2)}</span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <div className="text-[10px] text-slate-400 pt-1 flex items-center justify-between">
        <span>ชุดกฎ: {pt.ruleSetInfo}</span>
        {pt.runId && (
          <span className="text-indigo-400 font-semibold">คลิกจุดเพื่อเปิดรายงาน →</span>
        )}
      </div>
    </div>
  );
}

export default function MonthlyTrendPanel({ logs, modelId }: MonthlyTrendPanelProps) {
  const [activeTab, setActiveTab] = useState<TrendMetricTab>('psi');

  const trendData = useMemo(() => buildMonthlyTrendData(logs), [logs]);
  const hasLongPeriodLabel = useMemo(
    () => trendData.some(d => d.period.length > 10),
    [trendData],
  );

  if (trendData.length === 0) {
    return null;
  }

  const handleOpenReport = (pt: MonthlyTrendPoint | undefined) => {
    if (!pt || !pt.runId) return;
    const url = modelId
      ? `/dashboard/report/${encodeURIComponent(pt.runId)}?modelId=${encodeURIComponent(modelId)}`
      : `/dashboard/report/${encodeURIComponent(pt.runId)}`;
    window.location.href = url;
  };

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 mb-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
            <span>📈</span>
            <span>แนวโน้มรายงวด (Monthly Trend — กดจุดเพื่อเปิดรายงานรอบนั้น)</span>
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">
            แสดงเส้นแนวโน้มตามงวดพร้อมเกณฑ์จากชุดกฎของแต่ละรอบ (รอบที่ถูกบล็อกแสดงแยกเป็นจุด ไม่เชื่อมต่อเส้น)
          </p>
        </div>

        <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('psi')}
            className={`px-3 py-1 rounded-lg font-medium transition ${
              activeTab === 'psi'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            PSI รวม
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('bad_rate')}
            className={`px-3 py-1 rounded-lg font-medium transition ${
              activeTab === 'bad_rate'
                ? 'bg-rose-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Bad Rate (%)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('auc')}
            className={`px-3 py-1 rounded-lg font-medium transition ${
              activeTab === 'auc'
                ? 'bg-emerald-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            AUC (ROC)
          </button>
        </div>
      </div>

      <div className="w-full h-[290px]">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={trendData}
            margin={{
              top: 10,
              right: 24,
              bottom: hasLongPeriodLabel ? 28 : 20,
              left: hasLongPeriodLabel ? 40 : 8,
            }}
            onClick={(state) => {
              const idx = typeof state?.activeTooltipIndex === 'number'
                ? state.activeTooltipIndex
                : typeof state?.activeTooltipIndex === 'string'
                ? parseInt(state.activeTooltipIndex, 10)
                : -1;
              if (idx >= 0 && idx < trendData.length) {
                handleOpenReport(trendData[idx]);
              }
            }}
            style={{ cursor: 'pointer' }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
            <XAxis
              dataKey="period"
              interval={trendData.length <= 12 ? 0 : 'preserveStartEnd'}
              angle={hasLongPeriodLabel ? -15 : 0}
              textAnchor={hasLongPeriodLabel ? 'end' : 'middle'}
              height={hasLongPeriodLabel ? 52 : 30}
              padding={{ left: hasLongPeriodLabel ? 36 : 16, right: 16 }}
              tick={{ fontSize: 10, fill: '#94a3b8' }}
              dy={hasLongPeriodLabel ? 6 : 0}
            />
            <YAxis
              tick={{ fontSize: 10, fill: '#94a3b8' }}
              tickFormatter={v =>
                activeTab === 'bad_rate' ? `${Number(v).toFixed(1)}%` : Number(v).toFixed(2)
              }
              domain={activeTab === 'auc' ? [0.4, 1.0] : ['auto', 'auto']}
            />
            <Tooltip
              content={<MonthlyTrendTooltip activeTab={activeTab} />}
              wrapperStyle={{ zIndex: 50, outline: 'none' }}
            />
            <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '10px' }} />

            {activeTab === 'psi' && (
              <>
                <Line
                  type="stepAfter"
                  dataKey="psiWarningThreshold"
                  name="เกณฑ์เฝ้าระวัง (ตามชุดกฎรอบนั้น)"
                  stroke="#f59e0b"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="stepAfter"
                  dataKey="psiCriticalThreshold"
                  name="เกณฑ์วิกฤต (ตามชุดกฎรอบนั้น)"
                  stroke="#ef4444"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="linear"
                  dataKey="psi"
                  name="PSI รวม"
                  stroke="#6366f1"
                  strokeWidth={2.5}
                  dot={{ r: 5, fill: '#6366f1', stroke: '#e0e7ff', strokeWidth: 1.5 }}
                  activeDot={{
                    r: 7,
                    onClick: (_e: unknown, payload: unknown) => {
                      const p = payload as { payload?: MonthlyTrendPoint };
                      handleOpenReport(p?.payload);
                    },
                  }}
                  connectNulls={false}
                />
              </>
            )}

            {activeTab === 'bad_rate' && (
              <Line
                type="linear"
                dataKey="badRatePct"
                name="Bad Rate จริง (%)"
                stroke="#fb7185"
                strokeWidth={2.5}
                dot={{ r: 5, fill: '#fb7185', stroke: '#ffe4e6', strokeWidth: 1.5 }}
                activeDot={{
                  r: 7,
                  onClick: (_e: unknown, payload: unknown) => {
                    const p = payload as { payload?: MonthlyTrendPoint };
                    handleOpenReport(p?.payload);
                  },
                }}
                connectNulls={false}
              />
            )}

            {activeTab === 'auc' && (
              <>
                <Line
                  type="stepAfter"
                  dataKey="aucThreshold"
                  name="เกณฑ์ขั้นต่ำ AUC (ตามรอบนั้น)"
                  stroke="#f59e0b"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="linear"
                  dataKey="auc"
                  name="AUC (ROC)"
                  stroke="#34d399"
                  strokeWidth={2.5}
                  dot={{ r: 5, fill: '#34d399', stroke: '#d1fae5', strokeWidth: 1.5 }}
                  activeDot={{
                    r: 7,
                    onClick: (_e: unknown, payload: unknown) => {
                      const p = payload as { payload?: MonthlyTrendPoint };
                      handleOpenReport(p?.payload);
                    },
                  }}
                  connectNulls={false}
                />
              </>
            )}

            {/* Standalone markers for Blocked / Invalid runs */}
            <Scatter
              dataKey="blockedMarker"
              name="รอบที่ถูกบล็อก / ข้อมูลไม่ผ่าน"
              fill="#e879f9"
              shape="diamond"
              onClick={(entry: { payload?: MonthlyTrendPoint }) => {
                handleOpenReport(entry?.payload);
              }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
