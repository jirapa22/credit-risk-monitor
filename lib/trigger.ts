/**
 * MLOps Trigger & Recommended Action Engine (Step 9 — Slide 12 Step 6: Monitoring → Trigger).
 *
 * Design principles:
 *   1. Rules are data (`TriggerRule[]`), never hard-coded if-else chains.
 *   2. `evaluateTrigger(run, model, history)` validates `model.triggerConfig` at load time
 *      (unique rule IDs, known condition types). If invalid, it falls back to `DEFAULT_TRIGGER_RULES`
 *      and emits a warning.
 *   3. Unavailable data (`NOT_AVAILABLE`) never triggers a positive `sectionStatus` condition.
 */
import type {
  DriftSectionStatus,
  DriftStatus,
  MonitoringRun,
  RuleSetConfig,
  TriggerCondition,
  TriggerDecision,
  TriggerEvidence,
  TriggerRule,
  TriggerSectionName,
} from './types';
import { getReferenceMeta } from './reference';
import { formatPValue } from './format';

const STATUS_RANK: Record<DriftStatus, number> = {
  STABLE: 0,
  WARNING: 1,
  CRITICAL: 2,
};

const KNOWN_CONDITION_TYPES = new Set([
  'validationBlocked',
  'validationIssuesAbove',
  'sectionStatus',
  'driftResolvedByExclusion',
  'flaggedPctAbove',
  'persistence',
  'not',
]);

const KNOWN_SECTIONS = new Set<TriggerSectionName>([
  'covariate',
  'missing',
  'label',
  'concept',
  'overall',
]);

const KNOWN_AT_LEAST = new Set(['WARNING', 'CRITICAL']);

