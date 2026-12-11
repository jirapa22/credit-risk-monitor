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

    it('deduplicates multiple runs in the same period into 1 point using the latest run', () => {
      const duplicatePeriodLogs: TrendInputLog[] = [
        {
          logId: 'run_2025_07_old',
          period: '2025-07',
          uploadedAt: '2025-08-01T08:00:00.000Z',
          fileName: 'm01_round1.csv',
          validationOk: true,
          verdict: 'WARNING',
          results: { psi: 0.1411, status: 'WARNING' },
          labelDrift: { actBadRate: 0.14, refBadRate: 0.12 },
          performance: { auc: 0.71, gini: 0.42, ks: 0.31 },
          ruleSetConfig: { psi_warning: 0.10, psi_critical: 0.25, auc_min: 0.55 },
        },
        {
          logId: 'run_2025_07_latest',
          period: '2025-07',
          uploadedAt: '2025-08-05T15:30:00.000Z',
          fileName: 'm01_round2_fixed.csv',
          validationOk: true,
          verdict: 'STABLE',
          results: { psi: 0.0285, status: 'STABLE' },
          labelDrift: { actBadRate: 0.122, refBadRate: 0.12 },
          performance: { auc: 0.758, gini: 0.516, ks: 0.39 },
          ruleSetConfig: { psi_warning: 0.10, psi_critical: 0.25, auc_min: 0.55 },
        },
      ];

      // Verify both ascending and descending input order yield identical 1-point result
      for (const input of [duplicatePeriodLogs, [...duplicatePeriodLogs].reverse()]) {
        const points = buildMonthlyTrendData(input);
        expect(points).toHaveLength(1);
        expect(points[0].period).toBe('2025-07');
        expect(points[0].runId).toBe('run_2025_07_latest');
        expect(points[0].fileName).toBe('m01_round2_fixed.csv');
        expect(points[0].psi).toBe(0.0285);
        expect(points[0].verdict).toBe('STABLE');
        expect(points[0].totalRoundsInPeriod).toBe(2);
      }
    });

    it('preserves full multi-month range for OOT datasets (e.g. "2025-01 – 2025-06") without truncating to "2025-01"', () => {
      const ootAndMonthlyLogs: TrendInputLog[] = [
        {
          logId: 'run_oot_legacy',
          period: null,
          uploadedAt: '2025-07-02T09:00:00.000Z',
          fileName: 'oot_cashloan_2025_h1.csv',
          validationOk: true,
          verdict: 'STABLE',
          results: { psi: 0.0412, status: 'STABLE' },
          uploadSummary: {
            periods: [
              { period: '2025-03' },
              { period: '2025-01' },
              { period: '2025-06' },
              { period: '2025-02' },
            ],
          },
          thresholdsSnapshot: { psi_warning: 0.10, psi_critical: 0.25, auc_min: 0.55 },
        },
        {
          logId: 'run_m01',
          period: '2025-07',
          uploadedAt: '2025-08-01T10:00:00.000Z',
          fileName: 'm01_2025-07.csv',
          validationOk: true,
          verdict: 'STABLE',
          results: { psi: 0.021, status: 'STABLE' },
          thresholdsSnapshot: { psi_warning: 0.10, psi_critical: 0.25, auc_min: 0.55 },
        },
      ];

      const points = buildMonthlyTrendData(ootAndMonthlyLogs);
      expect(points).toHaveLength(2);
      expect(points[0].period).toBe('2025-01 – 2025-06');
      expect(points[0].date).toBe('2025-01 – 2025-06');
      expect(points[0].runId).toBe('run_oot_legacy');
      expect(points[1].period).toBe('2025-07');
    });
  });

  // 3. Rule-based strategy recommendations tests
  describe('Rule-based Strategy Recommendations (buildActionStrategyRecommendations)', () => {
    it('generates RECALIBRATE advice with AUC >= threshold evidence and NEVER advises retrain', () => {
      const res = buildActionStrategyRecommendations({
        action: 'RECALIBRATE',
        badRateChangePct: 51.3,
        referenceBadRate: 0.1246,
        actualBadRate: 0.1885,
        auc: 0.7369,
        aucThreshold: 0.55,
        maxCsiFeature: {
          key: 'feat_inquiries',
          displayName: 'จำนวนครั้งสืบค้นเครดิต',
          value: 0.338,
          status: 'CRITICAL',
        },
      });

      expect(res.action).toBe('RECALIBRATE');
      expect(res.nextSteps).toEqual([
        'พิจารณาปรับจูนคะแนนหรือเส้นตัดคะแนน (Cut-off Score): อัตราหนี้เสียจริงเปลี่ยนไป +51.3% (จากเดิม 12.46% เป็น 18.85%) แต่ความสามารถจัดอันดับยังอยู่เหนือเกณฑ์ (AUC = 0.7369 เทียบเกณฑ์ขั้นต่ำ 0.55) จึงควรพิจารณาปรับ Cut-off ให้สอดคล้องกับอัตราหนี้เสียใหม่',
        'ทดสอบผลกระทบจำลองต่ออัตราการอนุมัติ (Approval Rate) และความเสี่ยงพอร์ต ก่อนนำจุดตัดคะแนนใหม่ไปบังคับใช้จริง',
        'ตรวจสอบการกระจายตัวของตัวแปร จำนวนครั้งสืบค้นเครดิต ควบคู่กัน (CSI สูงสุดที่ 0.3380) เพื่อดูว่ามีผลต่อกลุ่มลูกค้าที่ย้ายคะแนนอย่างไร',
      ]);
      const fullText = res.nextSteps.join(' ');
      expect(fullText).not.toContain('แต่AUC');
      expect(fullText.toLowerCase()).not.toContain('retrain');
      expect(res.disclaimer).toContain('ผู้ทบทวน');
    });

    it('does NOT claim ranking ability is above threshold when AUC < threshold or threshold missing', () => {
      const belowRes = buildActionStrategyRecommendations({
        action: 'RECALIBRATE',
        badRateChangePct: 40.0,
        referenceBadRate: 0.10,
        actualBadRate: 0.14,
        auc: 0.512,
        aucThreshold: 0.55,
      });

      expect(belowRes.nextSteps[0]).toBe(
        'พิจารณาปรับจูนคะแนนหรือเส้นตัดคะแนน (Cut-off Score): อัตราหนี้เสียจริงเปลี่ยนไป +40.0% (จากเดิม 10.00% เป็น 14.00%) โดยค่าความสามารถจัดอันดับต่ำกว่าเกณฑ์ (AUC = 0.5120 ต่ำกว่าเกณฑ์ขั้นต่ำ 0.55) ควรทบทวนประสิทธิภาพของแบบจำลองร่วมกับการปรับ Cut-off',
      );
      expect(belowRes.nextSteps[0]).not.toContain('ความสามารถจัดอันดับยังอยู่เหนือเกณฑ์');
      expect(belowRes.nextSteps.join(' ').toLowerCase()).not.toContain('retrain');

      const noThresholdRes = buildActionStrategyRecommendations({
        action: 'RECALIBRATE',
        badRateChangePct: 40.0,
        referenceBadRate: 0.10,
        actualBadRate: 0.14,
        auc: 0.7369,
        aucThreshold: null,
      });

      expect(noThresholdRes.nextSteps[0]).toBe(
        'พิจารณาปรับจูนคะแนนหรือเส้นตัดคะแนน (Cut-off Score): อัตราหนี้เสียจริงเปลี่ยนไป +40.0% (จากเดิม 10.00% เป็น 14.00%) โดยมีค่า AUC = 0.7369 (ไม่ได้บันทึกเกณฑ์ขั้นต่ำในรอบนี้) ควรพิจารณาปรับ Cut-off และตรวจเทียบกับเกณฑ์ความสามารถจัดอันดับควบคู่กัน',
      );
      expect(noThresholdRes.nextSteps[0]).not.toContain('ความสามารถจัดอันดับยังอยู่เหนือเกณฑ์');
    });

    it('matches exact text snapshots across all trigger actions with complete phrasing and proper spacing', () => {
      const retrainRes = buildActionStrategyRecommendations({
        action: 'CONSIDER_RETRAIN',
        psiVal: 0.3125,
        maxCsiFeature: {
          key: 'feat_util',
          displayName: 'อัตราใช้วงเงิน',
          value: 0.412,
          status: 'CRITICAL',
        },
      });
      expect(retrainRes.nextSteps).toEqual([
        'เตรียมวางแผนพัฒนาแบบจำลองใหม่ (Retrain Model): พบสัญญาณโมเดลเสื่อมสภาพอย่างมีนัยสำคัญ (พบ CSI สูงสุดที่ตัวแปร อัตราใช้วงเงิน = 0.4120) เกินกว่าที่จะแก้ไขด้วยการปรับเฉพาะเส้นตัดคะแนน',
        'รวบรวมข้อมูลพอร์ตสินเชื่อและตัวแปรในงวดล่าสุด เพื่อวิเคราะห์ความสัมพันธ์และโครงสร้าง Scorecard ใหม่',
        'กำหนดช่วงเวลาทดสอบโมเดลใหม่แบบคู่ขนาน (Parallel / Shadow Run) และประเมินทรัพยากรที่ต้องใช้',
      ]);

      const dataRes = buildActionStrategyRecommendations({
        action: 'INVESTIGATE_DATA',
        rejectedRows: 45,
        rejectedPct: 3.5,
        issueTypes: ['ค่าว่างในข้อมูล', 'ค่านอกช่วงที่กำหนด'],
      });
      expect(dataRes.nextSteps).toEqual([
        'ตรวจสอบคุณภาพข้อมูลจากระบบต้นทาง (Data Pipeline / Source Systems): พบความผิดปกติของข้อมูลในงวดนี้ (พบแถวที่ถูกตัด 45 แถว หรือ 3.5%) ประเภทปัญหาหลัก: ค่าว่างในข้อมูล, ค่านอกช่วงที่กำหนด',
        'ประสานงานทีมวิศวกรรมข้อมูลเพื่อตรวจสอบว่ามีการเปลี่ยนแปลงโครงสร้างคอลัมน์ ค่าว่าง หรือระบบต้นทาง Core Banking หรือไม่',
        'ระงับการนำผล Drift ในงวดนี้ไปปรับนโยบายสินเชื่อ จนกว่าจะแก้ไขข้อมูลต้นทางและประมวลผลใหม่อีกครั้ง',
      ]);
      expect(dataRes.nextSteps.join(' ').toLowerCase()).not.toContain('retrain');

      const driftRes = buildActionStrategyRecommendations({
        action: 'INVESTIGATE_DRIFT',
        psiVal: 0.2103,
        maxCsiFeature: {
          key: 'feat_inquiries',
          displayName: 'จำนวนครั้งสืบค้นเครดิต',
          value: 0.338,
          status: 'CRITICAL',
        },
      });
      expect(driftRes.nextSteps).toEqual([
        'ตรวจสอบสาเหตุการเปลี่ยนแปลงการกระจายของข้อมูลลูกค้า (Covariate Drift): พบการเปลี่ยนแปลงระดับสูงในงวดนี้ (พบ CSI สูงสุดที่ตัวแปร จำนวนครั้งสืบค้นเครดิต = 0.3380) ควรตรวจสอบว่าเกิดจากแคมเปญการตลาด ช่องทางการสมัคร หรือเกณฑ์รับลูกค้าที่เปลี่ยนไป',
        'เปรียบเทียบสัดส่วนประชากรรายช่วง (Bin Overlay) ของตัวแปรที่มีค่า CSI สูง เพื่อระบุกลุ่มลูกค้าที่เปลี่ยนแปลงชัดเจนที่สุด',
        'ติดตามผลในรอบถัดไปอย่างใกล้ชิด หากยังพบการเปลี่ยนแปลงระดับวิกฤตต่อเนื่องตามเกณฑ์ของชุดกฎ จึงค่อยยกระดับการทบทวนในรอบถัดไป',
      ]);
      expect(driftRes.nextSteps.join(' ').toLowerCase()).not.toContain('retrain');

      const monitorRes = buildActionStrategyRecommendations({
        action: 'MONITOR_CLOSELY',
        psiVal: 0.145,
      });
      expect(monitorRes.nextSteps).toEqual([
        'ติดตามผลในรอบถัดไปอย่างใกล้ชิด (Monitor Closely): พบสัญญาณเตือนระดับเฝ้าระวัง (PSI: 0.1450) แต่ยังไม่เข้าสู่ระดับวิกฤต จึงยังไม่ต้องปรับเปลี่ยนโมเดลในงวดนี้',
        'ตรวจสอบพฤติกรรมของกลุ่มลูกค้างวดนี้เป็นพิเศษ เช่น แหล่งที่มาของลูกค้าหรือช่องทางการสมัคร (Channel Shift)',
        'หากพบสัญญาณเตือนต่อเนื่องกันในรอบเดือนถัดไป ให้เตรียมยกระดับการทบทวนตามนโยบายบริหารความเสี่ยง',
      ]);
      expect(monitorRes.nextSteps.join(' ').toLowerCase()).not.toContain('retrain');

      const continueRes = buildActionStrategyRecommendations({
        action: 'CONTINUE',
        psiVal: 0.021,
      });
      expect(continueRes.nextSteps).toEqual([
        'ใช้งานแบบจำลองต่อไปได้ตามปกติ (Continue Operation): ตัวชี้วัดเสถียรภาพและคุณภาพข้อมูลทั้งหมดอยู่ในเกณฑ์ปกติ (PSI รวม: 0.0210)',
        'บันทึกผลการตรวจสอบรอบนี้ลงในประวัติการเฝ้าระวังประจำงวด และติดตามรอบถัดไปตามรอบเวลาปกติ',
      ]);
      expect(continueRes.nextSteps.join(' ').toLowerCase()).not.toContain('retrain');

      const blockedRes = buildActionStrategyRecommendations({
        action: 'BLOCKED_INVALID_DATA',
        rejectedRows: 100,
        totalRows: 100,
      });
      expect(blockedRes.nextSteps).toEqual([
        'ระงับการใช้ผลการตรวจสอบ: ข้อมูลไม่ผ่านเกณฑ์การตรวจสอบความถูกต้อง (ถูกปฏิเสธ 100/100 แถว)',
        'ตรวจสอบไฟล์ข้อมูลต้นทางและแก้ไขข้อผิดพลาด ก่อนนำเข้าข้อมูลซ้ำด้วยตัวเลือก replace',
      ]);
      expect(blockedRes.nextSteps.join(' ').toLowerCase()).not.toContain('retrain');

      // Verify zero double spaces or missing space after "แต่" across all actions
      const allActions = [retrainRes, dataRes, driftRes, monitorRes, continueRes, blockedRes];
      for (const res of allActions) {
        for (const line of res.nextSteps) {
          expect(line).not.toMatch(/  +/);
          expect(line).not.toMatch(/แต่[A-Za-z0-9]/);
        }
      }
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
