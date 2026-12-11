/**
 * Repository and domain logic for Model Rule Sets, Revisions, Auditing, and Simulation.
 *
 * Implements immutable revisions, single-active-set per model version, audit logging with diffs,
 * input validation, and dry-run simulation against historical runs.
 */
import { getStore } from './store';
import type {
  RuleSet,
  RuleSetConfig,
  RuleSetRevision,
  RuleSetAuditEntry,
  RuleSetAuditDiff,
  MonitoringRun,
  TriggerDecision,
} from '../types';
import {
  DEFAULT_PSI_WARNING,
  DEFAULT_PSI_CRITICAL,
  DEFAULT_AUC_MIN,
  DEFAULT_GINI_MIN,
  DEFAULT_KS_MIN,
  RISK_DECILE_ALERT_THRESHOLD_PCT_POINTS,
} from '../defaults';
import { evaluateTrigger } from '../trigger';

export const RULE_SET_FIELD_LABELS: Record<string, string> = {
  psi_warning: 'เกณฑ์เตือน PSI (Warning)',
  psi_critical: 'เกณฑ์วิกฤต PSI (Critical)',
  csi_warning: 'เกณฑ์เตือน CSI (Warning)',
  csi_critical: 'เกณฑ์วิกฤต CSI (Critical)',
  auc_min: 'เกณฑ์ขั้นต่ำ AUC',
  gini_min: 'เกณฑ์ขั้นต่ำ Gini',
  ks_min: 'เกณฑ์ขั้นต่ำ KS',
  dataIssueThresholdRate: 'สัดส่วนปัญหาข้อมูลที่เริ่มตัด/เตือน (R1b %)',
  labelPValueThreshold: 'ระดับนัยสำคัญ Label Drift (p-value)',
  decileAlertThresholdPctPoints: 'เกณฑ์เตือนสัดส่วนกลุ่มเสี่ยงสูงสุด (%pts)',
  'enabledRules.R1b': 'เปิดใช้งานกฎ R1b (Data Quality Issues)',
  'enabledRules.R5': 'เปิดใช้งานกฎ R5 (Recalibration)',
  'enabledRules.R8': 'เปิดใช้งานกฎ R8 (Monitor Closely)',
  'enabledRules.R5b': 'เปิดใช้งานกฎ R5b (Population Shift)',
};

export const STANDARD_RULE_SET_CONFIG: RuleSetConfig = {
  psi_warning: DEFAULT_PSI_WARNING,
  psi_critical: DEFAULT_PSI_CRITICAL,
  csi_warning: 0.10,
  csi_critical: 0.25,
  auc_min: DEFAULT_AUC_MIN,
  gini_min: DEFAULT_GINI_MIN,
  ks_min: DEFAULT_KS_MIN,
  dataIssueThresholdRate: 1.0, // 1%
  labelPValueThreshold: 0.05,
  decileAlertThresholdPctPoints: RISK_DECILE_ALERT_THRESHOLD_PCT_POINTS,
  enabledRules: {
    R1b: true,
    R5: true,
    R8: true,
    R5b: false,
  },
};

export const STRICT_RULE_SET_CONFIG: RuleSetConfig = {
  psi_warning: 0.05,
  psi_critical: 0.15,
  csi_warning: 0.05,
  csi_critical: 0.15,
  auc_min: 0.60,
  gini_min: 0.20,
  ks_min: 0.15,
  dataIssueThresholdRate: 0.5, // 0.5%
  labelPValueThreshold: 0.10,
  decileAlertThresholdPctPoints: 3.0,
  enabledRules: {
    R1b: true,
    R5: true,
    R8: true,
    R5b: false,
  },
};

export const RELAXED_RULE_SET_CONFIG: RuleSetConfig = {
  psi_warning: 0.15,
  psi_critical: 0.30,
  csi_warning: 0.15,
  csi_critical: 0.30,
  auc_min: 0.50,
  gini_min: 0.05,
  ks_min: 0.05,
  dataIssueThresholdRate: 2.0, // 2%
  labelPValueThreshold: 0.01,
  decileAlertThresholdPctPoints: 8.0,
  enabledRules: {
    R1b: true,
    R5: true,
    R8: true,
    R5b: false,
  },
};

