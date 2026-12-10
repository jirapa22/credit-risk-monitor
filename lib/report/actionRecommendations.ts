/**
 * Rule-based Next Steps & Strategy Recommendations (Step 13 Part 2)
 *
 * Translates trigger actions and run evidence into actionable, rule-based
 * next steps for the risk review team without using AI/LLM.
 * Strictly avoids recommending retrain when the action is not CONSIDER_RETRAIN.
 */

export interface StrategyEvidenceContext {
  action: string;
  psiVal?: number | null;
  maxCsiFeature?: {
    key: string;
    displayName: string;
    value: number;
    status: string;
  } | null;
  badRateChangePct?: number | null;
  actualBadRate?: number | null;
  referenceBadRate?: number | null;
  auc?: number | null;
  gini?: number | null;
  rejectedRows?: number;
  rejectedPct?: number;
  totalRows?: number;
  issueTypes?: string[];
}

export interface ActionStrategyResponse {
  action: string;
  actionTitle: string;
  actionTone: 'emerald' | 'amber' | 'rose' | 'slate';
  nextSteps: string[];
  disclaimer: string;
}

const ACTION_TITLES: Record<string, string> = {
  CONTINUE: 'ดำเนินการใช้งานแบบจำลองต่อไปตามปกติ (Continue Operation)',
  MONITOR_CLOSELY: 'เฝ้าระวังและติดตามผลอย่างใกล้ชิด (Monitor Closely)',
  RECALIBRATE: 'พิจารณาปรับเทียบจุดตัดคะแนน (Recalibrate / Adjust Cut-off)',
  CONSIDER_RETRAIN: 'เตรียมวางแผนพัฒนาแบบจำลองใหม่ (Consider Retrain)',
  INVESTIGATE_DATA: 'ตรวจสอบคุณภาพข้อมูลจากระบบต้นทาง (Investigate Data Quality)',
  BLOCKED_INVALID_DATA: 'ระงับการใช้ผลเนื่องจากข้อมูลไม่ผ่านเกณฑ์ (Blocked - Invalid Data)',
};

const ACTION_TONES: Record<string, 'emerald' | 'amber' | 'rose' | 'slate'> = {
  CONTINUE: 'emerald',
  MONITOR_CLOSELY: 'amber',
  RECALIBRATE: 'amber',
  CONSIDER_RETRAIN: 'rose',
  INVESTIGATE_DATA: 'amber',
  BLOCKED_INVALID_DATA: 'rose',
};

const STRATEGY_DISCLAIMER =
  'คำแนะนำนี้เป็นข้อเสนอแนะเชิงระบบตามกฎเกณฑ์ (Rule-based Decision Support) ผู้ทบทวนและคณะกรรมการบริหารความเสี่ยงเป็นผู้ตัดสินใจขั้นสุดท้าย';