// ─── Default Trigger Rules (R1–R9 in priority order) ─────────────────────────
export const DEFAULT_TRIGGER_RULES: TriggerRule[] = [
  {
    id: 'R1',
    priority: 1,
    when: [{ type: 'validationBlocked' }],
    action: 'BLOCKED_INVALID_DATA',
    severity: 'critical',
    message: 'แก้ไฟล์แล้วอัปโหลดใหม่',
    recommendedSteps: [
      'ตรวจสอบรายการข้อผิดพลาดระดับไฟล์และระดับแถวในส่วน Data Validation',
      'แก้ไขชื่อคอลัมน์ ชนิดข้อมูล หรือค่าที่อยู่นอกช่วงที่กำหนดในไฟล์ต้นทาง',
      'อัปโหลดไฟล์ที่แก้ไขแล้วใหม่อีกครั้งเพื่อเริ่มการตรวจวัด Drift',
    ],
  },
  {
    id: 'R1b',
    priority: 2,
    when: [{ type: 'validationIssuesAbove', rejectedPct: 1, warningRowPct: 1 }],
    action: 'INVESTIGATE_DATA',
    severity: 'warning',
    message: 'ชั้นตรวจข้อมูลตัดแถวไป X แถว (Y%) / พบแถวซ้ำ Z แถว — ผล drift คำนวณจากแถวที่เหลือ ตรวจระบบต้นทางก่อนใช้ผล',
    recommendedSteps: [
      'ตรวจสอบข้อผิดพลาดและคำเตือนในส่วน Data Validation',
      'ยืนยันกับระบบต้นทางเกี่ยวกับแถวที่ถูกตัดทิ้งหรือแถวซ้ำก่อนนำผล Drift ไปใช้',
      'แก้ไขข้อมูลที่ต้นทางหรือนำเข้าไฟล์ใหม่ที่ตัดแถวผิดปกติเรียบร้อยแล้ว',
    ],
  },
  {
    id: 'R2',
    priority: 3,
    when: [
      { type: 'driftResolvedByExclusion' },
    ],
    action: 'INVESTIGATE_DATA',
    severity: 'warning',
    message: 'สัญญาณ drift น่าจะมาจากข้อมูลผิด ตรวจแถวที่โดนธงก่อนสรุป',
    recommendedSteps: [
      'ตรวจสอบรายการแถวที่ถูกปักธงในชั้น Anomaly Screening (IQR / MAD / Cross-field / Isolation Forest / LOF)',
      'ยืนยันกับระบบต้นทางว่าแถวที่ผิดปกติเกิดจากความผิดพลาดของข้อมูล (เช่น หน่วยผิด หรือกรอกศูนย์เกิน) หรือเป็นลูกค้าจริง',
      'หากเป็นข้อมูลผิดพลาด ให้คัดกรองแถวดังกล่าวออก (Exclude Rows) เพื่อคำนวณ Drift ทางการใหม่',
    ],
  },
  {
    id: 'R3',
    priority: 4,
    when: [{ type: 'sectionStatus', section: 'missing', atLeast: 'CRITICAL' }],
    action: 'INVESTIGATE_DATA',
    severity: 'warning',
    message: 'ตรวจระบบต้นทาง ค่าว่างเพิ่มผิดปกติ (missing-as-a-feature)',
    recommendedSteps: [
      'ตรวจสอบ Pipeline ดึงข้อมูลและระบบรับใบสมัครต้นทางว่ามีการเปลี่ยนแปลง Schema หรือฟิลด์ส่งค่าว่างมาผิดปกติหรือไม่',
      'ตรวจสอบสัดส่วนการเติมค่า (Imputation Rate) ว่ารบกวนคะแนนของโมเดลหรือไม่',
      'ประสานทีมวิศวกรรมข้อมูลเพื่อแก้ไขต้นทางก่อนนำผลคะแนนไปใช้ตัดสินใจ',
    ],
  },
  {
    id: 'R4',
    priority: 5,
    when: [{ type: 'sectionStatus', section: 'concept', atLeast: 'CRITICAL' }],
    action: 'CONSIDER_RETRAIN',
    severity: 'critical',
    message: 'ความสัมพันธ์ระหว่างตัวแปรกับหนี้เสียเปลี่ยน โมเดลอาจใช้ไม่ได้แล้ว',
    recommendedSteps: [
      'ตรวจสอบค่า AUC, Gini และ KS รวมถึง Bad Rate ราย Bin เทียบกับชุดข้อมูลอ้างอิง (Reference Dataset)',
      'วิเคราะห์ตัวแปรที่อัตราหนี้เสียราย Bin เปลี่ยนแปลงไปจากทิศทางของคะแนนเดิม',
      'วางแผนพัฒนาโมเดลใหม่ (Retrain / Refit Scorecard) ด้วยข้อมูลที่มีผลลัพธ์ (Outcome Period) ล่าสุด',
    ],
  },
  {
    id: 'R5',
    priority: 6,
    when: [
      { type: 'sectionStatus', section: 'label', atLeast: 'CRITICAL' },
      {
        type: 'not',
        condition: { type: 'sectionStatus', section: 'concept', atLeast: 'WARNING' },
      },
    ],
    action: 'RECALIBRATE',
    severity: 'warning',
    message: 'อัตราหนี้เสียเปลี่ยนแต่ความสามารถจัดอันดับยังดี พิจารณาปรับ cut-off หรือ calibration แทนการ retrain',
    recommendedSteps: [
      'ความสามารถในการเรียงลำดับความเสี่ยง (Gini / AUC) ยังคงดีอยู่ จึงยังไม่จำเป็นต้องพัฒนาโมเดลใหม่ทั้งหมด',
      'ปรับพารามิเตอร์ Calibration (Offset / Base Odds) เพื่อให้ค่า PD สอดคล้องกับอัตราหนี้เสียจริงปัจจุบัน',
      'ทบทวนเกณฑ์คะแนนอนุมัติ (Score Cut-off) ให้สอดคล้องกับระดับความเสี่ยงที่ยอมรับได้ (Risk Appetite)',
    ],
  },
  {
    id: 'R6',
    priority: 7,
    when: [{ type: 'persistence', section: 'covariate', atLeast: 'CRITICAL', runs: 2 }],
    action: 'CONSIDER_RETRAIN',
    severity: 'critical',
    message: 'พบการเลื่อนของการกระจายตัวแปร (Covariate Drift) ระดับวิกฤตต่อเนื่องกัน 2 รอบ พิจารณาพัฒนาโมเดลใหม่ (Retrain)',
    recommendedSteps: [
      'การเปลี่ยนแปลงโครงสร้างประชากรลูกค้าเกิดขึ้นต่อเนื่องอย่างน้อย 2 รอบการติดตาม ไม่ใช่ความผันผวนชั่วคราว',
      'ประเมินผลกระทบของการเลื่อนตัวแปรต่อการกระจายคะแนน (PSI) และสัดส่วนลูกค้าในแต่ละเกรดความเสี่ยง',
      'เตรียมชุดข้อมูลล่าสุดเพื่อพิจารณา Retrain หรือปรับ Binning / น้ำหนักคะแนนของตัวแปรที่เปลี่ยนไป',
    ],
  },
  {
    id: 'R7',
    priority: 8,
    when: [{ type: 'sectionStatus', section: 'covariate', atLeast: 'CRITICAL' }],
    action: 'INVESTIGATE_DRIFT',
    severity: 'warning',
    message: 'ลักษณะลูกค้าเปลี่ยน ติดตามรอบถัดไป ถ้ายังเกิดซ้ำให้พิจารณา retrain',
    recommendedSteps: [
      'ตรวจสอบตัวแปรที่มีค่า CSI, KS D หรือ Wasserstein สูงถึงระดับ CRITICAL ว่าเกิดจากแคมเปญการตลาดหรือกลุ่มลูกค้าใหม่หรือไม่',
      'ติดตามผลการรันในรอบถัดไปอย่างใกล้ชิด หากเกิดซ้ำต่อเนื่องระบบจะยกระดับเป็น CONSIDER_RETRAIN',
    ],
  },
  {
    id: 'R8b',
    priority: 9,
    when: [{ type: 'flaggedPctAbove', multiplierOfReference: 2 }],
    action: 'INVESTIGATE_DATA',
    severity: 'warning',
    message: 'พบแถวผิดปกติมากกว่าปกติ แม้ยังไม่กระทบตัวชี้วัด drift — ตรวจแถวที่โดนธงก่อนใช้ข้อมูลรอบนี้',
    recommendedSteps: [
      'ตรวจสอบรายการแถวที่ถูกปักธงในชั้น Anomaly Screening',
      'ยืนยันความถูกต้องของข้อมูลกับระบบต้นทางก่อนนำผลคะแนนรอบนี้ไปใช้งาน',
    ],
  },
  {
    id: 'R8',
    priority: 10,
    when: [{ type: 'sectionStatus', section: 'overall', atLeast: 'WARNING' }],
    action: 'MONITOR_CLOSELY',
    severity: 'info',
    message: 'พบสัญญาณเตือนระดับเฝ้าระวัง ติดตามผลในรอบถัดไปอย่างใกล้ชิด',
    recommendedSteps: [
      'ตรวจสอบส่วนที่มีสถานะ WARNING ใน Drift Report เพื่อดูแนวโน้มการเปลี่ยนแปลง',
      'ยังสามารถใช้งานโมเดลต่อได้ตามปกติ และติดตามผลในรอบการอัปโหลดถัดไป',
    ],
  },
  {
    id: 'R9',
    priority: 11,
    when: [],
    action: 'CONTINUE',
    severity: 'info',
    message: 'ข้อมูลและประสิทธิภาพโมเดลอยู่ในเกณฑ์ปกติ สามารถใช้งานโมเดลต่อไปได้ตามปกติ',
    recommendedSteps: [
      'ดำเนินการใช้งานโมเดลตามปกติ และอัปโหลดข้อมูลตามรอบการติดตามถัดไป',
    ],
  },
];

