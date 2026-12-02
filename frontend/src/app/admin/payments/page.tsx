"use client";

import Link from "next/link";
import { useState } from "react";
import { Download, Printer } from "lucide-react";
import { fmtNum, tk } from "@/lib/erp";
import { shopTz } from "@/lib/shopTime";
import { Badge, Button, Card, ErrorBox, Input, Loading, PageHeader, Stat, Table, Td, useLoad } from "@/components/erp/ui";
import { shopName } from "@/lib/shop";
import { AddPayment } from "@/components/erp/AddPayment";

type Row = {
  id: number; paidAt: string; amount: string; method: string; online: boolean; gatewayStatus: string | null;
  ref: string | null; note: string | null; estimateId: number; estimateNo: string; customer: string; phone: string;
};
type History = { from: string; to: string; total: number; rows: Row[] };
type Daily = {
  from: string; to: string; methods: string[];
  days: { date: string; end: string; count: number; total: number; by: Record<string, number> }[];
  totals: { count: number; total: number; by: Record<string, number> };
  today: { count: number; total: number };
};
type Group = "day" | "week";

/** Dates as the shop reads them, in its own time zone (Settings → Country & Time). */
const when = (v: string) => new Date(v).toLocaleString("en-GB", { timeZone: shopTz(), day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
// a calendar day is the same date everywhere: read it at noon UTC so no zone can shift it
const dayName = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "2-digit", month: "short", year: "numeric" });
const short = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "2-digit", month: "short" });
const ymd = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: shopTz() });
const daysAgo = (n: number) => ymd(new Date(Date.now() - n * 86400000));

const STATUS_TEXT: Record<string, [string, "green" | "amber" | "red" | "gray"]> = {
  PAID: ["Paid online", "green"], REVIEW: ["Amount to check", "amber"], FAILED: ["Not paid", "red"], PENDING: ["Unfinished", "gray"],
};
const LISTS: Record<string, string> = { received: "Payments received", review: "Payments with an amount to check", attempts: "Unfinished online payment attempts" };

/** A file Excel opens directly (the BOM makes it read বাংলা and ৳ correctly). */
function downloadCsv(name: string, lines: (string | number)[][]) {
  const text = lines.map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function DateRange({ from, to, onChange }: { from: string; to: string; onChange: (f: string, t: string) => void }) {
  const preset = (label: string, f: string, t = ymd(new Date())) => (
    <button type="button" onClick={() => onChange(f, t)}
      className={`rounded-lg border px-3 py-1.5 text-sm ${from === f && to === t ? "border-[#1f1712] bg-[#1f1712] text-white" : "border-[#e0d6ca] bg-white text-[#4a3d33] hover:bg-[#faf7f3]"}`}>{label}</button>
  );
  const now = new Date();
  const monthStart = `${ymd(now).slice(0, 8)}01`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {preset("Today", ymd(now))}
      {preset("7 days", daysAgo(6))}
      {preset("30 days", daysAgo(29))}
      {preset("This month", monthStart)}
      <span className="flex items-center gap-1.5 text-sm text-[#7a6a5d]">
        <Input id="pay-from" type="date" value={from} max={to} onChange={(e) => e.target.value && onChange(e.target.value, to)} className="w-auto" />
        to
        <Input id="pay-to" type="date" value={to} min={from} onChange={(e) => e.target.value && onChange(from, e.target.value)} className="w-auto" />
      </span>
    </div>
  );
}