export const POPULATION_ADJUSTED_RULE_SET_CONFIG: RuleSetConfig = {
  ...STANDARD_RULE_SET_CONFIG,
  enabledRules: {
    ...STANDARD_RULE_SET_CONFIG.enabledRules,
    R5b: true,
  },
};

export interface RuleSetTemplateDefinition {
  templateId: 'standard' | 'strict' | 'relaxed' | 'population_adjusted';
  name: string;
  description: string;
  config: RuleSetConfig;
}

export const DEFAULT_TEMPLATES: RuleSetTemplateDefinition[] = [
  {
    templateId: 'standard',
    name: 'มาตรฐาน',
    description: 'เกณฑ์มาตรฐานตามแนวปฏิบัติทั่วไปของระบบ (ค่าเริ่มต้นเชิงปฏิบัติ)',
    config: STANDARD_RULE_SET_CONFIG,
  },
  {
    templateId: 'strict',
    name: 'เข้มงวด',
    description: 'เกณฑ์ตรวจวัดที่เข้มงวดขึ้น เหมาะสำหรับพอร์ตความเสี่ยงสูงหรือโมเดลที่ต้องการความไวสูง',
    config: STRICT_RULE_SET_CONFIG,
  },
  {
    templateId: 'relaxed',
    name: 'ผ่อนปรน',
    description: 'เกณฑ์ที่ยืดหยุ่นขึ้น เหมาะสำหรับพอร์ตที่กำลังเติบโตหรือมี seasonality สูง',
    config: RELAXED_RULE_SET_CONFIG,
  },
  {
    templateId: 'population_adjusted',
    name: 'ปรับตามประชากร',
    description: 'เกณฑ์มาตรฐานพร้อมเปิดใช้กฎ R5b เพื่อแยกการเปลี่ยนของประชากรออกจากการเสื่อมถอยของโมเดล',
    config: POPULATION_ADJUSTED_RULE_SET_CONFIG,
  },
];

export function validateRuleSetConfig(config: unknown): string[] {
  const errors: string[] = [];
  if (!config || typeof config !== 'object') {
    return ['ข้อมูลชุดกฎไม่ถูกต้อง (ต้องเป็น Object)'];
  }
  const c = config as Record<string, any>;

  const checkNum = (val: unknown, name: string, min: number, max: number, strictMin = false) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      errors.push(`${name} ต้องเป็นตัวเลขที่ถูกต้อง`);
      return;
    }
    if (strictMin ? val <= min : val < min) {
      errors.push(`${name} ต้อง ${strictMin ? '>' : '≥'} ${min}`);
    }
    if (val > max) {
      errors.push(`${name} ต้อง ≤ ${max}`);
    }
  };

  checkNum(c.psi_warning, 'เกณฑ์เตือน PSI', 0, 2, true);
  checkNum(c.psi_critical, 'เกณฑ์วิกฤต PSI', 0, 2, true);
  if (typeof c.psi_warning === 'number' && typeof c.psi_critical === 'number') {
    if (c.psi_warning >= c.psi_critical) {
      errors.push('เกณฑ์เตือน PSI ต้องน้อยกว่าเกณฑ์วิกฤต PSI');
    }
  }

  checkNum(c.csi_warning, 'เกณฑ์เตือน CSI', 0, 2, true);
  checkNum(c.csi_critical, 'เกณฑ์วิกฤต CSI', 0, 2, true);
  if (typeof c.csi_warning === 'number' && typeof c.csi_critical === 'number') {
    if (c.csi_warning >= c.csi_critical) {
      errors.push('เกณฑ์เตือน CSI ต้องน้อยกว่าเกณฑ์วิกฤต CSI');
    }
  }

  checkNum(c.auc_min, 'เกณฑ์ขั้นต่ำ AUC', 0, 1, true);
  checkNum(c.gini_min, 'เกณฑ์ขั้นต่ำ Gini', 0, 1, false);
  checkNum(c.ks_min, 'เกณฑ์ขั้นต่ำ KS', 0, 1, false);

  checkNum(c.dataIssueThresholdRate, 'สัดส่วนปัญหาข้อมูล (R1b)', 0, 100, false);
  checkNum(c.labelPValueThreshold, 'ระดับนัยสำคัญ Label Drift', 0, 1, true);
  checkNum(c.decileAlertThresholdPctPoints, 'เกณฑ์เตือนเดไซล์', 0, 100, false);

  if (!c.enabledRules || typeof c.enabledRules !== 'object') {
    errors.push('ต้องระบุสถานะเปิด/ปิดกฎ (enabledRules)');
  } else {
    for (const ruleKey of ['R1b', 'R5', 'R8', 'R5b']) {
      if (typeof c.enabledRules[ruleKey] !== 'boolean') {
        errors.push(`สถานะกฎ ${ruleKey} ต้องเป็น boolean (true/false)`);
      }
    }
  }

  return errors;
}