// ─── Config Validation ───────────────────────────────────────────────────────
function validateCondition(cond: unknown, ruleId: string): string | null {
  if (!cond || typeof cond !== 'object') {
    return `กฎ "${ruleId}" มี condition ที่ไม่ใช่ object`;
  }
  const c = cond as Record<string, unknown>;
  if (typeof c.type !== 'string' || !KNOWN_CONDITION_TYPES.has(c.type)) {
    return `กฎ "${ruleId}" ใช้ชนิดเงื่อนไขที่ไม่รู้จัก "${String(c.type)}"`;
  }
  switch (c.type) {
    case 'validationBlocked':
    case 'driftResolvedByExclusion':
      return null;
    case 'validationIssuesAbove':
      if (c.rejectedPct !== undefined && (typeof c.rejectedPct !== 'number' || !Number.isFinite(c.rejectedPct) || c.rejectedPct < 0)) {
        return `กฎ "${ruleId}" ต้องระบุ rejectedPct เป็นตัวเลข >= 0`;
      }
      if (c.warningRowPct !== undefined && (typeof c.warningRowPct !== 'number' || !Number.isFinite(c.warningRowPct) || c.warningRowPct < 0)) {
        return `กฎ "${ruleId}" ต้องระบุ warningRowPct เป็นตัวเลข >= 0`;
      }
      return null;
    case 'sectionStatus':
      if (!KNOWN_SECTIONS.has(c.section as TriggerSectionName)) {
        return `กฎ "${ruleId}" ระบุ section ไม่ถูกต้อง "${String(c.section)}"`;
      }
      if (!KNOWN_AT_LEAST.has(String(c.atLeast))) {
        return `กฎ "${ruleId}" ระบุ atLeast ไม่ถูกต้อง "${String(c.atLeast)}"`;
      }
      return null;
    case 'flaggedPctAbove':
      if (typeof c.multiplierOfReference !== 'number' || !Number.isFinite(c.multiplierOfReference) || c.multiplierOfReference <= 0) {
        return `กฎ "${ruleId}" ต้องระบุ multiplierOfReference > 0`;
      }
      return null;
    case 'persistence':
      if (!KNOWN_SECTIONS.has(c.section as TriggerSectionName)) {
        return `กฎ "${ruleId}" ระบุ section ไม่ถูกต้อง "${String(c.section)}"`;
      }
      if (!KNOWN_AT_LEAST.has(String(c.atLeast))) {
        return `กฎ "${ruleId}" ระบุ atLeast ไม่ถูกต้อง "${String(c.atLeast)}"`;
      }
      if (typeof c.runs !== 'number' || !Number.isInteger(c.runs) || c.runs < 1) {
        return `กฎ "${ruleId}" ต้องระบุ runs เป็นจำนวนเต็มตั้งแต่ 1 ขึ้นไป`;
      }
      return null;
    case 'not':
      return validateCondition(c.condition, ruleId);
    default:
      return `กฎ "${ruleId}" ใช้ชนิดเงื่อนไขที่ไม่รู้จัก "${String(c.type)}"`;
  }
}

