/**
 * Monthly Trend Data Preparation for Model Monitoring (Step 13 Part 2)
 *
 * Prepares data series for PSI, Bad Rate, and AUC across periods.
 * Invariants:
 * 1. One data point per unique period — selects the latest run (by uploadedAt)
 *    for each period so X-axis labels never duplicate.
 * 2. Multi-month datasets (e.g. OOT spanning 2025-01 to 2025-06) preserve the
 *    full period range ("2025-01 – 2025-06") rather than truncating to the first month.
 * 3. Blocked or invalid runs have null for metric lines to prevent incorrect
 *    line interpolation across failed periods, and maintain per-round threshold
 *    lines from each round's snapshot/ruleSet.
 */
import { DEFAULT_PSI_WARNING, DEFAULT_PSI_CRITICAL } from '../defaults';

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
    psi_warning?: number;
    psi_critical?: number;
    auc_min?: number;
    thresholds?: {
      psi_warning?: number;
      psi_critical?: number;
      auc_min?: number;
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
  totalRoundsInPeriod: number;
}

function resolveTrendPeriod(log: TrendInputLog): { period: string; sortKey: string } {
  const rawPeriods = log.uploadSummary?.periods || [];
  const validPeriods = rawPeriods
    .map(p => p.period)
    .filter(
      (p): p is string =>
        typeof p === 'string' &&
        p.trim() !== '' &&
        p !== 'ไม่ระบุวันที่' &&
        p !== 'UNKNOWN' &&
        p !== 'UNKNOWN_PERIOD',
    );

  // Preserve full range for multi-month datasets (e.g. OOT "2025-01 – 2025-06")
  if (validPeriods.length > 1) {
    const sorted = [...validPeriods].sort();
    return {
      period: `${sorted[0]} – ${sorted[sorted.length - 1]}`,
      sortKey: sorted[0],
    };
  }

  if (log.period && log.period.trim() !== '') {
    const trimmed = log.period.trim();
    const startMatch = trimmed.match(/^(20\d{2}[-_]\d{2})/);
    return {
      period: trimmed,
      sortKey: startMatch ? startMatch[1].replace('_', '-') : trimmed,
    };
  }

  if (validPeriods.length === 1) {
    return {
      period: validPeriods[0],
      sortKey: validPeriods[0],
    };
  }

  const fileMatch = (log.fileName || '').match(/(20\d{2}[-_]\d{2})/);
  if (fileMatch) {
    const p = fileMatch[1].replace('_', '-');
    return { period: p, sortKey: p };
  }

  if (log.uploadedAt) {
    const p = log.uploadedAt.slice(0, 7);
    return { period: p, sortKey: p };
  }

  return { period: 'UNKNOWN', sortKey: 'UNKNOWN' };
}

function getUploadedAtMs(log: TrendInputLog): number {
  if (!log.uploadedAt) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(log.uploadedAt);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

export function buildMonthlyTrendData(logs: TrendInputLog[]): MonthlyTrendPoint[] {
  if (!logs || !Array.isArray(logs) || logs.length === 0) {
    return [];
  }

  // Deduplicate by period: keep strictly the latest run per period
  const latestByPeriod = new Map<
    string,
    {
      log: TrendInputLog;
      period: string;
      sortKey: string;
      uploadedAtMs: number;
      count: number;
    }
  >();

  for (const log of logs) {
    const { period, sortKey } = resolveTrendPeriod(log);
    const uploadedAtMs = getUploadedAtMs(log);
    const existing = latestByPeriod.get(period);

    if (!existing) {
      latestByPeriod.set(period, {
        log,
        period,
        sortKey,
        uploadedAtMs,
        count: 1,
      });
    } else {
      existing.count += 1;
      if (uploadedAtMs > existing.uploadedAtMs) {
        existing.log = log;
        existing.uploadedAtMs = uploadedAtMs;
      }
    }
  }

  // Sort unique periods chronologically (oldest first for line chart)
  const ordered = Array.from(latestByPeriod.values()).sort((a, b) => {
    const cmpKey = a.sortKey.localeCompare(b.sortKey);
    if (cmpKey !== 0) return cmpKey;
    return a.period.localeCompare(b.period);
  });

  return ordered.map(({ log, period, count }) => {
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

    // Per-round thresholds from ruleSetConfig (flat or nested) or thresholdsSnapshot
    const psiWarn =
      log.ruleSetConfig?.psi_warning ??
      log.ruleSetConfig?.thresholds?.psi_warning ??
      log.thresholdsSnapshot?.psi_warning ??
      DEFAULT_PSI_WARNING;

    const psiCrit =
      log.ruleSetConfig?.psi_critical ??
      log.ruleSetConfig?.thresholds?.psi_critical ??
      log.thresholdsSnapshot?.psi_critical ??
      DEFAULT_PSI_CRITICAL;

    const aucMin =
      log.ruleSetConfig?.auc_min ??
      log.ruleSetConfig?.thresholds?.auc_min ??
      log.thresholdsSnapshot?.auc_min ??
      null;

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
      totalRoundsInPeriod: count,
    };
  });
}