export function computeRuleSetConfigDiff(
  oldConfig: Partial<RuleSetConfig> | null | undefined,
  newConfig: RuleSetConfig,
): RuleSetAuditDiff[] {
  const diffs: RuleSetAuditDiff[] = [];
  if (!oldConfig) {
    return diffs;
  }

  const keys: (keyof Omit<RuleSetConfig, 'enabledRules'>)[] = [
    'psi_warning',
    'psi_critical',
    'csi_warning',
    'csi_critical',
    'auc_min',
    'gini_min',
    'ks_min',
    'dataIssueThresholdRate',
    'labelPValueThreshold',
    'decileAlertThresholdPctPoints',
  ];

  for (const k of keys) {
    if (oldConfig[k] !== newConfig[k]) {
      diffs.push({
        field: k,
        label: RULE_SET_FIELD_LABELS[k] || k,
        oldValue: oldConfig[k] ?? null,
        newValue: newConfig[k],
      });
    }
  }

  const oldRules = oldConfig.enabledRules || ({} as any);
  const newRules = newConfig.enabledRules || ({} as any);
  for (const rk of ['R1b', 'R5', 'R8', 'R5b'] as const) {
    if (oldRules[rk] !== newRules[rk]) {
      const field = `enabledRules.${rk}`;
      diffs.push({
        field,
        label: RULE_SET_FIELD_LABELS[field] || field,
        oldValue: oldRules[rk] ?? null,
        newValue: newRules[rk],
      });
    }
  }

  return diffs;
}

// ─── Storage Keys ─────────────────────────────────────────────────────────────
function getRuleSetsKey(modelId: string, version: string): string {
  return `rulesets:${modelId}:${version}`;
}

function getActivePointerKey(modelId: string, version: string): string {
  return `rulesets:active:${modelId}:${version}`;
}

function getAuditLogsKey(modelId: string, version: string): string {
  return `rulesets:audit:${modelId}:${version}`;
}