export function resolveTriggerRules(model: any): { rules: TriggerRule[]; warnings: string[] } {
  const customRules = model?.triggerConfig?.rules;
  if (customRules === undefined || customRules === null) {
    return { rules: [...DEFAULT_TRIGGER_RULES].sort((a, b) => a.priority - b.priority), warnings: [] };
  }
  const warnings: string[] = [];
  if (!Array.isArray(customRules) || customRules.length === 0) {
    warnings.push('triggerConfig.rules ต้องเป็น array ที่ไม่ว่าง — ระบบใช้ DEFAULT_TRIGGER_RULES แทน');
    return { rules: [...DEFAULT_TRIGGER_RULES].sort((a, b) => a.priority - b.priority), warnings };
  }

  const seenIds = new Set<string>();
  for (const r of customRules) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || r.id.trim() === '') {
      warnings.push('พบกฎใน triggerConfig ที่ไม่มี id — ระบบใช้ DEFAULT_TRIGGER_RULES แทน');
      return { rules: [...DEFAULT_TRIGGER_RULES].sort((a, b) => a.priority - b.priority), warnings };
    }
    if (seenIds.has(r.id)) {
      warnings.push(`พบ rule id ซ้ำกันใน triggerConfig ("${r.id}") — ระบบใช้ DEFAULT_TRIGGER_RULES แทน`);
      return { rules: [...DEFAULT_TRIGGER_RULES].sort((a, b) => a.priority - b.priority), warnings };
    }
    seenIds.add(r.id);

    if (!Array.isArray(r.when)) {
      warnings.push(`กฎ "${r.id}" ไม่มีรายการเงื่อนไข when ที่เป็น array — ระบบใช้ DEFAULT_TRIGGER_RULES แทน`);
      return { rules: [...DEFAULT_TRIGGER_RULES].sort((a, b) => a.priority - b.priority), warnings };
    }
    for (const cond of r.when) {
      const err = validateCondition(cond, r.id);
      if (err) {
        warnings.push(`${err} — ระบบใช้ DEFAULT_TRIGGER_RULES แทน`);
        return { rules: [...DEFAULT_TRIGGER_RULES].sort((a, b) => a.priority - b.priority), warnings };
      }
    }
  }

  return {
    rules: [...(customRules as TriggerRule[])].sort((a, b) => a.priority - b.priority),
    warnings,
  };
}

// ─── Condition Interpreter ───────────────────────────────────────────────────
function getSectionStatus(run: MonitoringRun, section: TriggerSectionName): DriftSectionStatus {
  if (!run.validation.ok) return 'NOT_AVAILABLE';
  const dr = run.driftReport;
  if (section === 'overall') {
    if (dr?.summary?.overallStatus) return dr.summary.overallStatus;
    if (run.drift?.overallStatus) return run.drift.overallStatus;
    return 'NOT_AVAILABLE';
  }
  if (!dr) {
    // Fallback if a legacy MonitoringRun only had run.drift without run.driftReport
    if (section === 'covariate' && run.drift) return run.drift.overallStatus;
    return 'NOT_AVAILABLE';
  }
  return dr[section]?.status ?? 'NOT_AVAILABLE';
}

function sectionMeetsAtLeast(
  status: DriftSectionStatus,
  atLeast: 'WARNING' | 'CRITICAL',
): boolean {
  if (status === 'NOT_AVAILABLE') return false;
  return STATUS_RANK[status] >= STATUS_RANK[atLeast];
}

function labelPValue(pVal: number | string | null | undefined): string | null {
  const formatted = formatPValue(pVal);
  if (formatted === 'N/A') return null;
  return formatted.startsWith('<') ? `p ${formatted}` : `p = ${formatted}`;
}

function normalizeReasonPValues(reason: string): string {
  return reason.replace(/\bp\s*=\s*([0-9]+(?:\.[0-9]+)?)\b/g, (match, rawNum: string) => {
    return labelPValue(rawNum) ?? match;
  });
}

function describeSectionEvidence(run: MonitoringRun, section: TriggerSectionName): string {
  const dr = run.driftReport;
  if (!dr) {
    if (section === 'overall' || section === 'covariate') {
      return `สถานะ Drift = ${run.drift?.overallStatus ?? 'N/A'} (PSI=${(run.drift?.psi.value ?? 0).toFixed(4)})`;
    }
    return `ส่วน ${section} ไม่มีข้อมูล`;
  }
  switch (section) {
    case 'covariate':
      return `Covariate Drift = ${dr.covariate.status}: ${dr.covariate.reason}`;
    case 'missing':
      return `Missing Drift = ${dr.missing.status}: ${dr.missing.reason}`;
    case 'label':
      return `Label Drift = ${dr.label.status}: ${normalizeReasonPValues(dr.label.reason)}`;
    case 'concept':
      return `Concept Drift = ${dr.concept.status}: ${dr.concept.reason}`;
    case 'overall': {
      let extra = '';
      if (dr.label && dr.label.status !== 'STABLE' && dr.label.status !== 'NOT_AVAILABLE') {
        const pVal = dr.label.metrics?.pValue;
        const pThr = dr.label.metrics?.threshold?.pValueThreshold;
        const pThrStr = pThr !== undefined && pThr !== null ? ` เทียบเกณฑ์ ${pThr}` : '';
        const pLabel = labelPValue(pVal);
        const pStr = pLabel !== null ? ` (${pLabel}${pThrStr})` : '';
        const cleanReason = normalizeReasonPValues(dr.label.reason);
        extra = ` · สัญญาณ Label Drift: ${cleanReason}${pStr}`;
      }
      return `Overall Drift = ${dr.summary.overallStatus}: ${dr.summary.reason}${extra}`;
    }
  }
}

function getReferenceFlaggedPct(run: MonitoringRun): number {
  if (!run.anomaly) return 0;
  const refMeta = getReferenceMeta(run.referenceId);
  const refTotal = refMeta?.rowCount ?? 855;
  if (refTotal <= 0) return 0;
  return (run.anomaly.referenceFlaggedCount / refTotal) * 100;
}

interface ConditionEvalResult {
  matched: boolean;
  reason: string;
}

