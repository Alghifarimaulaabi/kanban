import { NextRequest, NextResponse } from "next/server";
import type { TaskPriority, TaskStatus } from "@/app/generated/prisma/client";
import { auth } from "@/lib/auth";
import { revalidateTaskViews } from "@/lib/my-tasks";
import { prisma } from "@/lib/prisma";
import {
  canAccessProject,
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

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { projectId } = await context.params;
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
    startDate?: string;
    dueDate?: string;
    progress?: number;
    estimatedHours?: number | string | null;
    initialNotes?: { content?: string; roleTag?: string }[];
  } | null;

  const title = body?.title?.trim() ?? "";
  if (!title) {
    return NextResponse.json(
      { error: "Task name is required." },
      { status: 400 },
    );
  }

  const parsedEstimate = parseEstimatedHoursInput(body?.estimatedHours);
  if (!parsedEstimate.valid) {
    return NextResponse.json(
      { error: "Estimasi waktu pengerjaan harus berupa angka lebih dari 0 jam." },
      { status: 400 },
    );
  }

  const status: TaskStatus =
    body?.status && VALID_STATUSES.has(body.status) ? body.status : "BACKLOG";
  const priority: TaskPriority =
    body?.priority && VALID_PRIORITIES.has(body.priority)
      ? body.priority
      : "MEDIUM";
  const rawProgress = Number(body?.progress ?? 0);
  const progress = Number.isFinite(rawProgress)
    ? Math.max(0, Math.min(100, Math.round(rawProgress)))
    : 0;

  const assigneeId =
    typeof body?.assigneeId === "string" && body.assigneeId.trim()
      ? body.assigneeId.trim()
      : null;

  const initialNotes = Array.isArray(body?.initialNotes)
    ? body.initialNotes
        .map((n) => ({
          content: typeof n?.content === "string" ? n.content.trim() : "",
          roleTag: n?.roleTag === "PIC" ? "PIC" : "QC",
        }))
        .filter((n) => n.content.length > 0)
    : [];

  const estimateSuffix =
    parsedEstimate.value !== null
      ? ` (Estimasi: ${formatEstimatedHours(parsedEstimate.value)})`
      : "";

  const initialActivities = [
    {
      action: "TASK_CREATED",
      summary: `Membuat task di kolom ${STATUS_LABELS[status]}${estimateSuffix}`,
      actorId: session.user.id,
    },
    ...initialNotes.map((note) => ({
      action: "COMMENT_ADDED",
      summary: `Menambahkan Catatan ${note.roleTag}: "${note.content.length > 80 ? `${note.content.slice(0, 80)}...` : note.content}"`,
      actorId: session.user.id,
    })),
  ];

  const result = await prisma.$transaction(async (tx) => {
    if (WIP_LIMITED_STATUSES.has(status)) {
      const existingWip = await tx.task.findFirst({
        where: { projectId, status },
        select: { id: true, title: true },
      });
      if (existingWip) {
        return { kind: "conflict" as const, conflict: existingWip };
      }
    }

    const task = await tx.task.create({
      data: {
        projectId,
        createdById: session.user.id,
        title,
        description: body?.description?.trim() || null,
        status,
        priority,
        progress,
        estimatedHours: parsedEstimate.value,
        workStartedAt: status === "IN_PROGRESS" ? new Date() : null,
        workedSeconds: 0,
        startDate: parseOptionalDate(body?.startDate),
        dueDate: parseOptionalDate(body?.dueDate),
        assigneeId,
        comments:
          initialNotes.length > 0
            ? {
                create: initialNotes.map((note) => ({
                  content: note.content,
                  roleTag: note.roleTag,
                  authorId: session.user.id,
                })),
              }
            : undefined,
        activities: {
          create: initialActivities,
        },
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

  if (result.kind === "conflict") {
    return NextResponse.json(
      { error: buildWipLimitAlert(status, result.conflict.title) },
      { status: 409 },
    );
  }

  revalidateTaskViews(projectId);

  return NextResponse.json(
    { task: serializeKanbanTask(result.task) },
    { status: 201 },
  );
}
