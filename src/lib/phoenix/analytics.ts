import { SOS_STATUSES, SOS_STATUS_TONE, labelize } from "@/lib/phoenix/constants";
import type { Incident, SosAlert } from "@/lib/phoenix/constants";

export const DAYS = 14;

export const TONE_COLOR: Record<(typeof SOS_STATUS_TONE)[keyof typeof SOS_STATUS_TONE], string> = {
  emergency: "var(--emergency)",
  warning: "var(--warning)",
  info: "var(--info)",
  success: "var(--success)",
  muted: "var(--muted-foreground)",
};

/** Local calendar day, so "today" matches the admin's clock rather than UTC. */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} d`;
}

/** Counts items by key, largest first, dropping zero rows. */
export function tally<T>(items: T[], key: (item: T) => string) {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return [...counts.entries()]
    .map(([name, count]) => ({ name, label: labelize(name), count }))
    .sort((a, b) => b.count - a.count);
}

export function computeAdminStats(
  alerts: SosAlert[],
  incidents: Incident[],
  now: Date = new Date(),
) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);

  const perDay = Array.from({ length: DAYS }, (_, i) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (DAYS - 1 - i));
    return {
      key: dayKey(date),
      label: date.toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
      count: 0,
    };
  });
  const byKey = new Map(perDay.map((day) => [day.key, day]));
  for (const alert of alerts) {
    const day = byKey.get(dayKey(new Date(alert.created_at)));
    if (day) day.count += 1;
  }

  // Summed from the chart's buckets so the figure and the bars always agree.
  const lastWeek = perDay.slice(-7).reduce((sum, day) => sum + day.count, 0);

  const resolved = alerts.filter((alert) => alert.status === "RESOLVED" && alert.resolved_at);
  const resolveTimes = resolved
    .map((alert) => new Date(alert.resolved_at!).getTime() - new Date(alert.created_at).getTime())
    .filter((ms) => ms >= 0);
  const avgResolve = resolveTimes.length
    ? resolveTimes.reduce((sum, ms) => sum + ms, 0) / resolveTimes.length
    : null;

  // Cancelled alerts were never real emergencies, and an alert raised in the last
  // 24 hours hasn't had a fair chance to be resolved, so neither counts against the rate.
  const dayAgo = now.getTime() - 24 * 60 * 60 * 1000;
  const closable = alerts.filter(
    (alert) =>
      alert.status !== "CANCELLED" &&
      (alert.status === "RESOLVED" || new Date(alert.created_at).getTime() < dayAgo),
  ).length;
  const resolutionRate = closable ? Math.round((resolved.length / closable) * 100) : null;

  const avgContacts = alerts.length
    ? alerts.reduce((sum, alert) => sum + alert.contacts_notified, 0) / alerts.length
    : null;

  const byStatus = SOS_STATUSES.map((status) => ({
    name: status,
    label: labelize(status),
    count: alerts.filter((alert) => alert.status === status).length,
    fill: TONE_COLOR[SOS_STATUS_TONE[status]],
  }));

  return {
    perDay,
    lastWeek,
    avgResolve,
    resolutionRate,
    avgContacts,
    byStatus,
    byType: tally(alerts, (alert) => alert.emergency_type || "GENERAL"),
    byCategory: tally(incidents, (incident) => incident.category).slice(0, 6),
  };
}