function HistoryTab({ from, to }: { from: string; to: string }) {
  const [status, setStatus] = useState("received");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const { data, loading, error, reload } = useLoad<History>(`/api/admin/payments?from=${from}&to=${to}&status=${status}&q=${encodeURIComponent(search)}`);
  const csv = () => data && downloadCsv(`sas-door-${status}-${from}-to-${to}.csv`, [
    ["When", "Order", "Customer", "Phone", "How", "Reference", "Amount"],
    ...data.rows.map((p) => [when(p.paidAt), p.estimateNo, p.customer, p.phone, p.method, p.ref ?? "", Number(p.amount)]),
    ["", "", "", "", "", "Total", data.total],
  ]);
  return (
    <>
      {/* what the printed page is, since the buttons and filters above do not print */}
      <h2 className="mb-3 hidden text-lg font-semibold print:block">
        {shopName()} — {LISTS[status]}, {dayName(from)} to {dayName(to)}{search ? ` · "${search}"` : ""}
      </h2>
      <div className="mb-3 flex flex-wrap items-center gap-2 print:hidden">
        {([["received", "Money received"], ["review", "Amount to check"], ["attempts", "Unfinished online attempts"]] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setStatus(k)}
            className={`rounded-full px-3 py-1.5 text-sm ${status === k ? "bg-[#c8963e] font-semibold text-[#1f1712]" : "bg-[#f3ece3] text-[#4a3d33] hover:bg-[#eadfd1]"}`}>{label}</button>
        ))}
        <form className="ml-auto flex gap-2" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); }}>
          <Input id="pay-q" placeholder="Order no, name or phone" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />
          <Button variant="ghost" type="submit">Search</Button>
        </form>
        <Button variant="ghost" type="button" disabled={!data?.rows.length} onClick={csv}><Download className="mr-1.5 inline h-4 w-4" />Excel</Button>
        <Button variant="ghost" type="button" disabled={!data?.rows.length} onClick={() => window.print()}><Printer className="mr-1.5 inline h-4 w-4" />Print</Button>
      </div>
      {status === "attempts" && <p className="mb-3 text-sm text-[#7a6a5d] print:hidden">Online payments the customer started but did not finish. No money came in from these; they are here so you can answer a customer who says &ldquo;I tried to pay&rdquo;.</p>}
      {status === "review" && <p className="mb-3 text-sm text-[#7a6a5d] print:hidden">The gateway took a different amount from the one asked. Check it in the gateway&apos;s dashboard, then open the order and press Accept. Not counted until then.</p>}
      {error ? <ErrorBox text={error} retry={reload} /> : loading || !data ? <Loading /> : (
        <>
          <Table head={["When", "Order", "Customer", "How", "Reference", "Amount"]} empty={data.rows.length === 0}>
            {data.rows.map((p) => (
              <tr key={p.id} className="hover:bg-[#faf7f3]">
                <Td className="whitespace-nowrap text-[#7a6a5d]">{when(p.paidAt)}</Td>
                <Td><Link href={`/admin/door/estimates/${p.estimateId}`} className="font-medium text-[#8a5a1c] hover:underline">{p.estimateNo}</Link></Td>
                <Td>{p.customer}<div className="text-xs text-[#9a8b7e]">{p.phone}</div></Td>
                <Td>
                  {p.method}
                  {p.gatewayStatus && p.gatewayStatus !== "PAID" && <span className="ml-2"><Badge tone={STATUS_TEXT[p.gatewayStatus]?.[1] ?? "gray"}>{STATUS_TEXT[p.gatewayStatus]?.[0] ?? p.gatewayStatus}</Badge></span>}
                </Td>
                <Td className="font-mono text-xs text-[#7a6a5d]">{p.ref ?? (p.note && !p.online ? p.note : "—")}</Td>
                <Td className="whitespace-nowrap text-right font-mono font-semibold">{tk(p.amount)}</Td>
              </tr>
            ))}
          </Table>
          {data.rows.length > 0 && (
            <p className="mt-3 text-right text-sm text-[#4a3d33]">{data.rows.length} payment{data.rows.length === 1 ? "" : "s"} · <b className="font-mono">{tk(data.total)}</b>{status !== "received" && " (not counted)"}</p>
          )}
        </>
      )}
    </>
  );
}

