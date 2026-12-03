import type { TaskPriority, TaskStatus } from "@/app/generated/prisma/client";
import type { KanbanTask } from "@/components/kanban/types";
import { prisma } from "@/lib/prisma";

export function formatShortDate(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export function formatDateInput(date: Date | null | undefined): string {
  if (!date) return "";
  return date.toISOString().slice(0, 10);
}

export function parseOptionalDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(`${value.trim()}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export interface SerializableTaskRecord {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  progress: number;
  estimatedHours: number | null;
  workStartedAt: Date | null;
  workedSeconds: number;
  startDate: Date | null;
  dueDate: Date | null;
  assigneeId: string | null;
  assignee: { id: string; name: string; email: string } | null;
  comments: {
    id: string;
    content: string;
    roleTag: string;
    createdAt: Date;
    author: { id: string; name: string; email: string };
  }[];
  activities: {
    id: string;
    action: string;
    summary: string;
    createdAt: Date;
    actor: { id: string; name: string; email: string };
  }[];
}

export function serializeKanbanTask(task: SerializableTaskRecord): KanbanTask {
  return {
    id: task.id,
    title: task.title,
    description: task.description ?? "",
    status: task.status,
    priority: task.priority,
    progress: task.progress,
    estimatedHours: task.estimatedHours ?? null,
    workStartedAt: task.workStartedAt ? task.workStartedAt.toISOString() : null,
    workedSeconds: task.workedSeconds ?? 0,
    startDate: formatDateInput(task.startDate),
    dueDate: formatDateInput(task.dueDate),
    assigneeId: task.assigneeId,
    assignee: task.assignee,
    comments: task.comments.map((c) => ({
      id: c.id,
      content: c.content,
      roleTag: c.roleTag === "PIC" ? "PIC" : "QC",
      createdAt: c.createdAt.toISOString(),
      author: c.author,
    })),
    activities: task.activities.map((a) => ({
      id: a.id,
      action: a.action,
      summary: a.summary,
      createdAt: a.createdAt.toISOString(),
      actor: a.actor,
    })),
  };
}

export async function canAccessProject(
  projectId: string,
  userId: string,
  role?: string | null,
): Promise<boolean> {
  if (role === "admin") {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true },
    });
    return Boolean(project);
  }

  const membership = await prisma.projectMember.findUnique({
    where: {
      projectId_userId: {
        projectId,
        userId,
      },
    },
    select: { id: true },
  });

  return Boolean(membership);
}
