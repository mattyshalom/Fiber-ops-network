import { Prisma, SurveyStatus } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canReviewSurveys, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const surveyInclude = {
  asset: { select: { id: true, code: true, name: true, type: true, status: true } },
  createdBy: { select: { id: true, displayName: true, role: true } },
  assignedTo: { select: { id: true, displayName: true, role: true } },
  reviewedBy: { select: { id: true, displayName: true, role: true } },
} satisfies Prisma.AssetSurveyInclude;

const locationShape = {
  observedLatitude: z.number().min(-90).max(90).nullable().optional(),
  observedLongitude: z.number().min(-180).max(180).nullable().optional(),
  accuracyMeters: z.number().min(0).max(100_000).nullable().optional(),
};

const validLocation = (value: {
  observedLatitude?: number | null;
  observedLongitude?: number | null;
  accuracyMeters?: number | null;
}) => {
  const hasLatitude = value.observedLatitude !== undefined && value.observedLatitude !== null;
  const hasLongitude = value.observedLongitude !== undefined && value.observedLongitude !== null;
  const hasAccuracy = value.accuracyMeters !== undefined && value.accuracyMeters !== null;
  return hasLatitude === hasLongitude && (!hasAccuracy || hasLatitude);
};

const updateSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("START"), version: z.number().int().positive() }),
  z.object({
    action: z.literal("SAVE"),
    version: z.number().int().positive(),
    condition: z.enum(["GOOD", "MINOR_ISSUE", "MAJOR_ISSUE", "INACCESSIBLE", "NOT_FOUND"]).nullable().optional(),
    observations: z.string().trim().max(5000).nullable().optional(),
    ...locationShape,
  }).refine(validLocation, { message: "Latitude and longitude must be provided together; accuracy requires a location." }),
  z.object({
    action: z.literal("SUBMIT"),
    version: z.number().int().positive(),
    condition: z.enum(["GOOD", "MINOR_ISSUE", "MAJOR_ISSUE", "INACCESSIBLE", "NOT_FOUND"]).nullable().optional(),
    observations: z.string().trim().max(5000).nullable().optional(),
    ...locationShape,
  }).refine(validLocation, { message: "Latitude and longitude must be provided together; accuracy requires a location." }),
  z.object({ action: z.literal("VERIFY"), version: z.number().int().positive(), reviewNote: z.string().trim().max(2000).nullable().optional() }),
  z.object({ action: z.literal("NEEDS_ATTENTION"), version: z.number().int().positive(), reviewNote: z.string().trim().min(3).max(2000) }),
]);