function ReportTab({ data, group, setGroup }: { data: Daily; group: Group; setGroup: (g: Group) => void }) {
  const weekly = group === "week";
  const label = (d: Daily["days"][number]) => (weekly ? `${short(d.date)} – ${short(d.end)}` : dayName(d.date));
  const csv = () => downloadCsv(`sas-door-${weekly ? "weekly" : "daily"}-report-${data.from}-to-${data.to}.csv`, [
    [weekly ? "Week" : "Date", "Payments", ...data.methods, "Total"],
    ...data.days.map((d) => [weekly ? `${d.date} to ${d.end}` : d.date, d.count, ...data.methods.map((m) => d.by[m] ?? 0), d.total]),
    ["Total", data.totals.count, ...data.methods.map((m) => data.totals.by[m] ?? 0), data.totals.total],
  ]);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex gap-1 rounded-lg border border-[#e0d6ca] p-0.5">
            {([["day", "Daily"], ["week", "Weekly"]] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setGroup(k)}
                className={`rounded-md px-3 py-1 text-sm ${group === k ? "bg-[#1f1712] font-semibold text-white" : "text-[#4a3d33] hover:bg-[#faf7f3]"}`}>{l}</button>
            ))}
          </div>
          <p className="text-sm text-[#7a6a5d]">{weekly ? "Weeks run Saturday to Friday." : "Days with nothing are listed too."} Cash and online, in the shop&apos;s time zone.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" type="button" onClick={csv}><Download className="mr-1.5 inline h-4 w-4" />Excel</Button>
          <Button variant="ghost" type="button" onClick={() => window.print()}><Printer className="mr-1.5 inline h-4 w-4" />Print</Button>
        </div>
      </div>
      <h2 className="mb-2 hidden text-lg font-semibold print:block">{shopName()} — {weekly ? "weekly" : "daily"} payment report, {dayName(data.from)} to {dayName(data.to)}</h2>
      <Table head={[weekly ? "Week" : "Day", "Payments", ...data.methods, "Total"]} empty={false}>
        {data.days.map((d) => (
          <tr key={d.date}>
            <Td className={`whitespace-nowrap ${d.count === 0 ? "!text-[#b3a597]" : ""}`}>{label(d)}</Td>
            <Td className={d.count === 0 ? "!text-[#b3a597]" : ""}>{d.count || "—"}</Td>
            {data.methods.map((m) => <Td key={m} className="text-right font-mono">{d.by[m] ? fmtNum(d.by[m], 2) : ""}</Td>)}
            <Td className="text-right font-mono font-semibold">{d.total ? tk(d.total) : "—"}</Td>
          </tr>
        ))}
        <tr className="bg-[#faf7f3] font-semibold">
          <Td>Total</Td>
          <Td>{data.totals.count}</Td>
          {data.methods.map((m) => <Td key={m} className="text-right font-mono">{fmtNum(data.totals.by[m] ?? 0, 2)}</Td>)}
          <Td className="text-right font-mono">{tk(data.totals.total)}</Td>
        </tr>
      </Table>
    </>
  );
}

export default function PaymentsPage() {
  const [tab, setTab] = useState<"history" | "report">("history");
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(ymd(new Date()));
  const [group, setGroup] = useState<Group>("day");
  const report = useLoad<Daily>(`/api/admin/payments/daily?from=${from}&to=${to}&group=${group}`);
  // Admin permission (Settings → Payment System): only then can a payment be added here by hand
  const perm = useLoad<{ manualPayments: boolean }>("/api/admin/settings");
  const [adding, setAdding] = useState(false);
  /** Bumped after a payment is added, so the history below shows it. */
  const [added, setAdded] = useState(0);
  const online = report.data ? Object.entries(report.data.totals.by).filter(([m]) => m.endsWith("(online)")).reduce((a, [, v]) => a + v, 0) : 0;

  return (
    <div>
      <PageHeader title="Payments" sub="Every payment from customers — cash the shop records and online payments — with daily and weekly reports."
        actions={perm.data?.manualPayments ? <Button onClick={() => setAdding(!adding)}>{adding ? "Close" : "+ Add payment"}</Button> : perm.data ? <Link href="/admin/settings/payment-system" className="text-xs text-[#8a5a1c] hover:underline">Turn on Admin permission to add payments by hand</Link> : null} />
      {adding && perm.data?.manualPayments && (
        <div className="mb-5 rounded-xl border border-[#e8e0d6] bg-white p-4 sm:p-5 print:hidden">
          <AddPayment onAdded={() => { report.reload(); setAdded((k) => k + 1); }} />
        </div>
      )}
      {report.data && (
        <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 print:hidden">
          <Stat label="Received today" value={tk(report.data.today.total)} tone={report.data.today.total > 0 ? "good" : undefined} />
          <Stat label="In this period" value={tk(report.data.totals.total)} />
          <Stat label="Payments in period" value={report.data.totals.count} />
          <Stat label="Of which online" value={tk(online)} />
        </div>
      )}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#efe8df] px-5 py-3 print:hidden">
          <div className="flex gap-1 rounded-lg bg-[#f3ece3] p-1">
            {([["history", "Payment history"], ["report", "Daily / weekly report"]] as const).map(([k, label]) => (
              <button key={k} type="button" onClick={() => setTab(k)}
                className={`rounded-md px-4 py-1.5 text-sm ${tab === k ? "bg-white font-semibold text-[#1f1712] shadow-sm" : "text-[#7a6a5d] hover:text-[#1f1712]"}`}>{label}</button>
            ))}
          </div>
          <DateRange from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} />
        </div>
        <div className="p-5">
          {tab === "history" ? <HistoryTab key={`${from}-${to}-${added}`} from={from} to={to} />
            : report.error ? <ErrorBox text={report.error} retry={report.reload} /> : report.loading || !report.data ? <Loading /> : <ReportTab data={report.data} group={group} setGroup={setGroup} />}
        </div>
      </Card>
    </div>
  );
}