function evaluateCondition(
  cond: TriggerCondition,
  run: MonitoringRun,
  history: MonitoringRun[],
): ConditionEvalResult {
  switch (cond.type) {
    case 'validationBlocked': {
      const blocked = !run.validation.ok;
      const errMsgs = run.validation.blockingErrors.map(e => e.message).join('; ');
      return {
        matched: blocked,
        reason: blocked
          ? `ไม่ผ่านการตรวจสอบความถูกต้องของข้อมูล (ถูกปฏิเสธ ${run.validation.rejectedRows}/${run.validation.totalRows} แถว = ${run.validation.rejectedPct.toFixed(1)}%${errMsgs ? `, สาเหตุ: ${errMsgs}` : ''})`
          : `ผ่านการตรวจสอบความถูกต้องของข้อมูล (${run.validation.validRows}/${run.validation.totalRows} แถว)`,
      };
    }

    case 'validationIssuesAbove': {
      const rejPct = run.validation.rejectedPct ?? 0;
      let warnPct = run.validation.warningRowPct;
      if (warnPct === undefined) {
        const warnRows = new Set(
          (run.validation.issues ?? [])
            .filter(i => i.severity === 'warning' && i.row !== undefined)
            .map(i => i.row!)
        ).size;
        warnPct = run.validation.totalRows > 0 ? (warnRows / run.validation.totalRows) * 100 : 0;
      }

      const rejThreshold = cond.rejectedPct ?? 1;
      const warnThreshold = cond.warningRowPct ?? 1;

      const rejMatched = cond.rejectedPct !== undefined ? rejPct > rejThreshold : rejPct > 1;
      const warnMatched = cond.warningRowPct !== undefined ? warnPct > warnThreshold : warnPct > 1;
      const matched = rejMatched || warnMatched;

      return {
        matched,
        reason: matched
          ? `ชั้นตรวจข้อมูลพบปัญหา: แถวถูกตัด ${run.validation.rejectedRows} แถว (${rejPct.toFixed(1)}%${rejMatched ? ` > ${rejThreshold}%` : ''}), แถวมีข้อเตือน ${run.validation.warningRows ?? 0} แถว (${warnPct.toFixed(1)}%${warnMatched ? ` > ${warnThreshold}%` : ''})`
          : `ชั้นตรวจข้อมูลปกติ: แถวถูกตัด ${rejPct.toFixed(1)}% (<= ${rejThreshold}%), แถวมีข้อเตือน ${warnPct.toFixed(1)}% (<= ${warnThreshold}%)`,
      };
    }

    case 'sectionStatus': {
      const status = getSectionStatus(run, cond.section);
      const matched = sectionMeetsAtLeast(status, cond.atLeast);
      return {
        matched,
        reason: describeSectionEvidence(run, cond.section),
      };
    }

    case 'driftResolvedByExclusion': {
      if (!run.validation.ok || !run.drift) {
        return { matched: false, reason: 'ยังไม่มีผลคำนวณ Drift ทางการ' };
      }
      const officialStatus = run.drift.overallStatus;
      const covStatus = run.driftReport?.covariate?.status ?? 'STABLE';
      const officialAlarm = officialStatus !== 'STABLE';
      const covAlarm = covStatus === 'WARNING' || covStatus === 'CRITICAL';
      const alarmBefore = officialAlarm || covAlarm;

      if (!alarmBefore) {
        return {
          matched: false,
          reason: `ทั้ง Drift ทางการ (${officialStatus}) และ DriftReport Covariate (${covStatus}) ปกติ ไม่ได้เตือนก่อนตัดแถว`,
        };
      }

      const hasFlags = Boolean(run.anomaly && run.anomaly.flaggedRows && run.anomaly.flaggedRows.length > 0);
      if (!hasFlags) {
        return { matched: false, reason: 'ไม่มีแถวที่โดนปักธง จึงไม่สามารถตัดแถวเพื่อแก้ drift ได้' };
      }

      const officialExclStatus = run.driftExcludingFlagged?.overallStatus ?? 'STABLE';
      const covExclStatus = run.driftReportExcludingFlagged?.covariate?.status ?? 'STABLE';

      const officialStableAfter = officialExclStatus === 'STABLE';
      const covStableAfter = covExclStatus === 'STABLE';

      const matched = officialStableAfter && covStableAfter;
      return {
        matched,
        reason: matched
          ? `Drift ก่อนตัดแถวแจ้งเตือน (ทางการ=${officialStatus}, Covariate=${covStatus}) แต่เมื่อตัดแถวที่โดนธงออกแล้วกลับเป็น STABLE ทั้งคู่ (ทางการ=${officialExclStatus}, Covariate=${covExclStatus})`
          : `ก่อนตัดแถว: ทางการ=${officialStatus}, Covariate=${covStatus} | หลังตัดแถว: ทางการ=${officialExclStatus}, Covariate=${covExclStatus} (ยังไม่ STABLE ทั้งคู่)`,
      };
    }

    case 'flaggedPctAbove': {
      if (!run.validation.ok || !run.anomaly) {
        return { matched: false, reason: 'ไม่มีผลตรวจ Anomaly Screening' };
      }
      const actualPct = run.anomaly.flaggedPct;
      const refPct = getReferenceFlaggedPct(run);
      const thresholdPct = cond.multiplierOfReference * refPct;
      const matched = actualPct > thresholdPct && actualPct > 0;
      return {
        matched,
        reason: `แถวที่ถูกปักธงมี ${run.anomaly.flaggedRowCount}/${run.anomaly.totalRows} แถว (${actualPct.toFixed(2)}%) เปรียบเทียบกับ ${cond.multiplierOfReference}× ของ Reference (${cond.multiplierOfReference} × ${refPct.toFixed(2)}% = ${thresholdPct.toFixed(2)}%)`,
      };
    }

    case 'persistence': {
      const currentStatus = getSectionStatus(run, cond.section);
      const currentMatched = sectionMeetsAtLeast(currentStatus, cond.atLeast);
      if (!currentMatched) {
        return {
          matched: false,
          reason: `รอบปัจจุบัน ${cond.section} มีสถานะ ${currentStatus} (ไม่ถึง ${cond.atLeast})`,
        };
      }
      if (cond.runs <= 1) {
        return {
          matched: true,
          reason: `${describeSectionEvidence(run, cond.section)} (ครบ 1 รอบ)`,
        };
      }

      // Filter history to the same (modelId, referenceId, configVersion) excluding the current runId
      const sameLineage = history.filter(
        h =>
          h &&
          h.kind === 'monitoring' &&
          h.model?.modelId === run.model?.modelId &&
          h.referenceId === run.referenceId &&
          (!run.model?.configVersion || !h.model?.configVersion || h.model.configVersion === run.model.configVersion) &&
          h.runId !== run.runId,
      );

      // Sort newest first by createdAt (preserving order when timestamps are equal)
      const sortedPrior = [...sameLineage].sort((a, b) => {
        const ta = Date.parse(a.createdAt || '');
        const tb = Date.parse(b.createdAt || '');
        if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
        return 0;
      });

      const neededPrior = cond.runs - 1;
      if (sortedPrior.length < neededPrior) {
        return {
          matched: false,
          reason: `ประวัติการรันก่อนหน้าของโมเดล "${run.model.modelId}" (Reference "${run.referenceId}") มีเพียง ${sortedPrior.length} รอบ (ต้องการ ${neededPrior} รอบก่อนหน้าเพื่อครบ ${cond.runs} รอบต่อเนื่อง)`,
        };
      }

      const recentPrior = sortedPrior.slice(0, neededPrior);
      const allPriorMatched = recentPrior.every(h =>
        sectionMeetsAtLeast(getSectionStatus(h, cond.section), cond.atLeast),
      );
      return {
        matched: allPriorMatched,
        reason: allPriorMatched
          ? `พบสถานะ ${cond.section} ≥ ${cond.atLeast} ต่อเนื่องครบ ${cond.runs} รอบล่าสุด (รวมรอบปัจจุบันและรันก่อนหน้า: ${recentPrior.map(r => r.runId).join(', ')}) — ${describeSectionEvidence(run, cond.section)}`
          : `รันก่อนหน้าไม่เกิด ${cond.section} ≥ ${cond.atLeast} ต่อเนื่องครบ ${cond.runs} รอบ`,
      };
    }

    case 'not': {
      const inner = evaluateCondition(cond.condition, run, history);
      return {
        matched: !inner.matched,
        reason: !inner.matched
          ? `ไม่เกิดเงื่อนไขตรงข้าม (${inner.reason})`
          : `เกิดเงื่อนไขที่ห้าม (${inner.reason})`,
      };
    }
  }
}

