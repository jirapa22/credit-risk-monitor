import { describe, it, expect, beforeEach } from 'vitest';
import { formatPValue } from '../lib/format';
import { buildMonthlyTrendData, type TrendInputLog } from '../lib/report/trendData';
import { buildActionStrategyRecommendations } from '../lib/report/actionRecommendations';
import { POST as prepareDraftRoute } from '../app/api/registry/models/[modelId]/prepare-draft-baseline/route';
import { createMemoryStore, setStore } from '../lib/storage/store';
import { createMemoryBlobStore, setBlobStore, type ReferenceDatasetBlob } from '../lib/storage/blob';
import {
  createDraftBaselineVersion,
  validateBaselineVersion,
  activateBaselineVersion,
  getActiveBaseline,
  listBaselineVersions,
  saveRun,
} from '../lib/storage/repositories';
import type { MonitoringRun } from '../lib/types';

describe('Task E (Step 13 Part 2): Dashboard Trend, Recommendations, P-value & Baseline Draft', () => {
  // 1. p-value formatting tests
  describe('p-value formatter (formatPValue)', () => {
    it('formats 0 and 0.00004 as "< 0.0001"', () => {
      expect(formatPValue(0)).toBe('< 0.0001');
      expect(formatPValue(0.00004)).toBe('< 0.0001');
      expect(formatPValue(0.00009)).toBe('< 0.0001');
      expect(formatPValue('0')).toBe('< 0.0001');
      expect(formatPValue('0.00004')).toBe('< 0.0001');
    });

    it('formats 0.0898 and normal p-values to 4 decimal places', () => {
      expect(formatPValue(0.0898)).toBe('0.0898');
      expect(formatPValue(0.05)).toBe('0.0500');
      expect(formatPValue(0.0001)).toBe('0.0001');
      expect(formatPValue(0.123456)).toBe('0.1235');
    });

    it('returns N/A for null, undefined, or empty values', () => {
      expect(formatPValue(null)).toBe('N/A');
      expect(formatPValue(undefined)).toBe('N/A');
      expect(formatPValue('')).toBe('N/A');
    });
  });

  // 2. Monthly Trend builder tests
  describe('Monthly Trend data builder (buildMonthlyTrendData)', () => {
    it('separates blocked runs without connecting metric lines and pulls per-round thresholds', () => {
      const sampleLogs: TrendInputLog[] = [
        {
          logId: 'run_m01',
          period: '2025-07',
          uploadedAt: '2025-08-01T10:00:00Z',
          fileName: 'm01_2025-07.csv',
          validationOk: true,
          verdict: 'STABLE',
          results: { psi: 0.0321, status: 'STABLE' },
          labelDrift: { actBadRate: 0.121, refBadRate: 0.1246 },
          performance: { auc: 0.785, gini: 0.57, ks: 0.42 },
          ruleSetName: 'Standard RuleSet',
          ruleSetRevision: 1,
          ruleSetConfig: {
            thresholds: { psi_warning: 0.10, psi_critical: 0.25 },
          },
          thresholdsSnapshot: { psi_warning: 0.10, psi_critical: 0.25, auc_min: 0.70 },
        },
        {
          logId: 'run_m02_blocked',
          period: '2025-08',
          uploadedAt: '2025-09-01T10:00:00Z',
          fileName: 'm02_broken.csv',
          validationOk: false,
          verdict: 'INVALID_DATA',
          results: null,
          labelDrift: null,
          performance: null,
          ruleSetName: 'Strict RuleSet',
          ruleSetRevision: 2,
          ruleSetConfig: {
            thresholds: { psi_warning: 0.08, psi_critical: 0.20 },
          },
          thresholdsSnapshot: { psi_warning: 0.08, psi_critical: 0.20, auc_min: 0.72 },
        },
        {
          logId: 'run_m03',
          period: '2025-09',
          uploadedAt: '2025-10-01T10:00:00Z',
          fileName: 'm03_2025-09.csv',
          validationOk: true,
          verdict: 'WARNING',
          results: { psi: 0.1425, status: 'WARNING' },
          labelDrift: { actBadRate: 0.155, refBadRate: 0.1246 },
          performance: { auc: 0.742, gini: 0.484, ks: 0.36 },
          ruleSetName: 'Strict RuleSet',
          ruleSetRevision: 2,
          ruleSetConfig: {
            thresholds: { psi_warning: 0.08, psi_critical: 0.20 },
          },
          thresholdsSnapshot: { psi_warning: 0.08, psi_critical: 0.20, auc_min: 0.72 },
        },
      ];

      const points = buildMonthlyTrendData(sampleLogs);
      expect(points).toHaveLength(3);

      // Point 0: m01 (valid, standard thresholds)
      expect(points[0].period).toBe('2025-07');
      expect(points[0].isBlocked).toBe(false);
      expect(points[0].psi).toBe(0.0321);
      expect(points[0].badRatePct).toBe(12.1);
      expect(points[0].auc).toBe(0.785);
      expect(points[0].blockedMarker).toBeNull();
      expect(points[0].psiWarningThreshold).toBe(0.10);
      expect(points[0].psiCriticalThreshold).toBe(0.25);

      // Point 1: m02 (blocked -> metrics MUST be null so line breaks, blockedMarker present)
      expect(points[1].period).toBe('2025-08');
      expect(points[1].isBlocked).toBe(true);
      expect(points[1].psi).toBeNull();
      expect(points[1].badRatePct).toBeNull();
      expect(points[1].auc).toBeNull();
      expect(points[1].blockedMarker).toBe(0);
      expect(points[1].psiWarningThreshold).toBe(0.08);
      expect(points[1].psiCriticalThreshold).toBe(0.20);

      // Point 2: m03 (valid, strict thresholds from ruleSetConfig)
      expect(points[2].period).toBe('2025-09');
      expect(points[2].isBlocked).toBe(false);
      expect(points[2].psi).toBe(0.1425);
      expect(points[2].badRatePct).toBe(15.5);
      expect(points[2].auc).toBe(0.742);
      expect(points[2].psiWarningThreshold).toBe(0.08);
      expect(points[2].psiCriticalThreshold).toBe(0.20);
      expect(points[2].aucThreshold).toBe(0.72);
    });
  });

  // 3. Rule-based strategy recommendations tests
  describe('Rule-based Strategy Recommendations (buildActionStrategyRecommendations)', () => {
    it('generates RECALIBRATE advice with bad rate evidence and NEVER advises retrain', () => {
      const res = buildActionStrategyRecommendations({
        action: 'RECALIBRATE',
        badRateChangePct: 51.3,
        referenceBadRate: 0.1246,
        actualBadRate: 0.1885,
        auc: 0.7612,
        maxCsiFeature: {
          key: 'feat_inquiries',
          displayName: 'จำนวนครั้งสืบค้นเครดิต',
          value: 0.338,
          status: 'CRITICAL',
        },
      });

      expect(res.action).toBe('RECALIBRATE');
      expect(res.nextSteps.length).toBeGreaterThanOrEqual(2);
      const fullText = res.nextSteps.join(' ');
      expect(fullText).toContain('+51.3%');
      expect(fullText).toContain('0.7612');
      expect(fullText).toContain('จำนวนครั้งสืบค้นเครดิต');
      expect(fullText.toLowerCase()).not.toContain('retrain');
      expect(res.disclaimer).toContain('ผู้ทบทวน');
    });

    it('generates CONSIDER_RETRAIN advice explicitly mentioning retrain and max CSI evidence', () => {
      const res = buildActionStrategyRecommendations({
        action: 'CONSIDER_RETRAIN',
        psiVal: 0.3125,
        maxCsiFeature: {
          key: 'feat_util',
          displayName: 'อัตราใช้วงเงิน',
          value: 0.412,
          status: 'CRITICAL',
        },
      });

      expect(res.action).toBe('CONSIDER_RETRAIN');
      const fullText = res.nextSteps.join(' ');
      expect(fullText.toLowerCase()).toContain('retrain');
      expect(fullText).toContain('อัตราใช้วงเงิน');
      expect(fullText).toContain('0.4120');
    });

    it('generates INVESTIGATE_DATA advice with rejected row count and NEVER advises retrain', () => {
      const res = buildActionStrategyRecommendations({
        action: 'INVESTIGATE_DATA',
        rejectedRows: 45,
        rejectedPct: 3.5,
        issueTypes: ['ค่าว่างในข้อมูล', 'ค่านอกช่วงที่กำหนด'],
      });

      expect(res.action).toBe('INVESTIGATE_DATA');
      const fullText = res.nextSteps.join(' ');
      expect(fullText).toContain('45 แถว');
      expect(fullText).toContain('3.5%');
      expect(fullText.toLowerCase()).not.toContain('retrain');
    });

    it('generates MONITOR_CLOSELY advice without advising retrain', () => {
      const res = buildActionStrategyRecommendations({
        action: 'MONITOR_CLOSELY',
        psiVal: 0.145,
      });

      expect(res.action).toBe('MONITOR_CLOSELY');
      const fullText = res.nextSteps.join(' ');
      expect(fullText).toContain('0.1450');
      expect(fullText.toLowerCase()).not.toContain('retrain');
    });

    it('generates CONTINUE advice without advising retrain', () => {
      const res = buildActionStrategyRecommendations({
        action: 'CONTINUE',
        psiVal: 0.021,
      });

      expect(res.action).toBe('CONTINUE');
      const fullText = res.nextSteps.join(' ');
      expect(fullText).toContain('0.0210');
      expect(fullText.toLowerCase()).not.toContain('retrain');
    });
  });

  // 4. Prepare Draft Baseline endpoint tests
  describe('Prepare Draft Baseline API (/api/registry/models/[modelId]/prepare-draft-baseline)', () => {
    const testModelId = 'test_model_step13';
    const testRefId = 'ref_step13_001';
    const testRunId = 'run_step13_m05';

    beforeEach(async () => {
      setStore(createMemoryStore());
      const memBlob = createMemoryBlobStore();
      setBlobStore(memBlob);

      // Seed valid reference dataset with sufficient rows (250) and realistic score-label correlation
      const rows = Array.from({ length: 250 }, (_, i) => {
        const isBad = i < 30;
        const score = isBad ? 420 + (i % 40) : 560 + (i % 80);
        return {
          app_id: `A${i + 1}`,
          score_val: score,
          target_flag: isBad ? 1 : 0,
        };
      });

      const refBlob: ReferenceDatasetBlob = {
        meta: {
          referenceId: testRefId,
          version: '1.0.0',
          modelId: testModelId,
          description: 'Step 13 test ref',
          source: 'test',
          createdAt: new Date().toISOString(),
          rowCount: rows.length,
          badCount: 30,
          badRate: 30 / 250,
          periodStart: '2025-01-01',
          periodEnd: '2025-06-30',
          columns: ['app_id', 'score_val', 'target_flag'],
          sha256: 'hash_ref_step13',
        },
        rows,
      };
      await memBlob.put(testRefId, refBlob);

      await createDraftBaselineVersion(testModelId, {
        version: '1.0.0',
        name: 'Test Loan Model Step 13',
        description: 'Initial active model',
        referenceDatasetId: testRefId,
        mode: 'score_column',
        columns: {
          idColumn: 'app_id',
          dateColumn: null,
          labelColumn: 'target_flag',
          scoreColumn: 'score_val',
        },
        thresholds: {
          psi_warning: 0.10,
          psi_critical: 0.25,
          gini_min: 0.10,
          auc_min: 0.55,
          ks_min: 0.10,
          csi_features: {},
        },
      });

      const valRes = await validateBaselineVersion(testModelId, '1.0.0', { calibrationResamples: 5 });
      expect(valRes.ok).toBe(true);
      await activateBaselineVersion(testModelId, '1.0.0', {
        by: 'admin',
        note: 'Initial activation',
      });

      // Save a monitoring run
      const runRecord: MonitoringRun = {
        runId: testRunId,
        kind: 'monitoring',
        createdAt: new Date().toISOString(),
        model: {
          modelId: testModelId,
          configVersion: '1.0.0',
        },
        modelName: 'Test Loan Model Step 13',
        referenceId: testRefId,
        fileName: 'm05_2025-11.csv',
        period: '2025-11',
        thresholdsSnapshot: {
          psi_warning: 0.10,
          psi_critical: 0.25,
          gini_min: 0.10,
          auc_min: 0.55,
          ks_min: 0.10,
          csi_features: {},
        },
        validation: {
          ok: true,
          totalRows: 100,
          validRows: 100,
          rejectedRows: 0,
          rejectedPct: 0,
          blockingErrors: [],
          warnings: [],
          groups: [],
          issues: [],
        },
        drift: null,
      };
      await saveRun(runRecord);
    });

    it('returns HTTP 400 when author or reason is missing', async () => {
      const reqMissingAuthor = new Request(
        `http://localhost:3000/api/registry/models/${testModelId}/prepare-draft-baseline`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ runId: testRunId, author: '', reason: 'Test reason' }),
        }
      );
      const res1 = await prepareDraftRoute(reqMissingAuthor, {
        params: { modelId: testModelId },
      });
      expect(res1.status).toBe(400);

      const reqMissingReason = new Request(
        `http://localhost:3000/api/registry/models/${testModelId}/prepare-draft-baseline`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ runId: testRunId, author: 'Somchai', reason: '   ' }),
        }
      );
      const res2 = await prepareDraftRoute(reqMissingReason, {
        params: { modelId: testModelId },
      });
      expect(res2.status).toBe(400);
    });

    it('creates a DRAFT baseline version without altering the ACTIVE baseline', async () => {
      const activeBefore = await getActiveBaseline(testModelId);
      expect(activeBefore?.version).toBe('1.0.0');

      const req = new Request(
        `http://localhost:3000/api/registry/models/${testModelId}/prepare-draft-baseline`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            runId: testRunId,
            author: 'Somchai Risk',
            reason: 'เตรียมปรับโครงสร้าง baseline หลังพบ drift งวด m05',
          }),
        }
      );

      const res = await prepareDraftRoute(req, {
        params: { modelId: testModelId },
      });
      expect(res.status).toBe(201);

      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.status).toBe('DRAFT');
      expect(json.draftVersion).toBe('1.1.0');
      expect(json.activeVersion).toBe('1.0.0');

      // Verify invariant: ACTIVE baseline is STILL 1.0.0
      const activeAfter = await getActiveBaseline(testModelId);
      expect(activeAfter?.version).toBe('1.0.0');
      expect(activeAfter?.status).toBe('ACTIVE');

      // Verify DRAFT exists in registry with audit info
      const allVersions = await listBaselineVersions(testModelId);
      const createdDraft = allVersions.find(v => v.version === '1.1.0');
      expect(createdDraft).toBeDefined();
      expect(createdDraft?.status).toBe('DRAFT');
      expect(createdDraft?.createdBy).toBe('Somchai Risk');
      const lastHistory = createdDraft?.statusHistory[createdDraft.statusHistory.length - 1];
      expect(lastHistory?.by).toBe('Somchai Risk');
      expect(lastHistory?.note).toContain('เตรียมปรับโครงสร้าง baseline');
    });
  });
});
