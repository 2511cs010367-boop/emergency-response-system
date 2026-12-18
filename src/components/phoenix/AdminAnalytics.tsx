"use client";

import { useMemo } from "react";
import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import type { ChartConfig } from "@/components/ui/chart";
import { SectionHeading } from "@/components/phoenix/AppShell";
import { Figures } from "@/components/phoenix/Figures";
import { DAYS, computeAdminStats, formatDuration } from "@/lib/phoenix/analytics";
import type { Incident, SosAlert } from "@/lib/phoenix/constants";

const countConfig = {
  count: { label: "Alerts", color: "var(--chart-1)" },
} satisfies ChartConfig;

const reportConfig = {
  count: { label: "Reports", color: "var(--chart-1)" },
} satisfies ChartConfig;

export function AdminAnalytics({
  alerts,
  incidents,
}: {
  alerts: SosAlert[];
  incidents: Incident[];
}) {
  const stats = useMemo(() => computeAdminStats(alerts, incidents), [alerts, incidents]);

  return (
    <div className="mt-6 space-y-10">
      <Figures
        items={[
          { label: "SOS, last 7 days", value: stats.lastWeek },
          {
            label: "Average time to resolve",
            value: stats.avgResolve === null ? "—" : formatDuration(stats.avgResolve),
          },
          {
            label: "Resolution rate",
            value: stats.resolutionRate === null ? "—" : `${stats.resolutionRate}%`,
          },
          {
            label: "Contacts on file per alert",
            value: stats.avgContacts === null ? "—" : stats.avgContacts.toFixed(1),
          },
        ]}
      />

      <section aria-labelledby="sos-per-day-heading">
        <SectionHeading id="sos-per-day-heading" title={`SOS alerts, last ${DAYS} days`} />
        <ChartContainer config={countConfig} className="mt-4 aspect-auto h-[240px] w-full">
          <BarChart data={stats.perDay} margin={{ left: -20, right: 4 }}>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              interval="preserveStartEnd"
              minTickGap={16}
            />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={44} />
            <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
            <Bar dataKey="count" fill="var(--color-count)" radius={0} maxBarSize={36} />
          </BarChart>
        </ChartContainer>
      </section>

      <div className="grid gap-10 lg:grid-cols-2">
        <section aria-labelledby="sos-status-heading">
          <SectionHeading id="sos-status-heading" title="SOS by status" />
          <HorizontalBars data={stats.byStatus} config={countConfig} />
        </section>

        <section aria-labelledby="sos-type-heading">
          <SectionHeading id="sos-type-heading" title="SOS by emergency type" />
          {stats.byType.length ? (
            <HorizontalBars data={stats.byType} config={countConfig} />
          ) : (
            <NoData>No SOS alerts yet.</NoData>
          )}
        </section>

        <section aria-labelledby="incident-category-heading" className="lg:col-span-2">
          <SectionHeading id="incident-category-heading" title="Top incident categories" />
          {stats.byCategory.length ? (
            <HorizontalBars data={stats.byCategory} config={reportConfig} />
          ) : (
            <NoData>No incident reports yet.</NoData>
          )}
        </section>
      </div>
    </div>
  );
}

function HorizontalBars({
  data,
  config,
}: {
  data: { name: string; label: string; count: number; fill?: string }[];
  config: ChartConfig;
}) {
  return (
    <ChartContainer
      config={config}
      className="mt-4 aspect-auto w-full"
      style={{ height: Math.max(120, data.length * 40) }}
    >
      <BarChart data={data} layout="vertical" margin={{ left: 0, right: 16 }}>
        <XAxis type="number" allowDecimals={false} hide />
        <YAxis type="category" dataKey="label" tickLine={false} axisLine={false} width={130} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent hideLabel={false} />} />
        <Bar dataKey="count" fill="var(--color-count)" radius={0} maxBarSize={24}>
          {data.map((row) => (
            <Cell key={row.name} fill={row.fill ?? "var(--color-count)"} />
          ))}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

function NoData({ children }: { children: React.ReactNode }) {
  return <p className="py-6 text-[15px] text-muted-foreground">{children}</p>;
}
