import { NextRequest, NextResponse } from "next/server";
import type { TaskPriority, TaskStatus } from "@/app/generated/prisma/client";
import { auth } from "@/lib/auth";
import { revalidateTaskViews } from "@/lib/my-tasks";
import { prisma } from "@/lib/prisma";
import {
  canAccessProject,
  formatDateInput,
  parseOptionalDate,
  serializeKanbanTask,
} from "@/lib/project-access";
import {
  buildWipLimitAlert,
  formatEstimatedHours,
  parseEstimatedHoursInput,
  WIP_LIMITED_STATUSES,
} from "@/lib/task-time";

const VALID_STATUSES = new Set<TaskStatus>([
  "BACKLOG",
  "TODO",
  "REVISION",
  "IN_PROGRESS",
  "IN_REVIEW",
  "DONE",
]);

const VALID_PRIORITIES = new Set<TaskPriority>([
  "LOW",
  "MEDIUM",
  "HIGH",
  "URGENT",
]);

const STATUS_LABELS: Record<TaskStatus, string> = {
  BACKLOG: "Backlog",
  TODO: "To Do",
  REVISION: "Revision",
  IN_PROGRESS: "In Progress",
  IN_REVIEW: "In Review",
  DONE: "Done",
};

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  LOW: "Low",
  MEDIUM: "Medium",
  HIGH: "High",
  URGENT: "Urgent",
};

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ projectId: string; taskId: string }> },
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { projectId, taskId } = await context.params;
  const allowed = await canAccessProject(
    projectId,
    session.user.id,
    session.user.role,
  );
  if (!allowed) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as {
    title?: string;
    description?: string;
    status?: TaskStatus;
    priority?: TaskPriority;
    assigneeId?: string | null;
    startDate?: string | null;
    dueDate?: string | null;
    progress?: number;
    estimatedHours?: number | string | null;
  } | null;

  const data: {
    title?: string;
    description?: string | null;
    status?: TaskStatus;
    priority?: TaskPriority;
    assigneeId?: string | null;
    startDate?: Date | null;
    dueDate?: Date | null;
    progress?: number;
    estimatedHours?: number | null;
    workStartedAt?: Date | null;
    workedSeconds?: number;
  } = {};

  if (typeof body?.title === "string") {
    const trimmed = body.title.trim();
    if (!trimmed) {
      return NextResponse.json(
        { error: "Task name cannot be empty." },
        { status: 400 },
      );
    }
    data.title = trimmed;
  }

  if (typeof body?.description === "string") {
    data.description = body.description.trim() || null;
  }

  if (body?.status && VALID_STATUSES.has(body.status)) {
    data.status = body.status;
  }

  if (body?.priority && VALID_PRIORITIES.has(body.priority)) {
    data.priority = body.priority;
  }

  if (body && "assigneeId" in body) {
    data.assigneeId =
      typeof body.assigneeId === "string" && body.assigneeId.trim()
        ? body.assigneeId.trim()
        : null;
  }

  if (body && "startDate" in body) {
    data.startDate = parseOptionalDate(body.startDate);
  }

  if (body && "dueDate" in body) {
    data.dueDate = parseOptionalDate(body.dueDate);
  }

  if (typeof body?.progress === "number" && Number.isFinite(body.progress)) {
    data.progress = Math.max(0, Math.min(100, Math.round(body.progress)));
  }

  if (body && "estimatedHours" in body) {
    const parsedEstimate = parseEstimatedHoursInput(body.estimatedHours);
    if (!parsedEstimate.valid) {
      return NextResponse.json(
        { error: "Estimasi waktu pengerjaan harus berupa angka lebih dari 0 jam." },
        { status: 400 },
      );
    }
    data.estimatedHours = parsedEstimate.value;
  }

  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.task.findFirst({
      where: { id: taskId, projectId },
      include: {
        assignee: { select: { id: true, name: true } },
      },
    });
    if (!existing) {
      return { kind: "notFound" as const };
    }

    if (
      data.status &&
      WIP_LIMITED_STATUSES.has(data.status) &&
      data.status !== existing.status
    ) {
      const existingWip = await tx.task.findFirst({
        where: {
          projectId,
          status: data.status,
          id: { not: taskId },
        },
        select: { id: true, title: true },
      });
      if (existingWip) {
        return {
          kind: "conflict" as const,
          conflict: { status: data.status, title: existingWip.title },
        };
      }
    }

    const nextStatus = data.status ?? existing.status;
    const now = new Date();
    if (existing.status !== "IN_PROGRESS" && nextStatus === "IN_PROGRESS") {
      data.workStartedAt = now;
    } else if (existing.status === "IN_PROGRESS" && nextStatus !== "IN_PROGRESS") {
      const extraSeconds = existing.workStartedAt
        ? Math.max(
            0,
            Math.floor((now.getTime() - existing.workStartedAt.getTime()) / 1000),
          )
        : 0;
      data.workedSeconds = existing.workedSeconds + extraSeconds;
      data.workStartedAt = null;
    }

    const activityEntries: {
      action: string;
      summary: string;
      actorId: string;
    }[] = [];

    if (data.status && data.status !== existing.status) {
      activityEntries.push({
        action: "STATUS_CHANGED",
        summary: `Memindahkan status dari ${STATUS_LABELS[existing.status]} → ${STATUS_LABELS[data.status]}`,
        actorId: session.user.id,
      });
    }

    if (data.priority && data.priority !== existing.priority) {
      activityEntries.push({
        action: "PRIORITY_CHANGED",
        summary: `Mengubah prioritas dari ${PRIORITY_LABELS[existing.priority]} → ${PRIORITY_LABELS[data.priority]}`,
        actorId: session.user.id,
      });
    }

    if ("assigneeId" in data && data.assigneeId !== existing.assigneeId) {
      const nextAssignee = data.assigneeId
        ? await tx.user.findUnique({
            where: { id: data.assigneeId },
            select: { name: true },
          })
        : null;
      const fromName = existing.assignee?.name ?? "Unassigned";
      const toName = nextAssignee?.name ?? "Unassigned";
      activityEntries.push({
        action: "ASSIGNEE_CHANGED",
        summary: `Mengubah assignee dari ${fromName} → ${toName}`,
        actorId: session.user.id,
      });
    }

    if (
      typeof data.progress === "number" &&
      data.progress !== existing.progress
    ) {
      activityEntries.push({
        action: "PROGRESS_UPDATED",
        summary: `Memperbarui progress dari ${existing.progress}% → ${data.progress}%`,
        actorId: session.user.id,
      });
    }

    const prevStart = formatDateInput(existing.startDate);
    const prevDue = formatDateInput(existing.dueDate);
    const nextStart =
      "startDate" in data ? formatDateInput(data.startDate ?? null) : prevStart;
    const nextDue =
      "dueDate" in data ? formatDateInput(data.dueDate ?? null) : prevDue;

    if (nextStart !== prevStart || nextDue !== prevDue) {
      const parts: string[] = [];
      if (nextStart !== prevStart) {
        parts.push(`Start: ${prevStart || "-"} → ${nextStart || "-"}`);
      }
      if (nextDue !== prevDue) {
        parts.push(`Due: ${prevDue || "-"} → ${nextDue || "-"}`);
      }
      activityEntries.push({
        action: "SCHEDULE_UPDATED",
        summary: `Memperbarui jadwal (${parts.join(", ")})`,
        actorId: session.user.id,
      });
    }

    if (
      "estimatedHours" in data &&
      (data.estimatedHours ?? null) !== (existing.estimatedHours ?? null)
    ) {
      const prevEst = existing.estimatedHours
        ? formatEstimatedHours(existing.estimatedHours)
        : "-";
      const nextEst = data.estimatedHours
        ? formatEstimatedHours(data.estimatedHours)
        : "-";
      activityEntries.push({
        action: "SCHEDULE_UPDATED",
        summary: `Mengubah estimasi waktu (${prevEst} → ${nextEst})`,
        actorId: session.user.id,
      });
    }

    const titleChanged =
      typeof data.title === "string" && data.title !== existing.title;
    const descChanged =
      "description" in data &&
      (data.description ?? null) !== (existing.description ?? null);

    if (titleChanged || descChanged) {
      activityEntries.push({
        action: "DETAILS_UPDATED",
        summary:
          titleChanged && descChanged
            ? "Memperbarui judul & deskripsi task"
            : titleChanged
              ? `Mengubah judul task menjadi "${data.title}"`
              : "Memperbarui deskripsi task",
        actorId: session.user.id,
      });
    }

    const task = await tx.task.update({
      where: { id: taskId },
      data: {
        ...data,
        activities:
          activityEntries.length > 0
            ? {
                create: activityEntries,
              }
            : undefined,
      },
      include: {
        assignee: { select: { id: true, name: true, email: true } },
        comments: {
          orderBy: { createdAt: "asc" },
          include: {
            author: { select: { id: true, name: true, email: true } },
          },
        },
        activities: {
          orderBy: { createdAt: "desc" },
          include: {
            actor: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });

    return { kind: "ok" as const, task };
  });

  if (result.kind === "notFound") {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  if (result.kind === "conflict") {
    return NextResponse.json(
      {
        error: buildWipLimitAlert(
          result.conflict.status,
          result.conflict.title,
        ),
      },
      { status: 409 },
    );
  }

  revalidateTaskViews(projectId);

  return NextResponse.json({
    task: serializeKanbanTask(result.task),
  });
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ projectId: string; taskId: string }> },
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { projectId, taskId } = await context.params;
  const allowed = await canAccessProject(
    projectId,
    session.user.id,
    session.user.role,
  );
  if (!allowed) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const existing = await prisma.task.findFirst({
    where: { id: taskId, projectId },
    select: { id: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  await prisma.task.delete({ where: { id: taskId } });
  revalidateTaskViews(projectId);

  return NextResponse.json({ ok: true });
}