function buildEvidence(run: MonitoringRun): TriggerEvidence {
  const refFlaggedPct = getReferenceFlaggedPct(run);
  return {
    validation: {
      ok: run.validation.ok,
      totalRows: run.validation.totalRows,
      validRows: run.validation.validRows,
      rejectedRows: run.validation.rejectedRows,
      rejectedPct: run.validation.rejectedPct,
      warningRows: run.validation.warningRows ?? 0,
      warningRowPct: run.validation.warningRowPct ?? 0,
      blockingErrorCount: run.validation.blockingErrors.length,
    },
    anomaly: run.anomaly
      ? {
          flaggedRowCount: run.anomaly.flaggedRowCount,
          flaggedPct: run.anomaly.flaggedPct,
          referenceFlaggedCount: run.anomaly.referenceFlaggedCount,
          referenceFlaggedPct: +refFlaggedPct.toFixed(2),
          byMethod: run.anomaly.byMethod,
        }
      : null,
    driftReport: run.driftReport
      ? {
          overallStatus: run.driftReport.summary.overallStatus,
          driftTypesDetected: run.driftReport.summary.driftTypesDetected,
          covariateStatus: run.driftReport.covariate.status,
          missingStatus: run.driftReport.missing.status,
          labelStatus: run.driftReport.label.status,
          conceptStatus: run.driftReport.concept.status,
          officialDriftStatus: run.drift?.overallStatus ?? null,
          driftExcludingFlaggedStatus: run.driftExcludingFlagged?.overallStatus ?? null,
          labelEvidence: run.driftReport.label?.metrics
            ? {
                status: run.driftReport.label.status,
                refBadRate: run.driftReport.label.metrics.referenceBadRate !== undefined && run.driftReport.label.metrics.referenceBadRate !== null
                  ? +(run.driftReport.label.metrics.referenceBadRate * 100).toFixed(2)
                  : undefined,
                actBadRate: run.driftReport.label.metrics.actualBadRate !== undefined && run.driftReport.label.metrics.actualBadRate !== null
                  ? +(run.driftReport.label.metrics.actualBadRate * 100).toFixed(2)
                  : undefined,
                relativeChange: run.driftReport.label.metrics.relativeChange !== null && run.driftReport.label.metrics.relativeChange !== undefined
                  ? +(run.driftReport.label.metrics.relativeChange * 100).toFixed(1)
                  : null,
                pValue: run.driftReport.label.metrics.pValue !== undefined && run.driftReport.label.metrics.pValue !== null
                  ? +run.driftReport.label.metrics.pValue.toFixed(4)
                  : undefined,
                pThreshold: run.driftReport.label.metrics.threshold?.pValueThreshold,
                reason: run.driftReport.label.reason,
              }
            : null,
        }
      : run.drift
        ? {
            overallStatus: run.drift.overallStatus,
            driftTypesDetected: run.drift.triggered,
            officialDriftStatus: run.drift.overallStatus,
            driftExcludingFlaggedStatus: run.driftExcludingFlagged?.overallStatus ?? null,
          }
        : null,
  };
}

