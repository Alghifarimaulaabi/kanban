"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type DragEvent } from "react";
import { CloseIcon, PlusIcon } from "@/components/admin/admin-icons";
import { getInitials, type ProjectAccent } from "@/components/admin/types";
import { BrutalButton } from "@/components/login/brutal-button";
import { AlertIcon } from "@/components/login/icons";
import {
  buildWipLimitAlert,
  formatEstimatedHours,
  formatWorkedDuration,
  getTaskWorkedSeconds,
  isTaskDueDateOverdue,
  isTaskDurationOverdue,
  WIP_LIMITED_STATUSES,
} from "@/lib/task-time";
import {
  MemberFilterDropdown,
  type MemberFilterValue,
} from "./member-filter-dropdown";
import { ProjectCalendar } from "./project-calendar";
import { TaskModal } from "./task-modal";
import {
  KANBAN_COLUMNS,
  TASK_PRIORITY_LABELS,
  type KanbanMember,
  type KanbanTask,
  type TaskActivityItem,
  type TaskCommentItem,
  type TaskPriority,
  type TaskStatus,
} from "./types";

export type ProjectViewTab = "kanban" | "calendar";

interface KanbanBoardProps {
  project: {
    id: string;
    code: string;
    name: string;
    description: string;
    accent: ProjectAccent;
  };
  members: KanbanMember[];
  initialTasks: KanbanTask[];
  initialView?: ProjectViewTab;
  initialMemberFilter?: MemberFilterValue;
  currentUser: {
    id: string;
    name: string;
    email: string;
    role: "admin" | "member";
  };
}

const ACCENT_BG: Record<ProjectAccent, string> = {
  lime: "bg-[var(--tb-primary)]",
  coral: "bg-[var(--tb-secondary)]",
  violet: "bg-[var(--tb-accent)]",
};

const PRIORITY_STYLE: Record<TaskPriority, string> = {
  LOW: "bg-[var(--tb-bg)] text-[var(--tb-ink)]",
  MEDIUM: "bg-[var(--tb-amber)] text-[var(--tb-on-accent)]",
  HIGH: "bg-[var(--tb-secondary)] text-[var(--tb-on-accent)]",
  URGENT: "bg-[var(--tb-urgent-bg)] text-[var(--tb-urgent-ink)]",
};

function KanbanTabIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="square"
      aria-hidden="true"
      className={className}
    >
      <rect x="2.5" y="3" width="4" height="14" />
      <rect x="8" y="3" width="4" height="9" />
      <rect x="13.5" y="3" width="4" height="11.5" />
    </svg>
  );
}

function CalendarTabIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="square"
      aria-hidden="true"
      className={className}
    >
      <rect x="2.5" y="4" width="15" height="13.5" />
      <path d="M2.5 8.5H17.5M6.5 2V5M13.5 2V5" />
    </svg>
  );
}

function ClockIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
      className={className}
    >
      <circle cx="10" cy="10" r="7.5" />
      <path d="M10 5.5V10L13 12" />
    </svg>
  );
}

