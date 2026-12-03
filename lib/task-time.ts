import type { TaskStatus } from "@/components/kanban/types";

export const WIP_LIMITED_STATUSES: ReadonlySet<TaskStatus> = new Set([
  "IN_PROGRESS",
  "IN_REVIEW",
]);

const WIP_STATUS_LABELS: Record<"IN_PROGRESS" | "IN_REVIEW", string> = {
  IN_PROGRESS: "In Progress",
  IN_REVIEW: "In Review",
};

/**
 * Returns a consistent Indonesian alert message when a WIP-limited column
 * (In Progress or In Review) already contains another task.
 */
export function buildWipLimitAlert(
  status: TaskStatus,
  existingTaskTitle?: string,
): string {
  const label =
    status === "IN_PROGRESS" || status === "IN_REVIEW"
      ? WIP_STATUS_LABELS[status]
      : status;
  const titleHint = existingTaskTitle ? ` ("${existingTaskTitle}")` : "";
  return `Tidak bisa memasukkan lebih dari 1 task ke ${label}. Masih ada task yang ${label}${titleHint}.`;
}

/**
 * Formats an estimated-hours number into a concise Indonesian label (e.g. "2 jam", "1.5 jam").
 */
export function formatEstimatedHours(hours: number): string {
  const rounded = Math.round(hours * 100) / 100;
  return `${Number.isInteger(rounded) ? rounded : rounded} jam`;
}

/**
 * Formats elapsed duration in seconds into a readable Indonesian string.
 * When `showSeconds` is true (active timer), includes seconds for live ticking.
 */
export function formatWorkedDuration(
  totalSeconds: number,
  showSeconds = false,
): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  if (showSeconds) {
    if (hours > 0) {
      return `${hours}j ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}d`;
    }
    return `${minutes}m ${String(seconds).padStart(2, "0")}d`;
  }

  if (hours > 0 && minutes > 0) return `${hours}j ${minutes}m`;
  if (hours > 0) return `${hours}j`;
  if (minutes > 0) return `${minutes}m`;
  if (safe > 0) return `${seconds}d`;
  return "0m";
}

/**
 * Computes total worked seconds including the currently running IN_PROGRESS session.
 */
export function getTaskWorkedSeconds(
  task: { workedSeconds: number; workStartedAt: string | null },
  nowMs: number,
): number {
  const base = Math.max(0, task.workedSeconds || 0);
  if (!task.workStartedAt) return base;
  const startedMs = new Date(task.workStartedAt).getTime();
  if (Number.isNaN(startedMs)) return base;
  return base + Math.max(0, Math.floor((nowMs - startedMs) / 1000));
}

export function isTaskDurationOverdue(
  task: {
    status: TaskStatus;
    estimatedHours: number | null;
    workedSeconds: number;
    workStartedAt: string | null;
  },
  nowMs: number,
): boolean {
  if (task.status === "DONE") return false;
  if (!task.estimatedHours || task.estimatedHours <= 0) return false;
  const limitSeconds = Math.round(task.estimatedHours * 3600);
  return getTaskWorkedSeconds(task, nowMs) > limitSeconds;
}

export function isTaskDueDateOverdue(
  task: { status: TaskStatus; dueDate: string },
  todayIso: string,
): boolean {
  return Boolean(task.dueDate && task.dueDate < todayIso && task.status !== "DONE");
}

export function parseEstimatedHoursInput(value: unknown): {
  valid: boolean;
  value: number | null;
} {
  if (value === null || value === undefined || value === "") {
    return { valid: true, value: null };
  }
  const num = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(num) || num <= 0) {
    return { valid: false, value: null };
  }
  return { valid: true, value: Math.round(num * 100) / 100 };
}
