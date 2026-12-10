/**
 * POST /api/registry/models/[modelId]/prepare-draft-baseline
 *
 * Prepares a new DRAFT baseline version from a historical monitoring run.
 * Invariants:
 * 1. Requires author and reason (server-side validation returns HTTP 400 if missing/empty).
 * 2. Strictly creates status = 'DRAFT' — NEVER activates or modifies the ACTIVE baseline.
 * 3. Records audit log with author and rationale.
 * 4. Built-in models (e.g. ascore_v1) are protected and return HTTP 403.
 */
import { NextResponse } from 'next/server';
import {
  getActiveBaseline,
  getMonitoringRunDetail,
  getStoredVersions,
  createDraftBaselineVersion,
  isBuiltInModelId,
  BuiltInProtectedError,
  RegistryError,
} from '../../../../../../lib/storage/repositories';
import type { BaselineVersion } from '../../../../../../lib/types';

export const dynamic = 'force-dynamic';

function calculateNextDraftVersion(currentVersion: string, existingVersions: BaselineVersion[]): string {
  const parts = currentVersion.split('.').map(p => parseInt(p, 10));
  let major = !isNaN(parts[0]) ? parts[0] : 1;
  let minor = !isNaN(parts[1]) ? parts[1] : 0;
  let patch = !isNaN(parts[2]) ? parts[2] : 0;

  // Try bumping minor version first (e.g. 1.0.0 -> 1.1.0)
  let candidate = `${major}.${minor + 1}.0`;
  const existingSet = new Set(existingVersions.map(v => v.version));

  if (!existingSet.has(candidate)) {
    return candidate;
  }

  // If candidate already exists, bump patch until unique
  patch = 1;
  while (existingSet.has(`${major}.${minor + 1}.${patch}`)) {
    patch++;
  }
  return `${major}.${minor + 1}.${patch}`;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ modelId: string }> | { modelId: string } },
) {
  try {
    const resolved = await Promise.resolve(context.params);
    const modelId = decodeURIComponent(resolved.modelId || '');

    if (!modelId) {
      return NextResponse.json({ error: 'ไม่พบรหัสโมเดล' }, { status: 400 });
    }

    if (isBuiltInModelId(modelId)) {
      return NextResponse.json(
        { error: `ไม่สามารถสร้างร่าง baseline บนโมเดลมาตรฐาน (Built-in) "${modelId}" ได้` },
        { status: 403 },
      );
    }

    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      return NextResponse.json(
        { error: 'รูปแบบข้อมูลคำขอไม่ถูกต้อง กรุณาส่ง JSON body' },
        { status: 400 },
      );
    }

    const runId = typeof body?.runId === 'string' ? body.runId.trim() : '';
    const author = typeof body?.author === 'string' ? body.author.trim() : '';
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';

    // Requirement 4: Server-side validation of author and reason
    if (!author || !reason) {
      return NextResponse.json(
        { error: 'ต้องระบุชื่อผู้ดำเนินการและเหตุผลในการเตรียม baseline ใหม่ (Required)' },
        { status: 400 },
      );
    }

    if (!runId) {
      return NextResponse.json(
        { error: 'ต้องระบุ runId ของรอบการตรวจสอบที่ต้องการใช้เตรียม baseline ใหม่' },
        { status: 400 },
      );
    }

    // Load run details
    const { run } = await getMonitoringRunDetail(modelId, runId);
    if (!run) {
      return NextResponse.json(
        { error: `ไม่พบข้อมูลรอบการตรวจสอบรหัส "${runId}"` },
        { status: 404 },
      );
    }

    // Load active baseline to branch configuration from
    const activeBaseline = await getActiveBaseline(modelId);
    if (!activeBaseline) {
      return NextResponse.json(
        { error: `ไม่พบ Baseline เวอร์ชัน ACTIVE ของโมเดล "${modelId}"` },
        { status: 404 },
      );
    }

    const storedVersions = await getStoredVersions(modelId);
    const draftVersion = calculateNextDraftVersion(activeBaseline.version, storedVersions);

    // Prepare draft baseline version (status is strictly DRAFT, NEVER ACTIVE)
    const draftPayload: Partial<BaselineVersion> = {
      modelId,
      version: draftVersion,
      name: `${activeBaseline.name} (Draft from ${run.fileName})`,
      description: `ร่าง Baseline เตรียมจากรอบ ${run.fileName} (${run.period || 'ไม่ระบุงวด'}) โดย ${author}: ${reason}`,
      mode: activeBaseline.mode,
      columns: activeBaseline.columns,
      scoring: activeBaseline.scoring,
      modelTable: activeBaseline.modelTable,
      thresholds: run.thresholdsSnapshot || activeBaseline.thresholds,
      featureRegistry: activeBaseline.featureRegistry,
      referenceDatasetId: activeBaseline.referenceDatasetId,
      createdBy: author,
    };

    const createdDraft = await createDraftBaselineVersion(modelId, draftPayload, {
      by: author,
      note: `สร้างร่างจากรอบ ${runId}: ${reason}`,
    });

    // Invariant check: Ensure the active baseline was NOT changed
    const activeAfter = await getActiveBaseline(modelId);
    if (activeAfter?.version !== activeBaseline.version) {
      throw new Error('Critical: Active baseline was unexpectedly altered during draft creation');
    }

    return NextResponse.json(
      {
        success: true,
        draftVersion: createdDraft.version,
        status: createdDraft.status,
        activeVersion: activeAfter.version,
        message: `สร้างร่าง Baseline เวอร์ชัน ${createdDraft.version} สำเร็จเรียบร้อย (สถานะ: DRAFT)`,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof BuiltInProtectedError) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    if (error instanceof RegistryError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