export function buildActionStrategyRecommendations(
  ctx: StrategyEvidenceContext,
): ActionStrategyResponse {
  const action = ctx.action || 'CONTINUE';
  const actionTitle = ACTION_TITLES[action] || action;
  const actionTone = ACTION_TONES[action] || 'slate';
  const steps: string[] = [];

  switch (action) {
    case 'RECALIBRATE': {
      const relChgText =
        ctx.badRateChangePct !== undefined && ctx.badRateChangePct !== null
          ? `${ctx.badRateChangePct >= 0 ? '+' : ''}${ctx.badRateChangePct.toFixed(1)}%`
          : null;
      const refText =
        ctx.referenceBadRate !== undefined && ctx.referenceBadRate !== null
          ? `${(ctx.referenceBadRate * 100).toFixed(2)}%`
          : null;
      const actText =
        ctx.actualBadRate !== undefined && ctx.actualBadRate !== null
          ? `${(ctx.actualBadRate * 100).toFixed(2)}%`
          : null;
      const aucText =
        ctx.auc !== undefined && ctx.auc !== null
          ? `AUC: ${ctx.auc.toFixed(4)}`
          : 'ความสามารถจัดอันดับของโมเดลยังดี';

      if (relChgText && refText && actText) {
        steps.push(
          `พิจารณาปรับจูนคะแนนหรือเส้นตัดคะแนน (Cut-off Score): อัตราหนี้เสียจริงเปลี่ยนไป ${relChgText} (จากเดิม ${refText} เป็น ${actText}) แต่${aucText} จึงควรพิจารณาปรับ Cut-off ให้สอดคล้องกับอัตราหนี้เสียใหม่`,
        );
      } else {
        steps.push(
          `พิจารณาปรับจูนคะแนนหรือเส้นตัดคะแนน (Cut-off Score): อัตราหนี้เสียเปลี่ยนแต่${aucText} ควรปรับเส้นตัดคะแนนแทนการเปลี่ยนแบบจำลอง`,
        );
      }

      steps.push(
        'ทดสอบผลกระทบจำลองต่ออัตราการอนุมัติ (Approval Rate) และความเสี่ยงพอร์ต ก่อนนำจุดตัดคะแนนใหม่ไปบังคับใช้จริง',
      );

      if (
        ctx.maxCsiFeature &&
        (ctx.maxCsiFeature.status === 'WARNING' || ctx.maxCsiFeature.status === 'CRITICAL')
      ) {
        steps.push(
          `ตรวจสอบการกระจายตัวของตัวแปร ${ctx.maxCsiFeature.displayName} ควบคู่กัน (CSI สูงสุดที่ ${ctx.maxCsiFeature.value.toFixed(4)}) เพื่อดูว่ามีผลต่อกลุ่มลูกค้าที่ย้ายคะแนนอย่างไร`,
        );
      }
      break;
    }

    case 'CONSIDER_RETRAIN': {
      let evidenceMsg = '';
      if (
        ctx.maxCsiFeature &&
        (ctx.maxCsiFeature.status === 'WARNING' || ctx.maxCsiFeature.status === 'CRITICAL')
      ) {
        evidenceMsg = ` (พบ CSI สูงสุดที่ตัวแปร ${ctx.maxCsiFeature.displayName} = ${ctx.maxCsiFeature.value.toFixed(4)})`;
      } else if (ctx.psiVal !== undefined && ctx.psiVal !== null) {
        evidenceMsg = ` (ค่า PSI รวม: ${ctx.psiVal.toFixed(4)})`;
      }

      steps.push(
        `เตรียมวางแผนพัฒนาแบบจำลองใหม่ (Retrain Model): พบสัญญาณโมเดลเสื่อมสภาพอย่างมีนัยสำคัญ${evidenceMsg} เกินกว่าที่จะแก้ไขด้วยการปรับเฉพาะเส้นตัดคะแนน`,
      );
      steps.push(
        'รวบรวมข้อมูลพอร์ตสินเชื่อและตัวแปรในงวดล่าสุดเพื่อวิเคราะห์ความสัมพันธ์และโครงสร้าง Scorecard ใหม่',
      );
      steps.push(
        'กำหนดช่วงเวลาทดสอบโมเดลใหม่แบบคู่ขนาน (Parallel / Shadow Run) และประเมินทรัพยากรที่ต้องใช้',
      );
      break;
    }

    case 'INVESTIGATE_DATA': {
      const rejText =
        ctx.rejectedRows !== undefined && ctx.rejectedRows > 0
          ? ` (พบแถวที่ถูกตัด ${ctx.rejectedRows.toLocaleString()} แถว${
              ctx.rejectedPct !== undefined ? ` หรือ ${ctx.rejectedPct.toFixed(1)}%` : ''
            })`
          : '';
      const issuesText =
        ctx.issueTypes && ctx.issueTypes.length > 0
          ? ` ประเภทปัญหาหลัก: ${ctx.issueTypes.slice(0, 3).join(', ')}`
          : '';

      steps.push(
        `ตรวจสอบคุณภาพข้อมูลจากระบบต้นทาง (Data Pipeline / Source Systems): พบความผิดปกติของข้อมูลในงวดนี้${rejText}${issuesText}`,
      );
      steps.push(
        'ประสานงานทีมวิศวกรรมข้อมูลเพื่อตรวจสอบว่ามีการเปลี่ยนแปลงโครงสร้างคอลัมน์ ค่าว่าง หรือระบบต้นทาง Core Banking หรือไม่',
      );
      steps.push(
        'ระงับการนำผล Drift ในงวดนี้ไปปรับนโยบายสินเชื่อจนกว่าจะแก้ไขข้อมูลต้นทางและประมวลผลใหม่อีกครั้ง',
      );
      break;
    }

    case 'MONITOR_CLOSELY': {
      let evidenceText = '';
      if (ctx.psiVal !== undefined && ctx.psiVal !== null) {
        evidenceText = ` (PSI: ${ctx.psiVal.toFixed(4)})`;
      } else if (ctx.maxCsiFeature) {
        evidenceText = ` (ตัวแปร ${ctx.maxCsiFeature.displayName} มี CSI: ${ctx.maxCsiFeature.value.toFixed(4)})`;
      }

      steps.push(
        `ติดตามผลในรอบถัดไปอย่างใกล้ชิด (Monitor Closely): พบสัญญาณเตือนระดับเฝ้าระวัง${evidenceText} แต่ยังไม่เข้าสู่ระดับวิกฤต จึงยังไม่ต้องปรับเปลี่ยนโมเดลในงวดนี้`,
      );
      steps.push(
        'ตรวจสอบพฤติกรรมของกลุ่มลูกค้างวดนี้เป็นพิเศษ เช่น แหล่งที่มาของลูกค้าหรือช่องทางการสมัคร (Channel Shift)',
      );
      steps.push(
        'หากพบสัญญาณเตือนต่อเนื่องกันในรอบเดือนถัดไป ให้เตรียมยกระดับการทบทวนตามนโยบายบริหารความเสี่ยง',
      );
      break;
    }

    case 'CONTINUE': {
      const psiEvidence =
        ctx.psiVal !== undefined && ctx.psiVal !== null
          ? ` (PSI รวม: ${ctx.psiVal.toFixed(4)})`
          : '';
      steps.push(
        `ใช้งานแบบจำลองต่อไปได้ตามปกติ (Continue Operation): ตัวชี้วัดเสถียรภาพและคุณภาพข้อมูลทั้งหมดอยู่ในเกณฑ์ปกติ${psiEvidence}`,
      );
      steps.push(
        'บันทึกผลการตรวจสอบรอบนี้ลงในประวัติการเฝ้าระวังประจำงวด และติดตามรอบถัดไปตามรอบเวลาปกติ',
      );
      break;
    }

    case 'BLOCKED_INVALID_DATA':
    default: {
      const rejText =
        ctx.rejectedRows !== undefined && ctx.totalRows !== undefined
          ? ` (ถูกปฏิเสธ ${ctx.rejectedRows.toLocaleString()}/${ctx.totalRows.toLocaleString()} แถว)`
          : '';
      steps.push(
        `ระงับการใช้ผลการตรวจสอบ: ข้อมูลไม่ผ่านเกณฑ์การตรวจสอบความถูกต้อง${rejText}`,
      );
      steps.push(
        'ตรวจสอบไฟล์ข้อมูลต้นทางและแก้ไขข้อผิดพลาดก่อนนำเข้าข้อมูลซ้ำด้วยตัวเลือก replace',
      );
      break;
    }
  }

  return {
    action,
    actionTitle,
    actionTone,
    nextSteps: steps,
    disclaimer: STRATEGY_DISCLAIMER,
  };
}