// ─── Repository CRUD Operations ──────────────────────────────────────────────
export async function initializeDefaultRuleSets(
  modelId: string,
  version: string,
): Promise<{ ruleSets: RuleSet[]; activePointer: { setId: string; revision: number } }> {
  const store = getStore();
  const now = new Date().toISOString();

  const ruleSets: RuleSet[] = DEFAULT_TEMPLATES.map(t => {
    const isStandard = t.templateId === 'standard';
    return {
      id: `ruleset_${t.templateId}`,
      name: t.name,
      description: t.description,
      modelId,
      modelVersion: version,
      templateId: t.templateId,
      currentRevision: 1,
      activeRevision: isStandard ? 1 : undefined,
      isActive: isStandard,
      revisions: [
        {
          revision: 1,
          config: structuredClone(t.config),
          createdAt: now,
          author: 'ระบบ',
          reason: `สร้างชุดกฎตั้งต้นเทมเพลต "${t.name}"`,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
  });

  const activePointer = { setId: 'ruleset_standard', revision: 1 };

  await store.set(getRuleSetsKey(modelId, version), ruleSets);
  await store.set(getActivePointerKey(modelId, version), activePointer);

  const baseTs = Date.now();
  const initialAudits: RuleSetAuditEntry[] = ruleSets.map((rs, idx) => ({
    id: `audit_rs_${baseTs}_init_${rs.templateId || idx}`,
    timestamp: now,
    modelId,
    modelVersion: version,
    setId: rs.id,
    setName: rs.name,
    revision: 1,
    action: 'CREATE',
    author: 'ระบบ',
    reason:
      rs.id === 'ruleset_standard'
        ? 'ตั้งต้นชุดกฎมาตรฐานสำหรับโมเดลเวอร์ชันนี้ (ค่าเริ่มต้นของระบบ)'
        : `ตั้งต้นชุดกฎเทมเพลต "${rs.name}" สำหรับโมเดลเวอร์ชันนี้`,
    diffs: [],
  }));

  const auditKey = getAuditLogsKey(modelId, version);
  const existingAudits = (await store.get<RuleSetAuditEntry[]>(auditKey)) || [];
  await store.set(auditKey, [...initialAudits, ...existingAudits].slice(0, 500));

  return { ruleSets, activePointer };
}

export async function listRuleSets(
  modelId: string,
  version: string,
): Promise<{ ruleSets: RuleSet[]; activeRuleSet: { setId: string; name: string; revision: number; config: RuleSetConfig } }> {
  const store = getStore();
  let sets = await store.get<RuleSet[]>(getRuleSetsKey(modelId, version));
  let activePointer = await store.get<{ setId: string; revision: number }>(getActivePointerKey(modelId, version));

  if (!sets || sets.length === 0 || !activePointer) {
    const init = await initializeDefaultRuleSets(modelId, version);
    sets = init.ruleSets;
    activePointer = init.activePointer;
  }

  // Ensure active status matches pointer
  for (const s of sets) {
    s.isActive = s.id === activePointer.setId;
    s.activeRevision = s.isActive ? activePointer.revision : undefined;
  }

  const activeSet = sets.find(s => s.id === activePointer!.setId) || sets[0];
  const activeRev = activeSet.revisions.find(r => r.revision === activePointer!.revision) || activeSet.revisions[activeSet.revisions.length - 1];

  return {
    ruleSets: sets,
    activeRuleSet: {
      setId: activeSet.id,
      name: activeSet.name,
      revision: activeRev.revision,
      config: activeRev.config,
    },
  };
}

export async function getActiveRuleSet(
  modelId: string,
  version: string,
): Promise<{ setId: string; name: string; revision: number; config: RuleSetConfig } | null> {
  const store = getStore();
  const sets = await store.get<RuleSet[]>(getRuleSetsKey(modelId, version));
  const activePointer = await store.get<{ setId: string; revision: number }>(getActivePointerKey(modelId, version));

  if (!sets || sets.length === 0 || !activePointer) {
    return null;
  }

  const activeSet = sets.find(s => s.id === activePointer.setId) || sets[0];
  const activeRev = activeSet.revisions.find(r => r.revision === activePointer.revision) || activeSet.revisions[activeSet.revisions.length - 1];

  return {
    setId: activeSet.id,
    name: activeSet.name,
    revision: activeRev.revision,
    config: activeRev.config,
  };
}

export async function createRuleSet(
  modelId: string,
  version: string,
  data: {
    name: string;
    description?: string;
    config: RuleSetConfig;
    templateId?: 'standard' | 'strict' | 'relaxed' | 'population_adjusted' | 'custom';
    author: string;
    reason: string;
  },
): Promise<RuleSet> {
  const author = (data.author || '').trim();
  const reason = (data.reason || '').trim();
  if (!author) throw new Error('กรุณาระบุชื่อผู้สร้างชุดกฎ (ห้ามเว้นว่าง)');
  if (!reason) throw new Error('กรุณาระบุเหตุผลในการสร้างชุดกฎ (ห้ามเว้นว่าง)');

  const errors = validateRuleSetConfig(data.config);
  if (errors.length > 0) throw new Error(errors.join('; '));

  const store = getStore();
  const { ruleSets } = await listRuleSets(modelId, version);

  const name = data.name.trim();
  if (!name) throw new Error('กรุณาระบุชื่อชุดกฎ');
  if (ruleSets.some(s => s.name.toLowerCase() === name.toLowerCase())) {
    throw new Error(`ชื่อชุดกฎ "${name}" มีอยู่ในระบบแล้ว กรุณาใช้ชื่ออื่น`);
  }

  const now = new Date().toISOString();
  const setId = `ruleset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const initialRevision: RuleSetRevision = {
    revision: 1,
    config: structuredClone(data.config),
    createdAt: now,
    author,
    reason,
  };

  const newSet: RuleSet = {
    id: setId,
    name,
    description: data.description?.trim() || '',
    modelId,
    modelVersion: version,
    templateId: data.templateId || 'custom',
    currentRevision: 1,
    isActive: false,
    revisions: [initialRevision],
    createdAt: now,
    updatedAt: now,
  };

  ruleSets.push(newSet);
  await store.set(getRuleSetsKey(modelId, version), ruleSets);

  const auditEntry: RuleSetAuditEntry = {
    id: `audit_rs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now,
    modelId,
    modelVersion: version,
    setId,
    setName: name,
    revision: 1,
    action: 'CREATE',
    author,
    reason,
    diffs: computeRuleSetConfigDiff(null, data.config),
  };

  await logAuditEntry(modelId, version, auditEntry);
  return newSet;
}

export async function addRuleSetRevision(
  modelId: string,
  version: string,
  setId: string,
  data: {
    config: RuleSetConfig;
    author: string;
    reason: string;
  },
): Promise<{ ruleSet: RuleSet; newRevision: RuleSetRevision; auditEntry: RuleSetAuditEntry }> {
  const author = (data.author || '').trim();
  const reason = (data.reason || '').trim();
  if (!author) throw new Error('กรุณาระบุชื่อผู้แก้ไข (ห้ามเว้นว่าง)');
  if (!reason) throw new Error('กรุณาระบุเหตุผลในการแก้ไข (ห้ามเว้นว่าง)');

  const errors = validateRuleSetConfig(data.config);
  if (errors.length > 0) throw new Error(errors.join('; '));

  const store = getStore();
  const { ruleSets, activeRuleSet } = await listRuleSets(modelId, version);

  const targetSet = ruleSets.find(s => s.id === setId);
  if (!targetSet) throw new Error(`ไม่พบชุดกฎ "${setId}" ในระบบ`);

  // Immutability: previous revisions must NOT be modified
  const latestRev = targetSet.revisions[targetSet.revisions.length - 1];
  const nextRevNum = targetSet.currentRevision + 1;

  // Compute diff from latest revision
  const diffs = computeRuleSetConfigDiff(latestRev?.config, data.config);
  if (diffs.length === 0) {
    throw new Error('ไม่มีการเปลี่ยนแปลงค่าใดๆ ในชุดกฎ');
  }

  const now = new Date().toISOString();
  const newRevision: RuleSetRevision = {
    revision: nextRevNum,
    config: structuredClone(data.config),
    createdAt: now,
    author,
    reason,
  };

  targetSet.revisions.push(newRevision);
  targetSet.currentRevision = nextRevNum;
  targetSet.updatedAt = now;

  // If this set is active, also update active revision pointer if desired, or let user explicitly activate
  await store.set(getRuleSetsKey(modelId, version), ruleSets);

  const auditEntry: RuleSetAuditEntry = {
    id: `audit_rs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now,
    modelId,
    modelVersion: version,
    setId: targetSet.id,
    setName: targetSet.name,
    revision: nextRevNum,
    action: 'UPDATE',
    author,
    reason,
    diffs,
  };

  await logAuditEntry(modelId, version, auditEntry);
  return { ruleSet: targetSet, newRevision, auditEntry };
}

export async function activateRuleSetRevision(
  modelId: string,
  version: string,
  setId: string,
  revisionNumber: number,
  data: {
    author: string;
    reason: string;
  },
): Promise<{ activeRuleSet: { setId: string; name: string; revision: number; config: RuleSetConfig }; auditEntry: RuleSetAuditEntry }> {
  const author = (data.author || '').trim();
  const reason = (data.reason || '').trim();
  if (!author) throw new Error('กรุณาระบุชื่อผู้เปิดใช้งาน (ห้ามเว้นว่าง)');
  if (!reason) throw new Error('กรุณาระบุเหตุผลในการเปิดใช้งาน (ห้ามเว้นว่าง)');

  const store = getStore();
  const { ruleSets, activeRuleSet: prevActive } = await listRuleSets(modelId, version);

  const targetSet = ruleSets.find(s => s.id === setId);
  if (!targetSet) throw new Error(`ไม่พบชุดกฎ "${setId}"`);

  const targetRev = targetSet.revisions.find(r => r.revision === revisionNumber);
  if (!targetRev) throw new Error(`ไม่พบ Revision ${revisionNumber} ในชุดกฎ "${targetSet.name}"`);

  // Compute diff from previously active config
  const diffs = computeRuleSetConfigDiff(prevActive.config, targetRev.config);

  const now = new Date().toISOString();
  for (const s of ruleSets) {
    if (s.id === setId) {
      s.isActive = true;
      s.activeRevision = revisionNumber;
    } else {
      s.isActive = false;
      s.activeRevision = undefined;
    }
  }

  const activePointer = { setId, revision: revisionNumber };
  await store.set(getActivePointerKey(modelId, version), activePointer);
  await store.set(getRuleSetsKey(modelId, version), ruleSets);

  const auditEntry: RuleSetAuditEntry = {
    id: `audit_rs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now,
    modelId,
    modelVersion: version,
    setId: targetSet.id,
    setName: targetSet.name,
    revision: revisionNumber,
    action: 'ACTIVATE',
    author,
    reason,
    diffs,
  };

  await logAuditEntry(modelId, version, auditEntry);

  return {
    activeRuleSet: {
      setId: targetSet.id,
      name: targetSet.name,
      revision: revisionNumber,
      config: targetRev.config,
    },
    auditEntry,
  };
}

export async function revertRuleSetRevision(
  modelId: string,
  version: string,
  setId: string,
  targetRevisionNumber: number,
  data: {
    author: string;
    reason: string;
  },
): Promise<{ activeRuleSet: { setId: string; name: string; revision: number; config: RuleSetConfig }; auditEntry: RuleSetAuditEntry }> {
  const author = (data.author || '').trim();
  const reason = (data.reason || '').trim();
  if (!author) throw new Error('กรุณาระบุชื่อผู้ย้อนกลับ (ห้ามเว้นว่าง)');
  if (!reason) throw new Error('กรุณาระบุเหตุผลในการย้อนกลับ (ห้ามเว้นว่าง)');

  const store = getStore();
  const { ruleSets, activeRuleSet: prevActive } = await listRuleSets(modelId, version);

  const targetSet = ruleSets.find(s => s.id === setId);
  if (!targetSet) throw new Error(`ไม่พบชุดกฎ "${setId}"`);

  const targetRev = targetSet.revisions.find(r => r.revision === targetRevisionNumber);
  if (!targetRev) throw new Error(`ไม่พบ Revision ${targetRevisionNumber} ในชุดกฎ "${targetSet.name}"`);

  // Reverting activates the specified older revision without deleting subsequent revisions
  const diffs = computeRuleSetConfigDiff(prevActive.config, targetRev.config);

  const now = new Date().toISOString();
  for (const s of ruleSets) {
    if (s.id === setId) {
      s.isActive = true;
      s.activeRevision = targetRevisionNumber;
    } else {
      s.isActive = false;
      s.activeRevision = undefined;
    }
  }

  const activePointer = { setId, revision: targetRevisionNumber };
  await store.set(getActivePointerKey(modelId, version), activePointer);
  await store.set(getRuleSetsKey(modelId, version), ruleSets);

  const auditEntry: RuleSetAuditEntry = {
    id: `audit_rs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now,
    modelId,
    modelVersion: version,
    setId: targetSet.id,
    setName: targetSet.name,
    revision: targetRevisionNumber,
    action: 'REVERT',
    author,
    reason,
    diffs,
  };

  await logAuditEntry(modelId, version, auditEntry);

  return {
    activeRuleSet: {
      setId: targetSet.id,
      name: targetSet.name,
      revision: targetRevisionNumber,
      config: targetRev.config,
    },
    auditEntry,
  };
}

export async function listRuleSetAuditLogs(
  modelId: string,
  version: string,
): Promise<RuleSetAuditEntry[]> {
  const store = getStore();
  const logs = await store.get<RuleSetAuditEntry[]>(getAuditLogsKey(modelId, version));
  return logs || [];
}

async function logAuditEntry(
  modelId: string,
  version: string,
  entry: RuleSetAuditEntry,
): Promise<void> {
  const store = getStore();
  const key = getAuditLogsKey(modelId, version);
  const existing = (await store.get<RuleSetAuditEntry[]>(key)) || [];
  const updated = [entry, ...existing].slice(0, 500); // keep newest 500
  await store.set(key, updated);
}

// ─── Simulation on Past Runs ──────────────────────────────────────────────────
export interface SimulationItemResult {
  runId: string;
  period: string | null;
  fileName: string;
  actualAction: string;
  actualRuleId: string | null;
  simulatedAction: string;
  simulatedRuleId: string | null;
  changed: boolean;
  simulatedReasons: string[];
}

const DRIFT_RANK: Record<string, number> = {
  STABLE: 0,
  WARNING: 1,
  CRITICAL: 2,
};

function classifyLevel(val: number, warn: number, crit: number): 'STABLE' | 'WARNING' | 'CRITICAL' {
  if (val >= crit) return 'CRITICAL';
  if (val >= warn) return 'WARNING';
  return 'STABLE';
}

export function simulateRuleSetOnPastRuns(
  candidateConfig: RuleSetConfig,
  runs: MonitoringRun[],
  baseModel: any,
): SimulationItemResult[] {
  const modelWithConfig = {
    ...baseModel,
    ruleSetConfig: candidateConfig,
    thresholds: {
      ...baseModel.thresholds,
      psi_warning: candidateConfig.psi_warning,
      psi_critical: candidateConfig.psi_critical,
      auc_min: candidateConfig.auc_min,
      gini_min: candidateConfig.gini_min,
      ks_min: candidateConfig.ks_min,
    },
    driftConfig: {
      ...baseModel.driftConfig,
      labelPValueThreshold: candidateConfig.labelPValueThreshold,
      riskDecileAlertThresholdPctPoints: candidateConfig.decileAlertThresholdPctPoints,
    },
  };

  return runs.map(r => {
    // Dynamically re-classify PSI status from stored numerical value using candidate thresholds
    let newPsiStatus = r.drift?.psi?.status ?? 'NOT_AVAILABLE';
    const psiVal = r.drift?.psi?.value ?? (r.driftReport?.covariate?.metrics as any)?.score?.psi ?? (r.driftReport?.covariate?.metrics as any)?.psi?.value;
    if (typeof psiVal === 'number' && Number.isFinite(psiVal)) {
      newPsiStatus = classifyLevel(psiVal, candidateConfig.psi_warning, candidateConfig.psi_critical);
    }

    // Dynamically re-classify each CSI feature status from stored numerical value
    const newCsi: Record<string, any> = {};
    for (const [key, item] of Object.entries(r.drift?.csi || {})) {
      if (typeof item?.value === 'number' && Number.isFinite(item.value)) {
        const status = classifyLevel(item.value, candidateConfig.csi_warning, candidateConfig.csi_critical);
        newCsi[key] = {
          ...item,
          status,
          threshold: {
            warning: candidateConfig.csi_warning,
            critical: candidateConfig.csi_critical,
          },
        };
      } else {
        newCsi[key] = item;
      }
    }

    // Recompute covariate status from recomputed PSI & CSI statuses
    const availableStatuses = [
      ...(newPsiStatus && newPsiStatus !== 'NOT_AVAILABLE' ? [newPsiStatus] : []),
      ...Object.values(newCsi).map((c: any) => c.status).filter((s: string) => s && s !== 'NOT_AVAILABLE'),
    ];
    const newCovariateStatus = availableStatuses.reduce<any>(
      (worst, s) => (DRIFT_RANK[s] > DRIFT_RANK[worst] ? s : worst),
      'STABLE',
    );

    const otherStatuses = [
      newCovariateStatus,
      r.driftReport?.missing?.status,
      r.driftReport?.label?.status,
      r.driftReport?.concept?.status,
    ].filter((s): s is any => Boolean(s) && s !== 'NOT_AVAILABLE');

    const newOverallStatus = otherStatuses.reduce<any>(
      (worst, s) => (DRIFT_RANK[s] > DRIFT_RANK[worst] ? s : worst),
      'STABLE',
    );

    const clonedDrift = r.drift
      ? {
          ...r.drift,
          psi: {
            ...r.drift.psi,
            status: newPsiStatus,
            threshold: {
              warning: candidateConfig.psi_warning,
              critical: candidateConfig.psi_critical,
            },
          },
          csi: newCsi,
          overallStatus: newOverallStatus,
        }
      : null;

    const clonedDriftReport = r.driftReport
      ? {
          ...r.driftReport,
          covariate: {
            ...r.driftReport.covariate,
            status: newCovariateStatus,
          },
          summary: {
            ...r.driftReport.summary,
            overallStatus: newOverallStatus,
          },
        }
      : null;

    let clonedDriftExcl = r.driftExcludingFlagged;
    if (r.driftExcludingFlagged) {
      let exclPsiStatus = r.driftExcludingFlagged.psi?.status ?? 'NOT_AVAILABLE';
      const exclPsiVal = r.driftExcludingFlagged.psi?.value;
      if (typeof exclPsiVal === 'number' && Number.isFinite(exclPsiVal)) {
        exclPsiStatus = classifyLevel(exclPsiVal, candidateConfig.psi_warning, candidateConfig.psi_critical);
      }
      const exclCsi: Record<string, any> = {};
      for (const [k, item] of Object.entries(r.driftExcludingFlagged.csi || {})) {
        if (typeof item?.value === 'number' && Number.isFinite(item.value)) {
          exclCsi[k] = {
            ...item,
            status: classifyLevel(item.value, candidateConfig.csi_warning, candidateConfig.csi_critical),
            threshold: { warning: candidateConfig.csi_warning, critical: candidateConfig.csi_critical },
          };
        } else {
          exclCsi[k] = item;
        }
      }
      const exclStatuses = [
        ...(exclPsiStatus && exclPsiStatus !== 'NOT_AVAILABLE' ? [exclPsiStatus] : []),
        ...Object.values(exclCsi).map((c: any) => c.status).filter((s: string) => s && s !== 'NOT_AVAILABLE'),
      ];
      const exclOverallStatus = exclStatuses.reduce<any>(
        (worst, s) => (DRIFT_RANK[s] > DRIFT_RANK[worst] ? s : worst),
        'STABLE',
      );
      clonedDriftExcl = {
        ...r.driftExcludingFlagged,
        psi: {
          ...r.driftExcludingFlagged.psi,
          status: exclPsiStatus,
          threshold: { warning: candidateConfig.psi_warning, critical: candidateConfig.psi_critical },
        },
        csi: exclCsi,
        overallStatus: exclOverallStatus,
      };
    }

    let clonedDriftReportExcl = r.driftReportExcludingFlagged;
    if (r.driftReportExcludingFlagged) {
      const covExclVal = (r.driftReportExcludingFlagged.covariate?.metrics as any)?.score?.psi ?? r.driftExcludingFlagged?.psi?.value;
      const covExclStatus = typeof covExclVal === 'number' && Number.isFinite(covExclVal)
        ? classifyLevel(covExclVal, candidateConfig.psi_warning, candidateConfig.psi_critical)
        : r.driftReportExcludingFlagged.covariate?.status ?? 'STABLE';
      clonedDriftReportExcl = {
        ...r.driftReportExcludingFlagged,
        covariate: {
          ...r.driftReportExcludingFlagged.covariate,
          status: covExclStatus,
        },
      };
    }

    // Clone run to attach ruleSetConfig and recomputed drift metrics for trigger evaluation
    const clonedRun: MonitoringRun = {
      ...r,
      ruleSetConfig: candidateConfig,
      thresholdsSnapshot: {
        ...r.thresholdsSnapshot,
        psi_warning: candidateConfig.psi_warning,
        psi_critical: candidateConfig.psi_critical,
        auc_min: candidateConfig.auc_min,
        gini_min: candidateConfig.gini_min,
        ks_min: candidateConfig.ks_min,
      },
      ...(clonedDrift ? { drift: clonedDrift } : {}),
      ...(clonedDriftReport ? { driftReport: clonedDriftReport } : {}),
      ...(clonedDriftExcl ? { driftExcludingFlagged: clonedDriftExcl } : {}),
      ...(clonedDriftReportExcl ? { driftReportExcludingFlagged: clonedDriftReportExcl } : {}),
    };

    const simDecision: TriggerDecision = evaluateTrigger(clonedRun, modelWithConfig, runs);
    const actualAction = r.trigger?.action || 'CONTINUE';
    const actualRuleId = r.trigger?.matchedRuleId || null;
    const simAction = simDecision.action;
    const simRuleId = simDecision.matchedRuleId || null;

    const changed = actualAction !== simAction || actualRuleId !== simRuleId;

    return {
      runId: r.runId,
      period: r.period || null,
      fileName: r.fileName,
      actualAction,
      actualRuleId,
      simulatedAction: simAction,
      simulatedRuleId: simRuleId,
      changed,
      simulatedReasons: simDecision.reasons,
    };
  });
}