type SurveyInclude = Prisma.AssetSurveyGetPayload<{ include: typeof surveyInclude }>;

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Survey ID is invalid." }, { status: 400 });
  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Survey update is invalid.", issues: parsed.error.issues }, { status: 400 });

  const result = await prisma.$transaction(async (tx) => {
    const survey = await tx.assetSurvey.findFirst({
      where: { id, organizationId: session.organizationId },
      include: surveyInclude,
    });
    if (!survey) return { kind: "NOT_FOUND" as const };
    if (survey.version !== parsed.data.version) return { kind: "CONFLICT" as const };

    const updateData: Prisma.AssetSurveyUncheckedUpdateManyInput = { version: { increment: 1 } };
    const changes: Record<string, { from: string | null; to: string | null }> = {};
    let action = "";
    let reviewSearchText = "";

    if (parsed.data.action === "START") {
      if (survey.assignedToId !== session.id) return { kind: "FORBIDDEN" as const };
      if (survey.status !== SurveyStatus.ASSIGNED) return { kind: "INVALID_TRANSITION" as const };
      updateData.status = SurveyStatus.IN_PROGRESS;
      action = "SURVEY_STARTED";
      changes.status = { from: survey.status, to: SurveyStatus.IN_PROGRESS };
    } else if (parsed.data.action === "SAVE" || parsed.data.action === "SUBMIT") {
      if (survey.assignedToId !== session.id) return { kind: "FORBIDDEN" as const };
      if (survey.status !== SurveyStatus.IN_PROGRESS && survey.status !== SurveyStatus.NEEDS_ATTENTION) {
        return { kind: "INVALID_TRANSITION" as const };
      }
      const data = parsed.data;
      const nextCondition = data.condition === undefined ? survey.condition : data.condition;
      const nextObservations = data.observations === undefined ? survey.observations : data.observations;
      const nextLatitude = data.observedLatitude === undefined ? survey.observedLatitude : data.observedLatitude;
      const nextLongitude = data.observedLongitude === undefined ? survey.observedLongitude : data.observedLongitude;
      const nextAccuracy = data.accuracyMeters === undefined ? survey.accuracyMeters : data.accuracyMeters;
      if (data.action === "SUBMIT" && !nextCondition) return { kind: "CONDITION_REQUIRED" as const };
      if (data.action === "SUBMIT" && nextCondition !== "GOOD" && !nextObservations?.trim()) {
        return { kind: "NOTES_REQUIRED" as const };
      }

      if (data.condition !== undefined && data.condition !== survey.condition) {
        updateData.condition = data.condition;
        changes.condition = { from: survey.condition, to: data.condition };
      }
      if (data.observations !== undefined && data.observations !== survey.observations) {
        updateData.observations = data.observations;
        changes.observations = { from: survey.observations, to: data.observations };
      }
      if (data.observedLatitude !== undefined && data.observedLatitude !== survey.observedLatitude) {
        updateData.observedLatitude = data.observedLatitude;
      }
      if (data.observedLongitude !== undefined && data.observedLongitude !== survey.observedLongitude) {
        updateData.observedLongitude = data.observedLongitude;
      }
      if (data.accuracyMeters !== undefined && data.accuracyMeters !== survey.accuracyMeters) {
        updateData.accuracyMeters = data.accuracyMeters;
      }
      if (nextLatitude !== survey.observedLatitude || nextLongitude !== survey.observedLongitude || nextAccuracy !== survey.accuracyMeters) {
        changes.location = {
          from: survey.observedLatitude === null || survey.observedLongitude === null
            ? null
            : `${survey.observedLatitude}, ${survey.observedLongitude}${survey.accuracyMeters === null ? "" : ` ±${survey.accuracyMeters}m`}`,
          to: nextLatitude === null || nextLongitude === null
            ? null
            : `${nextLatitude}, ${nextLongitude}${nextAccuracy === null ? "" : ` ±${nextAccuracy}m`}`,
        };
      }
      if (survey.status === SurveyStatus.NEEDS_ATTENTION) {
        updateData.status = SurveyStatus.IN_PROGRESS;
        changes.status = { from: survey.status, to: SurveyStatus.IN_PROGRESS };
      }

      if (data.action === "SUBMIT") {
        updateData.status = SurveyStatus.SUBMITTED;
        updateData.submittedAt = new Date();
        changes.status = { from: survey.status, to: SurveyStatus.SUBMITTED };
        action = "SURVEY_SUBMITTED";
      } else {
        action = "SURVEY_UPDATED";
      }
    } else {
      if (!canReviewSurveys(session.role)) return { kind: "REVIEW_FORBIDDEN" as const };
      if (survey.status !== SurveyStatus.SUBMITTED) return { kind: "INVALID_TRANSITION" as const };
      const nextStatus = parsed.data.action === "VERIFY" ? SurveyStatus.VERIFIED : SurveyStatus.NEEDS_ATTENTION;
      updateData.status = nextStatus;
      updateData.reviewedById = session.id;
      updateData.reviewedAt = new Date();
      changes.status = { from: survey.status, to: nextStatus };
      if (parsed.data.action === "NEEDS_ATTENTION" || parsed.data.reviewNote !== undefined) {
        const reviewNote = parsed.data.reviewNote ?? null;
        updateData.reviewNote = reviewNote;
        changes.reviewNote = { from: survey.reviewNote, to: reviewNote };
        reviewSearchText = reviewNote ?? "";
      }
      action = parsed.data.action === "VERIFY" ? "SURVEY_VERIFIED" : "SURVEY_NEEDS_ATTENTION";
    }

    if (Object.keys(changes).length === 0) {
      return { kind: "UPDATED" as const, survey };
    }
    const update = await tx.assetSurvey.updateMany({
      where: { id, organizationId: session.organizationId, version: parsed.data.version, status: survey.status },
      data: updateData,
    });
    if (update.count !== 1) return { kind: "CONFLICT" as const };

    const updated = await tx.assetSurvey.findFirst({
      where: { id, organizationId: session.organizationId },
      include: surveyInclude,
    });
    if (!updated) return { kind: "NOT_FOUND" as const };
    const label = `${updated.asset.code} · ${updated.title}`;
    const searchText = [
      label,
      updated.asset.name,
      updated.assignedTo?.displayName ?? "",
      updated.condition ?? "",
      updated.observations ?? "",
      reviewSearchText,
    ].filter(Boolean).join(" ");
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action,
        entityType: "AssetSurvey",
        entityId: updated.id,
        details: { label, searchText, changes },
      },
    });
    return { kind: "UPDATED" as const, survey: updated };
  });

  if (result.kind === "NOT_FOUND") return NextResponse.json({ error: "Survey not found in this organization." }, { status: 404 });
  if (result.kind === "FORBIDDEN") return NextResponse.json({ error: "Only the assigned user can update field observations." }, { status: 403 });
  if (result.kind === "REVIEW_FORBIDDEN") return NextResponse.json({ error: "Your role cannot review surveys." }, { status: 403 });
  if (result.kind === "CONFLICT") return NextResponse.json({ error: "This survey changed since it was loaded. Refresh and try again." }, { status: 409 });
  if (result.kind === "INVALID_TRANSITION") return NextResponse.json({ error: "This survey cannot be changed from its current status." }, { status: 409 });
  if (result.kind === "CONDITION_REQUIRED") return NextResponse.json({ error: "Choose an asset condition before submitting." }, { status: 400 });
  if (result.kind === "NOTES_REQUIRED") return NextResponse.json({ error: "Add observations for any condition other than good before submitting." }, { status: 400 });
  return NextResponse.json(result.survey satisfies SurveyInclude);
}