function toLocalDateIso(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function KanbanBoard({
  project,
  members,
  initialTasks,
  initialView = "kanban",
  initialMemberFilter = "ALL",
  currentUser,
}: KanbanBoardProps) {
  const router = useRouter();
  const [prevInitialTasks, setPrevInitialTasks] = useState(initialTasks);
  const [tasks, setTasks] = useState<KanbanTask[]>(initialTasks);
  const [activeView, setActiveView] = useState<ProjectViewTab>(initialView);
  const [memberFilter, setMemberFilter] =
    useState<MemberFilterValue>(initialMemberFilter);

  if (initialTasks !== prevInitialTasks) {
    setPrevInitialTasks(initialTasks);
    setTasks(initialTasks);
  }

  const filterMembers = useMemo(() => {
    const map = new Map<string, KanbanMember>();
    for (const member of members) {
      map.set(member.id, member);
    }
    for (const task of tasks) {
      if (task.assignee && !map.has(task.assignee.id)) {
        map.set(task.assignee.id, {
          id: task.assignee.id,
          name: task.assignee.name,
          email: task.assignee.email,
          role: "member",
        });
      }
    }
    return Array.from(map.values());
  }, [members, tasks]);

  const taskCounts = useMemo(() => {
    const byMember = new Map<string, number>();
    let unassigned = 0;

    for (const task of tasks) {
      if (!task.assigneeId) {
        unassigned += 1;
      } else {
        byMember.set(task.assigneeId, (byMember.get(task.assigneeId) ?? 0) + 1);
      }
    }

    return {
      total: tasks.length,
      unassigned,
      byMember,
    };
  }, [tasks]);

  const memberFilteredTasks = useMemo(() => {
    if (memberFilter === "ALL") return tasks;
    if (memberFilter === "UNASSIGNED") {
      return tasks.filter((task) => !task.assigneeId);
    }
    return tasks.filter((task) => task.assigneeId === memberFilter);
  }, [tasks, memberFilter]);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<KanbanTask | null>(null);
  const [defaultStatus, setDefaultStatus] = useState<TaskStatus>("BACKLOG");
  const [defaultDueDate, setDefaultDueDate] = useState<string>("");
  const [modalVersion, setModalVersion] = useState(0);

  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<TaskStatus | null>(null);
  const [boardAlert, setBoardAlert] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const hasActiveTimer = useMemo(
    () => tasks.some((task) => Boolean(task.workStartedAt)),
    [tasks],
  );

  useEffect(() => {
    if (!hasActiveTimer) return;
    const immediate = window.setTimeout(() => {
      setNowMs(Date.now());
    }, 0);
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearTimeout(immediate);
      window.clearInterval(timer);
    };
  }, [hasActiveTimer]);

  const todayIso = toLocalDateIso(nowMs);

  function findWipConflict(
    targetStatus: TaskStatus,
    excludeTaskId?: string,
  ): KanbanTask | null {
    if (!WIP_LIMITED_STATUSES.has(targetStatus)) return null;
    return (
      tasks.find(
        (task) => task.status === targetStatus && task.id !== excludeTaskId,
      ) ?? null
    );
  }

  function switchView(nextView: ProjectViewTab) {
    setActiveView(nextView);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("view", nextView);
      window.history.replaceState({}, "", url.toString());
    }
  }

  function handleMemberFilterChange(nextMember: MemberFilterValue) {
    setMemberFilter(nextMember);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (nextMember === "ALL") {
        url.searchParams.delete("member");
      } else {
        url.searchParams.set("member", nextMember);
      }
      window.history.replaceState({}, "", url.toString());
    }
  }

  function openCreateModal(status: TaskStatus = "BACKLOG", dueDate = "") {
    const conflict = findWipConflict(status);
    if (conflict) {
      setBoardAlert(buildWipLimitAlert(status, conflict.title));
      return;
    }

    setBoardAlert(null);
    setEditingTask(null);
    setDefaultStatus(status);
    setDefaultDueDate(dueDate);
    setModalVersion((prev) => prev + 1);
    setIsModalOpen(true);
  }

  function openEditModal(task: KanbanTask) {
    setBoardAlert(null);
    setEditingTask(task);
    setDefaultDueDate("");
    setModalVersion((prev) => prev + 1);
    setIsModalOpen(true);
  }

  function handleTaskCreated(created: KanbanTask) {
    setTasks((prev) => [created, ...prev]);
    router.refresh();
  }

  function handleTaskUpdated(updated: KanbanTask) {
    setTasks((prev) =>
      prev.map((task) => (task.id === updated.id ? updated : task)),
    );
    router.refresh();
  }

  function handleTaskDeleted(taskId: string) {
    setTasks((prev) => prev.filter((task) => task.id !== taskId));
    router.refresh();
  }

  function handleCommentAdded(
    taskId: string,
    comment: TaskCommentItem,
    activity?: TaskActivityItem,
  ) {
    setTasks((prev) =>
      prev.map((task) =>
        task.id === taskId
          ? {
              ...task,
              comments: [...task.comments, comment],
              activities: activity
                ? [activity, ...task.activities]
                : task.activities,
            }
          : task,
      ),
    );
  }

  function handleDragStart(event: DragEvent<HTMLDivElement>, taskId: string) {
    setDraggingTaskId(taskId);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", taskId);
  }

  function handleDragOver(event: DragEvent<HTMLElement>, status: TaskStatus) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dragOverColumn !== status) {
      setDragOverColumn(status);
    }
  }

  async function handleDrop(
    event: DragEvent<HTMLElement>,
    nextStatus: TaskStatus,
  ) {
    event.preventDefault();
    const taskId = event.dataTransfer.getData("text/plain") || draggingTaskId;
    setDraggingTaskId(null);
    setDragOverColumn(null);

    if (!taskId) return;
    const targetTask = tasks.find((t) => t.id === taskId);
    if (!targetTask || targetTask.status === nextStatus) return;

    const conflict = findWipConflict(nextStatus, taskId);
    if (conflict) {
      setBoardAlert(buildWipLimitAlert(nextStatus, conflict.title));
      return;
    }

    setBoardAlert(null);
    const previousTask = targetTask;

    const optimisticWorkedSeconds =
      targetTask.status === "IN_PROGRESS" && nextStatus !== "IN_PROGRESS"
        ? getTaskWorkedSeconds(targetTask, nowMs)
        : targetTask.workedSeconds;
    const optimisticWorkStartedAt =
      nextStatus === "IN_PROGRESS" ? targetTask.workStartedAt : null;

    setTasks((prev) =>
      prev.map((task) =>
        task.id === taskId
          ? {
              ...task,
              status: nextStatus,
              workStartedAt: optimisticWorkStartedAt,
              workedSeconds: optimisticWorkedSeconds,
            }
          : task,
      ),
    );

    const response = await fetch(
      `/api/projects/${project.id}/tasks/${taskId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      },
    );

    const data = (await response.json().catch(() => null)) as {
      task?: KanbanTask;
      error?: string;
    } | null;

    if (!response.ok) {
      setTasks((prev) =>
        prev.map((task) => (task.id === taskId ? previousTask : task)),
      );
      setBoardAlert(data?.error || "Gagal memindahkan task.");
      return;
    }

    if (data?.task) {
      setTasks((prev) =>
        prev.map((task) => (task.id === taskId ? data.task! : task)),
      );
    }

    router.refresh();
  }

  return (
    <div className="flex flex-1 flex-col">
      {/* Project Header + 2-Tab Switcher (Kanban | Calendar) */}
      <header className="sticky top-[63px] z-20 border-b-[3px] border-[var(--tb-ink)] bg-[var(--tb-surface)] lg:top-0">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:flex-nowrap">
          <div className="flex min-w-0 items-center gap-2.5">
            <Link
              href="/projects"
              className="tb-tactile-motion inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-[3px] border-2 border-[var(--tb-ink)] bg-[var(--tb-bg)] px-2.5 text-[12px] font-bold text-[var(--tb-ink)] shadow-[var(--tb-shadow-xs)] hover:bg-[var(--tb-primary)] hover:text-[var(--tb-on-accent)]"
            >
              <span>← Projects</span>
            </Link>

            <span
              className={[
                "shrink-0 rounded-[2px] border-2 border-[var(--tb-ink)] px-2 py-0.5 text-[11px] font-bold tracking-[0.07em] text-[var(--tb-on-accent)] shadow-[var(--tb-shadow-xs)]",
                ACCENT_BG[project.accent],
              ].join(" ")}
            >
              {project.code}
            </span>

            <h1 className="truncate text-[17px] font-bold text-[var(--tb-ink)] sm:text-[20px]">
              {project.name}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap sm:gap-2.5">
            {/* 2-Tab Switcher: Kanban & Calendar */}
            <div
              role="tablist"
              aria-label="Project view"
              className="inline-flex shrink-0 rounded-[3px] border-2 border-[var(--tb-ink)] bg-[var(--tb-bg)] p-0.5 shadow-[var(--tb-shadow-xs)]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeView === "kanban"}
                onClick={() => switchView("kanban")}
                className={[
                  "inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-[2px] px-3 text-[12px] font-bold uppercase tracking-[0.05em] transition-colors",
                  activeView === "kanban"
                    ? "border border-[var(--tb-ink)] bg-[var(--tb-primary)] text-[var(--tb-on-accent)]"
                    : "text-[var(--tb-ink)] hover:bg-[var(--tb-surface)]",
                ].join(" ")}
              >
                <KanbanTabIcon className="h-3.5 w-3.5" />
                <span>Kanban</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeView === "calendar"}
                onClick={() => switchView("calendar")}
                className={[
                  "inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-[2px] px-3 text-[12px] font-bold uppercase tracking-[0.05em] transition-colors",
                  activeView === "calendar"
                    ? "border border-[var(--tb-ink)] bg-[var(--tb-amber)] text-[var(--tb-on-accent)]"
                    : "text-[var(--tb-ink)] hover:bg-[var(--tb-surface)]",
                ].join(" ")}
              >
                <CalendarTabIcon className="h-3.5 w-3.5" />
                <span>Calendar</span>
              </button>
            </div>

            <BrutalButton
              type="button"
              variant="primary"
              onClick={() => openCreateModal("BACKLOG")}
              className="w-auto shrink-0 whitespace-nowrap !min-h-[40px] sm:!min-h-[40px] !px-3.5 !py-1.5 text-[12px]"
            >
              <PlusIcon className="h-4 w-4 shrink-0" />
              <span>CREATE TASK</span>
            </BrutalButton>
          </div>
        </div>
      </header>

      {/* Subheader bar: Description + Member Filter Dropdown & Team Avatars */}
      <div className="relative z-10 border-b-2 border-[var(--tb-ink)] bg-[var(--tb-surface)]/90">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
          <p className="text-[13px] font-medium text-[var(--tb-ink-muted)]">
            {project.description ||
              (activeView === "kanban"
                ? "Drag cards across columns or click any card to edit progress, QC notes, and Activity Log."
                : "View scheduled tasks by month, click any day to create a task, or click a task for details.")}
          </p>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="hidden -space-x-1.5 md:flex">
              {filterMembers.slice(0, 6).map((member) => {
                const isSelected = memberFilter === member.id;
                const isDimmed = memberFilter !== "ALL" && !isSelected;

                return (
                  <button
                    key={member.id}
                    type="button"
                    onClick={() =>
                      handleMemberFilterChange(isSelected ? "ALL" : member.id)
                    }
                    title={
                      isSelected
                        ? `Hapus filter ${member.name}`
                        : `Filter task: ${member.name} (${member.role})`
                    }
                    aria-pressed={isSelected}
                    className={[
                      "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[2px] border-2 border-[var(--tb-ink)] text-[10px] font-bold text-[var(--tb-on-accent)] transition-transform hover:z-10 hover:-translate-y-0.5 focus-visible:z-10 focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-1 focus-visible:outline-[var(--tb-ink)]",
                      member.role === "admin"
                        ? "bg-[var(--tb-secondary)]"
                        : "bg-[var(--tb-accent)]",
                      isSelected
                        ? "z-10 -translate-y-0.5 ring-2 ring-[var(--tb-primary)]"
                        : "",
                      isDimmed ? "opacity-45 hover:opacity-100" : "",
                    ].join(" ")}
                  >
                    {getInitials(member.name)}
                  </button>
                );
              })}
            </div>

            <MemberFilterDropdown
              members={filterMembers}
              selectedMemberId={memberFilter}
              onSelectMember={handleMemberFilterChange}
              taskCounts={taskCounts}
              currentUserId={currentUser.id}
            />

            <span className="text-[12px] font-bold tabular-nums text-[var(--tb-ink)]">
              {memberFilter === "ALL"
                ? `${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`
                : `${memberFilteredTasks.length} / ${tasks.length} tasks`}
            </span>
          </div>
        </div>
      </div>

      {/* WIP Limit Alert Banner */}
      {boardAlert ? (
        <div
          role="alert"
          aria-live="assertive"
          className="fixed top-20 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-[640px] -translate-x-1/2 items-start justify-between gap-3 rounded-[4px] border-[3px] border-[var(--tb-overdue-border)] bg-[var(--tb-overdue-bg)] px-4 py-3 text-[13px] font-bold text-[var(--tb-ink)] shadow-[var(--tb-shadow-md)]"
        >
          <div className="flex items-start gap-2.5">
            <AlertIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--tb-error)]" />
            <span className="leading-snug">{boardAlert}</span>
          </div>
          <button
            type="button"
            onClick={() => setBoardAlert(null)}
            aria-label="Tutup peringatan"
            className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[2px] border-2 border-[var(--tb-ink)] bg-[var(--tb-surface)] text-[var(--tb-ink)] hover:bg-[var(--tb-urgent-bg)] hover:text-[var(--tb-urgent-ink)]"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {/* Main Content: Kanban or Calendar */}
      {activeView === "calendar" ? (
        <ProjectCalendar
          tasks={memberFilteredTasks}
          onSelectTask={openEditModal}
          onCreateTaskForDate={(dateIso) => openCreateModal("TODO", dateIso)}
        />
      ) : (
        <main className="flex-1 overflow-x-auto px-4 py-4 sm:px-6">
          <div className="mx-auto grid min-w-[1240px] max-w-[1680px] grid-cols-6 items-start gap-3.5">
            {KANBAN_COLUMNS.map((column) => {
              const columnTasks = memberFilteredTasks.filter(
                (t) => t.status === column.id,
              );
              const totalColumnCount = tasks.filter(
                (t) => t.status === column.id,
              ).length;
              const isWipLimited = WIP_LIMITED_STATUSES.has(column.id);
              const isOver = dragOverColumn === column.id;
              const dropBlocked =
                isOver &&
                Boolean(findWipConflict(column.id, draggingTaskId ?? undefined));

              return (
                <section
                  key={column.id}
                  onDragOver={(e) => handleDragOver(e, column.id)}
                  onDragLeave={() => {
                    if (dragOverColumn === column.id) setDragOverColumn(null);
                  }}
                  onDrop={(e) => handleDrop(e, column.id)}
                  className={[
                    "flex min-h-[540px] flex-col rounded-[4px] border-[3px] border-[var(--tb-ink)] bg-[var(--tb-surface)]/95 shadow-[var(--tb-shadow-sm)] transition-colors",
                    dropBlocked
                      ? "ring-4 ring-[var(--tb-error)]"
                      : isOver
                        ? "ring-4 ring-[var(--tb-primary)]"
                        : "",
                  ].join(" ")}
                >
                  {/* Column Header */}
                  <div
                    className={[
                      "flex items-center justify-between gap-2 border-b-[3px] border-[var(--tb-ink)] px-3 py-2.5",
                      column.headerBg,
                      column.headerInk,
                    ].join(" ")}
                  >
                    <div className="flex items-center gap-2">
                      <h2 className="text-[14px] font-bold uppercase tracking-[0.04em]">
                        {column.label}
                      </h2>
                      <span
                        title={
                          isWipLimited
                            ? `Maksimal 1 task di ${column.label}`
                            : undefined
                        }
                        className="rounded-[2px] border-2 border-[var(--tb-ink)] bg-[var(--tb-surface)] px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-[var(--tb-ink)]"
                      >
                        {isWipLimited
                          ? `${totalColumnCount}/1`
                          : columnTasks.length}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => openCreateModal(column.id)}
                      aria-label={`Add task in ${column.label}`}
                      className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[2px] border-2 border-[var(--tb-ink)] bg-[var(--tb-surface)] text-[var(--tb-ink)] hover:bg-[var(--tb-primary)] hover:text-[var(--tb-on-accent)]"
                    >
                      <PlusIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Column Cards */}
                  <div className="flex-1 space-y-3 p-2.5">
                    {columnTasks.length === 0 ? (
                      <div className="rounded-[3px] border-2 border-dashed border-[var(--tb-ink)]/30 p-4 text-center text-[12px] font-medium text-[var(--tb-ink-muted)]">
                        Drop task di sini
                      </div>
                    ) : (
                      columnTasks.map((task) => {
                        const totalWorkedSeconds = getTaskWorkedSeconds(
                          task,
                          nowMs,
                        );
                        const durationOverdue = isTaskDurationOverdue(
                          task,
                          nowMs,
                        );
                        const dueDateOverdue = isTaskDueDateOverdue(
                          task,
                          todayIso,
                        );
                        const isOverdue = durationOverdue || dueDateOverdue;
                        const isRunning =
                          task.status === "IN_PROGRESS" &&
                          Boolean(task.workStartedAt);

                        return (
                          <div
                            key={task.id}
                            draggable
                            onDragStart={(e) => handleDragStart(e, task.id)}
                            onDragEnd={() => {
                              setDraggingTaskId(null);
                              setDragOverColumn(null);
                            }}
                            onClick={() => openEditModal(task)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                openEditModal(task);
                              }
                            }}
                            className={[
                              "tb-tactile-motion cursor-pointer rounded-[3px] p-3 transition-colors hover:-translate-x-0.5 hover:-translate-y-0.5 focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[var(--tb-ink)]",
                              isOverdue
                                ? "border-[3px] border-[var(--tb-overdue-border)] bg-[var(--tb-overdue-bg)] shadow-[3px_3px_0px_var(--tb-overdue-border)] hover:shadow-[5px_5px_0px_var(--tb-overdue-border)]"
                                : "border-2 border-[var(--tb-ink)] bg-[var(--tb-surface)] shadow-[var(--tb-shadow-xs)] hover:shadow-[var(--tb-shadow-sm)]",
                              draggingTaskId === task.id ? "opacity-50" : "",
                            ].join(" ")}
                          >
                            {/* Top row: Priority, Overdue & QC notes badge */}
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <div className="flex items-center gap-1">
                                <span
                                  className={[
                                    "rounded-[2px] border border-[var(--tb-ink)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.05em]",
                                    PRIORITY_STYLE[task.priority],
                                  ].join(" ")}
                                >
                                  {TASK_PRIORITY_LABELS[task.priority]}
                                </span>
                                {isOverdue ? (
                                  <span className="rounded-[2px] border border-[var(--tb-ink)] bg-[var(--tb-urgent-bg)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.05em] text-[var(--tb-urgent-ink)]">
                                    OVERDUE
                                  </span>
                                ) : null}
                              </div>

                              {task.comments.length > 0 ? (
                                <span className="rounded-[2px] border border-[var(--tb-ink)] bg-[var(--tb-secondary)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--tb-on-accent)]">
                                  QC: {task.comments.length}
                                </span>
                              ) : null}
                            </div>

                            {/* Title */}
                            <h3 className="mt-2 text-[14px] font-bold leading-snug text-[var(--tb-ink)]">
                              {task.title}
                            </h3>

                            {/* Work Time / Estimate Badge on Kanban Card */}
                            {task.estimatedHours !== null ||
                            totalWorkedSeconds > 0 ? (
                              <div
                                className={[
                                  "mt-2 flex items-center justify-between gap-1.5 rounded-[2px] border px-2 py-1 text-[11px] font-bold tabular-nums",
                                  durationOverdue
                                    ? "border-[var(--tb-ink)] bg-[var(--tb-urgent-bg)] text-[var(--tb-urgent-ink)]"
                                    : isRunning
                                      ? "border-[var(--tb-ink)] bg-[var(--tb-accent)]/30 text-[var(--tb-ink)]"
                                      : "border-[var(--tb-ink)] bg-[var(--tb-bg)] text-[var(--tb-ink)]",
                                ].join(" ")}
                              >
                                <span className="flex items-center gap-1">
                                  <ClockIcon className="h-3.5 w-3.5 shrink-0" />
                                  {task.estimatedHours !== null ? (
                                    isRunning || totalWorkedSeconds > 0 ? (
                                      <span>
                                        {formatWorkedDuration(
                                          totalWorkedSeconds,
                                          isRunning,
                                        )}{" "}
                                        /{" "}
                                        {formatEstimatedHours(
                                          task.estimatedHours,
                                        )}
                                      </span>
                                    ) : (
                                      <span>
                                        Est.{" "}
                                        {formatEstimatedHours(
                                          task.estimatedHours,
                                        )}
                                      </span>
                                    )
                                  ) : (
                                    <span>
                                      Waktu:{" "}
                                      {formatWorkedDuration(
                                        totalWorkedSeconds,
                                        isRunning,
                                      )}
                                    </span>
                                  )}
                                </span>

                                {durationOverdue &&
                                task.estimatedHours !== null ? (
                                  <span className="text-[10px] uppercase">
                                    +
                                    {formatWorkedDuration(
                                      totalWorkedSeconds -
                                        Math.round(task.estimatedHours * 3600),
                                    )}
                                  </span>
                                ) : isRunning ? (
                                  <span className="text-[9px] uppercase tracking-[0.06em]">
                                    LIVE
                                  </span>
                                ) : null}
                              </div>
                            ) : null}

                            {/* Progress Bar */}
                            <div className="mt-2.5">
                              <div className="mb-1 flex items-center justify-between text-[11px] font-bold tabular-nums text-[var(--tb-ink-muted)]">
                                <span>Progress</span>
                                <span>{task.progress}%</span>
                              </div>
                              <div className="h-2.5 w-full overflow-hidden rounded-[2px] border border-[var(--tb-ink)] bg-[var(--tb-bg)]">
                                <div
                                  className="h-full bg-[var(--tb-primary)]"
                                  style={{ width: `${task.progress}%` }}
                                />
                              </div>
                            </div>

                            {/* Footer: PIC + Due Date */}
                            <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--tb-ink)]/25 pt-2 text-[11px]">
                              {task.assignee ? (
                                <span className="flex min-w-0 items-center gap-1.5 font-bold text-[var(--tb-ink)]">
                                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border border-[var(--tb-ink)] bg-[var(--tb-accent)] text-[9px] font-bold text-[var(--tb-on-accent)]">
                                    {getInitials(task.assignee.name)}
                                  </span>
                                  <span className="truncate">
                                    {task.assignee.name}
                                  </span>
                                </span>
                              ) : (
                                <span className="font-medium text-[var(--tb-ink-muted)]">
                                  Unassigned
                                </span>
                              )}

                              {task.dueDate ? (
                                <span
                                  className={[
                                    "shrink-0 tabular-nums",
                                    dueDateOverdue
                                      ? "font-bold text-[var(--tb-error)]"
                                      : "font-semibold text-[var(--tb-ink-muted)]",
                                  ].join(" ")}
                                >
                                  Due {task.dueDate}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </main>
      )}

      {/* Create / Edit Task Popup Modal with Catatan QC + Activity Log Tabs */}
      {isModalOpen ? (
        <TaskModal
          key={`${editingTask?.id ?? "new"}-${modalVersion}`}
          isOpen={isModalOpen}
          onClose={() => {
            setIsModalOpen(false);
            setEditingTask(null);
            setDefaultDueDate("");
          }}
          projectId={project.id}
          members={members}
          tasks={tasks}
          currentUserName={currentUser.name}
          defaultStatus={defaultStatus}
          defaultDueDate={defaultDueDate}
          defaultAssigneeId={
            members.some((m) => m.id === memberFilter) ? memberFilter : ""
          }
          editingTask={editingTask}
          onTaskCreated={handleTaskCreated}
          onTaskUpdated={handleTaskUpdated}
          onTaskDeleted={handleTaskDeleted}
          onCommentAdded={handleCommentAdded}
        />
      ) : null}
    </div>
  );
}
