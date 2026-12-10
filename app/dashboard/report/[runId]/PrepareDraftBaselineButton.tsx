'use client';

import React, { useState } from 'react';

interface PrepareDraftBaselineModalProps {
  modelId: string;
  runId: string;
  fileName: string;
  period: string;
  isBuiltIn?: boolean;
}

export default function PrepareDraftBaselineButton({
  modelId,
  runId,
  fileName,
  period,
  isBuiltIn = false,
}: PrepareDraftBaselineModalProps) {
  const [open, setOpen] = useState(false);
  const [author, setAuthor] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  if (isBuiltIn) {
    return (
      <button
        type="button"
        disabled
        title="โมเดลมาตรฐาน (Built-in) ไม่รองรับการสร้างร่าง baseline ใหม่"
        className="text-xs px-3 py-1.5 rounded-lg bg-slate-800/60 text-slate-500 border border-slate-700/60 cursor-not-allowed flex items-center gap-1.5"
      >
        <span>📄</span>
        <span>เตรียม baseline ใหม่ (ยังไม่รองรับสำหรับ Built-in)</span>
      </button>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!author.trim() || !reason.trim()) {
      setErrorMsg('กรุณาระบุชื่อผู้ดำเนินการและเหตุผลให้ครบถ้วน');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await fetch(
        `/api/registry/models/${encodeURIComponent(modelId)}/prepare-draft-baseline`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            runId,
            author: author.trim(),
            reason: reason.trim(),
          }),
        }
      );

      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'ไม่สามารถสร้างร่าง baseline ได้');
        return;
      }

      setSuccessMsg(
        `✅ ${data.message} — เวอร์ชัน ACTIVE ปัจจุบัน (${data.activeVersion}) ยังคงทำงานตามปกติไม่เปลี่ยนแปลง`
      );
      setAuthor('');
      setReason('');
    } catch {
      setErrorMsg('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          setErrorMsg(null);
          setSuccessMsg(null);
        }}
        className="text-xs px-3.5 py-1.5 rounded-lg bg-slate-800 text-indigo-300 hover:bg-indigo-950/60 hover:text-indigo-200 transition-colors flex items-center gap-1.5 font-medium border border-indigo-500/30 cursor-pointer"
        title="สร้างร่าง Baseline เวอร์ชันใหม่ (DRAFT) โดยไม่กระทบ ACTIVE Baseline"
      >
        <span>📋</span>
        <span>เตรียม baseline ใหม่ (ร่าง)</span>
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 text-left">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 max-w-lg w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <span>📋</span>
                <span>เตรียม Baseline ใหม่เป็นฉบับร่าง (Draft)</span>
              </h3>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-slate-400 hover:text-white text-xs p-1"
              >
                ✕
              </button>
            </div>

            <div className="bg-indigo-950/30 border border-indigo-500/30 rounded-xl p-3 text-xs text-indigo-200 space-y-1">
              <p className="font-semibold">รอบต้นทาง: {fileName} ({period})</p>
              <p className="text-[11px] text-indigo-300/90 leading-relaxed">
                • ระบบจะสร้าง Baseline ฉบับร่าง (สถานะ <strong>DRAFT</strong>) โดยอ้างอิงโครงสร้างจาก Baseline ปัจจุบันและเกณฑ์ของรอบนี้
                <br />
                • <strong>ไม่เปลี่ยนแปลง ACTIVE Baseline ที่ใช้งานอยู่</strong> ท่านต้องไปอัปโหลดชุดข้อมูล Reference ใหม่และกดยืนยัน/Activate ในหน้า Registry ด้วยตนเอง
              </p>
            </div>

            <div className="bg-slate-950/80 border border-amber-500/20 rounded-xl p-2.5 text-[11px] text-amber-300">
              ℹ️ ระบบใช้รหัสผ่านร่วม (Shared Access Code) ไม่ใช่บัญชีรายบุคคล ชื่อผู้ดำเนินการเป็นการระบุตัวเอง (Self-declared) เพื่อบันทึกใน Audit Log
            </div>

            {errorMsg && (
              <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 text-xs text-rose-300">
                ⚠️ {errorMsg}
              </div>
            )}

            {successMsg && (
              <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3 text-xs text-emerald-300 leading-relaxed">
                {successMsg}
              </div>
            )}

            {!successMsg && (
              <form onSubmit={handleSubmit} className="space-y-3">
                <div>
                  <label className="text-xs font-semibold text-slate-300 block mb-1">
                    ชื่อผู้ดำเนินการ (บังคับ) <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={author}
                    onChange={e => setAuthor(e.target.value)}
                    placeholder="กรอกชื่อ-นามสกุล หรือ รหัสพนักงาน"
                    required
                    disabled={submitting}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-xs text-white outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-300 block mb-1">
                    เหตุผลในการเตรียม Baseline ใหม่ (บังคับ) <span className="text-rose-400">*</span>
                  </label>
                  <textarea
                    rows={3}
                    value={reason}
                    onChange={e => setReason(e.target.value)}
                    placeholder="ระบุเหตุผล เช่น เตรียมปรับ baseline รองรับแคมเปญ Mobile App หลังตรวจพบการเปลี่ยนของพอร์ต..."
                    required
                    disabled={submitting}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-xs text-white outline-none focus:border-indigo-500"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg text-xs font-medium bg-slate-800 text-slate-300 hover:bg-slate-700"
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || !author.trim() || !reason.trim()}
                    className="px-4 py-2 rounded-lg text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {submitting ? 'กำลังสร้างร่าง...' : 'ยืนยันสร้างร่าง Baseline'}
                  </button>
                </div>
              </form>
            )}

            {successMsg && (
              <div className="flex items-center justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-500"
                >
                  ปิดหน้าต่าง
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
