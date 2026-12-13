'use client';

import React from 'react';
import Link from 'next/link';
import PrepareDraftBaselineButton from './PrepareDraftBaselineButton';

interface ReportActionsProps {
  modelId?: string;
  runId?: string;
  fileName?: string;
  period?: string;
  isBuiltIn?: boolean;
}

export default function ReportActions({
  modelId,
  runId,
  fileName,
  period,
  isBuiltIn = false,
}: ReportActionsProps) {
  const handlePrint = () => {
    if (typeof window !== 'undefined') {
      window.print();
    }
  };

  const backUrl = modelId ? `/dashboard?modelId=${encodeURIComponent(modelId)}` : '/dashboard';

  return (
    <div className="no-print bg-white border-b border-indigo-200 px-6 py-3.5 flex flex-wrap items-center justify-between gap-3 sticky top-0 z-50 shadow-sm">
      <div className="flex items-center gap-3">
        <Link
          href={backUrl}
          className="text-xs px-3 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 hover:text-indigo-900 transition-colors flex items-center gap-1.5 font-medium border border-indigo-200"
        >
          <span>←</span>
          <span>กลับแดชบอร์ด</span>
        </Link>
        <span className="text-xs text-slate-600 font-mono">|</span>
        <span className="text-xs font-semibold text-slate-800">
          รายงานผลการติดตามโมเดลประจำรอบ (Per-run Drift Report)
        </span>
      </div>

      <div className="flex items-center gap-2">
        {modelId && runId && (
          <PrepareDraftBaselineButton
            modelId={modelId}
            runId={runId}
            fileName={fileName || runId}
            period={period || 'ไม่ระบุงวด'}
            isBuiltIn={isBuiltIn}
          />
        )}
        <button
          onClick={handlePrint}
          className="text-xs px-3.5 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 transition-colors flex items-center gap-1.5 font-medium shadow-sm cursor-pointer"
          title="พิมพ์รายงานหรือบันทึกเป็น PDF (Ctrl/Cmd+P)"
        >
          <span>🖨️</span>
          <span>พิมพ์รายงาน / บันทึก PDF</span>
        </button>
      </div>
    </div>
  );
}
