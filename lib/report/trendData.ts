/**
 * Monthly Trend Data Preparation for Model Monitoring (Step 13 Part 2)
 *
 * Prepares data series for PSI, Bad Rate, and AUC across periods.
 * Invariant: Blocked or invalid runs have null for metric lines to prevent
 * incorrect line interpolation across failed periods, and maintain per-round
 * threshold lines from each round's snapshot/ruleSet.
 */

export interface TrendInputLog {
  logId?: string;
  runId?: string;
  period?: string | null;
  uploadedAt?: string;
  fileName?: string;
  validationOk?: boolean;
  verdict?: string;
  results?: {
    psi: number;
    csi?: Record<string, number>;
    status?: string;
  } | null;
  labelDrift?: {
    actBadRate?: number | null;
    refBadRate?: number | null;
  } | null;
  performance?: {
    auc?: number | null;
    gini?: number | null;
    ks?: number | null;
  } | null;
  ruleSetId?: string | null;
  ruleSetName?: string | null;
  ruleSetRevision?: number | null;
  ruleSetConfig?: {
    thresholds?: {
      psi_warning?: number;
      psi_critical?: number;
    };
  } | null;
  thresholdsSnapshot?: {
    psi_warning?: number;
    psi_critical?: number;
    auc_min?: number;
  } | null;
  uploadSummary?: {
    periods?: Array<{ period: string }>;
  } | null;
}

export interface MonthlyTrendPoint {
  period: string;
  date: string;
  runId: string;
  fileName: string;
  isBlocked: boolean;
  verdict: string;
  // Metrics (null when blocked or unavailable, preventing incorrect line connection)
  psi: number | null;
  badRatePct: number | null;
  auc: number | null;
  // Standalone blocked marker
  blockedMarker: number | null;
  // Per-round dynamic thresholds from that round's ruleSet / snapshot
  psiWarningThreshold: number;
  psiCriticalThreshold: number;
  aucThreshold: number | null;
  ruleSetInfo: string;
}

export function buildMonthlyTrendData(logs: TrendInputLog[]): MonthlyTrendPoint[] {
  if (!logs || !Array.isArray(logs) || logs.length === 0) {
    return [];
  }

  // Sort logs chronologically (oldest first for line chart)
  const sorted = [...logs].sort((a, b) => {
    const periodA = a.period || a.uploadSummary?.periods?.[0]?.period || a.uploadedAt || '';
    const periodB = b.period || b.uploadSummary?.periods?.[0]?.period || b.uploadedAt || '';
    return periodA.localeCompare(periodB);
  });

  return sorted.map(log => {
    const period =
      log.period ||
      log.uploadSummary?.periods?.[0]?.period ||
      (log.uploadedAt ? log.uploadedAt.slice(0, 7) : 'UNKNOWN');

    const runId = log.logId || log.runId || '';
    const fileName = log.fileName || '';
    const isBlocked =
      log.validationOk === false ||
      log.verdict === 'INVALID_DATA' ||
      !log.results;

    const psiVal = !isBlocked && log.results && typeof log.results.psi === 'number'
      ? parseFloat(log.results.psi.toFixed(4))
      : null;

    const badRatePct =
      !isBlocked &&
      log.labelDrift?.actBadRate !== undefined &&
      log.labelDrift.actBadRate !== null
        ? parseFloat((log.labelDrift.actBadRate * 100).toFixed(2))
        : null;

    const aucVal =
      !isBlocked &&
      log.performance?.auc !== undefined &&
      log.performance.auc !== null
        ? parseFloat(log.performance.auc.toFixed(4))
        : null;

    // Per-round thresholds from ruleSetConfig or thresholdsSnapshot
    const psiWarn =
      log.ruleSetConfig?.thresholds?.psi_warning ??
      log.thresholdsSnapshot?.psi_warning ??
      0.10;

    const psiCrit =
      log.ruleSetConfig?.thresholds?.psi_critical ??
      log.thresholdsSnapshot?.psi_critical ??
      0.25;

    const aucMin = log.thresholdsSnapshot?.auc_min ?? null;

    const ruleSetInfo = log.ruleSetName
      ? `${log.ruleSetName} (rev ${log.ruleSetRevision || 1})`
      : 'ค่าเริ่มต้นเดิม';

    return {
      period,
      date: period,
      runId,
      fileName,
      isBlocked,
      verdict: log.verdict || (isBlocked ? 'INVALID_DATA' : 'STABLE'),
      psi: psiVal,
      badRatePct,
      auc: aucVal,
      blockedMarker: isBlocked ? 0 : null,
      psiWarningThreshold: psiWarn,
      psiCriticalThreshold: psiCrit,
      aucThreshold: aucMin,
      ruleSetInfo,
    };
  });
}

