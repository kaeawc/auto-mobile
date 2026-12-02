import { isDeepStrictEqual } from "node:util";
import { stringifyToolResponse } from "../../utils/toolUtils";
import { isRecord } from "../pipeline/isRecord";

function entries(block: Record<string, unknown>, key: "tasks" | "activities"): unknown[] {
  const value = block[key];
  return Array.isArray(value) ? value : [];
}

function taskIdOf(entry: unknown, key: "tasks" | "activities"): unknown {
  return isRecord(entry) ? entry[key === "tasks" ? "id" : "taskId"] : undefined;
}

function taskOrder(block: Record<string, unknown>): unknown[] {
  return entries(block, "tasks").map((task) => taskIdOf(task, "tasks"));
}

/** The block's tasks and activities split by whether they belong to `taskId`, in wire form. */
function splitByTask(block: Record<string, unknown>, taskId: number) {
  const wire = JSON.parse(stringifyToolResponse(block)) as Record<string, unknown>;
  const part = (key: "tasks" | "activities", current: boolean) =>
    entries(wire, key).filter((entry) => (taskIdOf(entry, key) === taskId) === current);
  return {
    currentTasks: part("tasks", true),
    currentActivities: part("activities", true),
    others: [part("tasks", false), part("activities", false)],
  };
}

/**
 * A changed `backStack` whose other tasks are the ones the client already holds,
 * reduced to the current task (#19468): moving between screens of one app used to
 * resend every task on the device, the launcher and apps left earlier included.
 * `otherTasksUnchanged: true` marks the reduction. `undefined` when the block
 * cannot be reduced (no current task, a partial capture, other tasks changed, or
 * the task order changed).
 */
export function reduceBackStackToCurrentTask(
  block: unknown,
  previous: unknown,
): Record<string, unknown> | undefined {
  if (!isRecord(block) || !isRecord(previous) || block.partial === true) {
    return undefined;
  }
  const taskId = block.currentTaskId;
  if (typeof taskId !== "number") {
    return undefined;
  }
  const next = splitByTask(block, taskId);
  const before = splitByTask(previous, taskId);
  const othersCount = next.others[0].length + next.others[1].length;
  // Task order is recency order: a switch to another existing task reorders them.
  const sameOrder = isDeepStrictEqual(taskOrder(block), taskOrder(previous));
  if (othersCount === 0 || !sameOrder || !isDeepStrictEqual(next.others, before.others)) {
    return undefined;
  }
  return {
    ...block,
    tasks: next.currentTasks,
    activities: next.currentActivities,
    otherTasksUnchanged: true,
  };
}

/** Whether a delivered `backStack` is a {@link reduceBackStackToCurrentTask} reduction. */
export function isReducedBackStack(block: unknown): boolean {
  return isRecord(block) && block.otherTasksUnchanged === true;
}