export function evaluateTrigger(
  run: MonitoringRun,
  model: any,
  history: MonitoringRun[] = [],
): TriggerDecision {
  const { rules, warnings: configWarnings } = resolveTriggerRules(model);
  const evidence = buildEvidence(run);
  const ruleSetConfig: RuleSetConfig | undefined = (model as any)?.ruleSetConfig ?? (run as any)?.ruleSetConfig;

  for (const rule of rules) {
    if (rule.id === 'R1b' && ruleSetConfig?.enabledRules?.R1b === false) {
      continue;
    }
    if (rule.id === 'R5' && ruleSetConfig?.enabledRules?.R5 === false && !ruleSetConfig?.enabledRules?.R5b) {
      continue;
    }
    if (rule.id === 'R8' && ruleSetConfig?.enabledRules?.R8 === false) {
      continue;
    }

    const evals = rule.when.map(cond => {
      if (rule.id === 'R1b' && cond.type === 'validationIssuesAbove' && ruleSetConfig?.dataIssueThresholdRate !== undefined) {
        return evaluateCondition(
          {
            ...cond,
            rejectedPct: ruleSetConfig.dataIssueThresholdRate,
            warningRowPct: ruleSetConfig.dataIssueThresholdRate,
          },
          run,
          history,
        );
      }
      return evaluateCondition(cond, run, history);
    });

    if (evals.every(e => e.matched)) {
      if (rule.id === 'R5' && ruleSetConfig?.enabledRules?.R5b) {
        const pThr = ruleSetConfig.labelPValueThreshold ?? 0.05;
        const scoreAdj = run.driftReport?.label?.metrics?.scoreAdjusted;
        const isExplainable =
          scoreAdj?.pValue !== undefined &&
          scoreAdj?.pValue !== null &&
          scoreAdj.pValue >= pThr;

        if (isExplainable) {
          // R5b must NOT downgrade if covariate drift = CRITICAL!
          // If covariate drift is CRITICAL, waive R5 and fall through to downstream rules (e.g. R7 INVESTIGATE_DRIFT).
          const covStatus = getSectionStatus(run, 'covariate');
          if (covStatus === 'CRITICAL') {
            continue;
          }

          const pLabel = labelPValue(scoreAdj.pValue);
          const pStr = pLabel !== null ? ` (${pLabel} ≥ ${pThr})` : '';
          const r5bMessage = `อัตราหนี้เสียเปลี่ยนตามกลุ่มประชากร แต่ยังสอดคล้องกับค่าคาดหมายตามช่วงคะแนนของโมเดล${pStr} — ประชากรเปลี่ยน ไม่ใช่ความสัมพันธ์ของโมเดลเปลี่ยน แนะนำติดตามผลอย่างใกล้ชิด`;

          const reasons: string[] = [
            `[R5b] ${r5bMessage}`,
            ...evals.map(e => e.reason),
            ...(scoreAdj.reason ? [normalizeReasonPValues(scoreAdj.reason)] : []),
          ];

          return {
            action: 'MONITOR_CLOSELY',
            severity: 'info',
            matchedRuleId: 'R5b',
            reasons,
            evidence,
            recommendedSteps: [
              'ตรวจสอบการกระจายตัวของประชากรลูกค้าในรอบนี้ (Covariate Drift / PSI) ว่ามีการเปลี่ยนแปลงสัดส่วนลูกค้าในกลุ่มคะแนนต่างๆ หรือไม่',
              'ความสัมพันธ์ระหว่างคะแนนและอัตราหนี้เสียจริงยังสอดคล้องกับค่าคาดหมายของโมเดล จึงยังไม่จำเป็นต้อง Recalibrate หรือ Retrain ในขณะนี้',
              'ติดตามอัตราหนี้เสียและการกระจายตัวของประชากรในรอบถัดไปอย่างใกล้ชิด',
            ],
            requiresHumanReview: true,
            ...(configWarnings.length > 0 ? { configWarnings } : {}),
          };
        }

        // If not explainable by score shift and R5 itself is disabled, do not fire R5
        if (ruleSetConfig?.enabledRules?.R5 === false) {
          continue;
        }
      }

      let ruleMessage = rule.message;
      if (rule.id === 'R1b' && run.validation) {
        const x = run.validation.rejectedRows;
        const y = run.validation.rejectedPct.toFixed(1);
        const z = run.validation.groups?.find(g => g.type === 'DUPLICATE_ID')?.count ??
                  run.validation.issues?.filter(i => i.type === 'DUPLICATE_ID').length ?? 0;
        ruleMessage = `ชั้นตรวจข้อมูลตัดแถวไป ${x} แถว (${y}%) / พบแถวซ้ำ ${z} แถว — ผล drift คำนวณจากแถวที่เหลือ ตรวจระบบต้นทางก่อนใช้ผล`;
      } else if (rule.id === 'R8b' && run.anomaly) {
        const actualPct = run.anomaly.flaggedPct.toFixed(1);
        const refPct = getReferenceFlaggedPct(run).toFixed(1);
        ruleMessage = `พบแถวผิดปกติมากกว่าปกติ ${actualPct}% (ปกติ ${refPct}%) แม้ยังไม่กระทบตัวชี้วัด drift — ตรวจแถวที่โดนธงก่อนใช้ข้อมูลรอบนี้`;
      } else if (rule.id === 'R5' && run.driftReport?.label?.metrics) {
        const m = run.driftReport.label.metrics;
        const relStr = m.relativeChange !== null && m.relativeChange !== undefined ? `${(m.relativeChange * 100).toFixed(1)}%` : 'N/A';
        const pThr = m.threshold?.pValueThreshold;
        const pThrStr = pThr !== undefined && pThr !== null ? ` เทียบเกณฑ์ ${pThr}` : '';
        const pLabel = labelPValue(m.pValue);
        const pStr = pLabel !== null ? ` (${pLabel}${pThrStr})` : '';
        const refStr = m.referenceBadRate !== undefined && m.referenceBadRate !== null ? `${(m.referenceBadRate * 100).toFixed(2)}%` : 'N/A';
        const actStr = m.actualBadRate !== undefined && m.actualBadRate !== null ? `${(m.actualBadRate * 100).toFixed(2)}%` : 'N/A';
        ruleMessage = `อัตราหนี้เสียเปลี่ยนแต่ความสามารถจัดอันดับยังดี (Bad Rate: Reference ${refStr} → ใหม่ ${actStr}, เปลี่ยนแปลง ${relStr}${pStr}) — พิจารณาปรับ cut-off หรือ calibration แทนการ retrain`;
      } else if (rule.id === 'R8' && run.driftReport?.label && run.driftReport.label.status !== 'STABLE' && run.driftReport.label.status !== 'NOT_AVAILABLE') {
        const m = run.driftReport.label.metrics;
        const pThr = m?.threshold?.pValueThreshold;
        const pThrStr = pThr !== undefined && pThr !== null ? ` เทียบเกณฑ์ ${pThr}` : '';
        const pLabel = labelPValue(m?.pValue);
        const pStr = pLabel !== null ? ` (${pLabel}${pThrStr})` : '';
        const relStr = m?.relativeChange !== null && m?.relativeChange !== undefined ? `เปลี่ยนแปลง ${(m.relativeChange * 100).toFixed(1)}%` : '';
        const refStr = m?.referenceBadRate !== undefined && m?.referenceBadRate !== null ? `${(m.referenceBadRate * 100).toFixed(2)}%` : 'N/A';
        const actStr = m?.actualBadRate !== undefined && m?.actualBadRate !== null ? `${(m.actualBadRate * 100).toFixed(2)}%` : 'N/A';
        ruleMessage = `พบสัญญาณเตือนระดับเฝ้าระวังจาก Label Drift (Bad Rate: Reference ${refStr} → ใหม่ ${actStr} ${relStr}${pStr}) — ติดตามผลในรอบถัดไปอย่างใกล้ชิด`;
      }
      const reasons: string[] = [
        `[${rule.id}] ${ruleMessage}`,
        ...evals.map(e => e.reason),
      ];
      if (rule.when.length === 0 && run.driftReport) {
        reasons.push(
          `สรุปผล Drift Report: สถานะรวม = ${run.driftReport.summary.overallStatus} (${run.driftReport.summary.reason})`,
        );
      }
      return {
        action: rule.action,
        severity: rule.severity,
        matchedRuleId: rule.id,
        reasons,
        evidence,
        recommendedSteps: [...rule.recommendedSteps],
        requiresHumanReview: rule.action !== 'CONTINUE',
        ...(configWarnings.length > 0 ? { configWarnings } : {}),
      };
    }
  }

  // Fallback if custom rules had no catch-all rule and none matched
  return {
    action: 'CONTINUE',
    severity: 'info',
    matchedRuleId: 'DEFAULT_CONTINUE',
    reasons: ['ไม่มีกฎใดตรงตามเงื่อนไข — ดำเนินการใช้งานโมเดลต่อไปตามปกติ'],
    evidence,
    recommendedSteps: ['ดำเนินการใช้งานโมเดลตามปกติ และติดตามผลในรอบถัดไป'],
    requiresHumanReview: false,
    ...(configWarnings.length > 0 ? { configWarnings } : {}),
  };
}

