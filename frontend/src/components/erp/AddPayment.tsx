"use client";

import { useState } from "react";
import { Search } from "lucide-react";
import { api } from "@/lib/erp";
import { money } from "@/lib/shop";
import { Button, Input, useAction } from "@/components/erp/ui";

/** An order the shop has (placed, not cancelled), with what is paid and due. */
type Found = {
  id: number; estimateNo: string; customer: string; phone: string | null; status: string;
  awaitingPayment: boolean; total: number; paid: number; due: number; toPlace: number;
};
const METHODS: [string, string][] = [["CASH", "Cash"], ["BANK", "Bank transfer"], ["BKASH", "bKash"], ["NAGAD", "Nagad"], ["OTHER", "Other"]];

/**
 * Money the shop received some other way (cash, bKash or Nagad to its number, a bank transfer,
 * another account), added to an order found by invoice number, phone, name or transaction ID.
 * Only orders the shop actually has are found. Shown on the Payments page while Admin
 * permission is on (Settings → Payment System); the server refuses it otherwise.
 */
export function AddPayment({ onAdded }: { onAdded?: () => void }) {
  const find = useAction();
  const add = useAction();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Found[] | null>(null);
  const [order, setOrder] = useState<Found | null>(null);
  const [form, setForm] = useState({ amount: "", method: "CASH", reference: "", date: "" });
  const [done, setDone] = useState("");

  const pick = (o: Found) => { setOrder(o); setDone(""); setForm({ amount: String(o.toPlace > 0 ? o.toPlace : o.due), method: "CASH", reference: "", date: "" }); };
  const search = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setDone(""); setOrder(null);
    const r = await find.run(() => api.get<Found[]>(`/api/admin/payments/manual/search?q=${encodeURIComponent(q.trim())}`), "");
    setResults(r ?? null);
    if (r && r.length === 1) pick(r[0]);
  };
  const amount = Number(form.amount);
  const amountOk = !!order && amount > 0 && amount <= order.due + 0.005;
  const submit = async () => {
    if (!order) return;
    const res = await add.run(() => api.post<Found>("/api/admin/payments/manual", {
      estimateNo: order.estimateNo, amount, method: form.method, reference: form.reference.trim() || null, ...(form.date ? { paidAt: form.date } : {}),
    }), "");
    if (res?.data) {
      setOrder(res.data);
      setResults((rs) => rs?.map((x) => (x.id === res.data.id ? res.data : x)) ?? null);
      setForm({ ...form, amount: res.data.due > 0 ? String(res.data.due) : "", reference: "" });
      setDone(res.message ?? `${money(amount)} added.`);
      onAdded?.();
    }
  };

  return (
    <div>
      <h3 className="text-sm font-semibold text-[#1f1712]">Add a payment you received</h3>
      <form onSubmit={search} className="mt-2 flex gap-2">
        <span className="min-w-0 flex-1"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Invoice number, phone, customer name or transaction ID" aria-label="Find an order" autoComplete="off" /></span>
        <Button type="submit" disabled={find.busy || q.trim().length < 2}><Search className="mr-1 inline h-4 w-4" />{find.busy ? "Finding…" : "Find"}</Button>
      </form>

      {results && results.length === 0 && <p className="mt-2 text-sm text-[#7a6a5d]">No order found for &ldquo;{q.trim()}&rdquo;.</p>}
      {results && results.length > 1 && (
        <ul className="mt-2 divide-y divide-[#efe8df] overflow-hidden rounded-lg border border-[#eadfd1]">
          {results.map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => pick(o)} className={`flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-[#faf7f3] ${order?.id === o.id ? "bg-[#faf3ea]" : ""}`}>
                <span className="min-w-0"><b>{o.estimateNo}</b> · {o.customer}{o.phone ? ` · ${o.phone}` : ""}</span>
                <span className="text-xs text-[#7a6a5d] [font-variant-numeric:tabular-nums]">{o.status === "CANCELLED" ? "Cancelled" : o.due > 0 ? `${money(o.due)} due` : "Paid"}{o.awaitingPayment ? " · awaiting payment" : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {order && (
        <div className="mt-3 rounded-lg bg-[#f7f2ec] p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-semibold text-[#1f1712]">{order.estimateNo} · {order.customer}{order.phone ? ` · ${order.phone}` : ""}</p>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${order.awaitingPayment ? "bg-amber-100 text-amber-900" : order.status === "CANCELLED" ? "bg-red-100 text-red-800" : "bg-emerald-100 text-emerald-800"}`}>
              {order.awaitingPayment ? "Awaiting payment (not in your Orders yet)" : order.status === "CANCELLED" ? "Cancelled" : "In your Orders"}
            </span>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 text-center text-sm">
            {([["Total", order.total], ["Paid", order.paid], ["Due", order.due]] as const).map(([l, v]) => (
              <div key={l} className="rounded-md bg-white px-2 py-2"><p className="text-xs text-[#9a8b7e]">{l}</p><p className="font-semibold [font-variant-numeric:tabular-nums]">{money(v)}</p></div>
            ))}
          </div>
          {order.awaitingPayment && order.toPlace > 0 && <p className="mt-2 text-xs text-amber-900">{money(order.toPlace)} more and this order reaches you.</p>}

          {order.due > 0 && order.status !== "CANCELLED" ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-[#7a6a5d]">Amount received
                <Input type="number" min={0} step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className={`mt-1 ${amountOk || !form.amount ? "" : "border-red-400"}`} />
              </label>
              <label className="block text-xs font-medium text-[#7a6a5d]">Received by
                <select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })} className="mt-1 w-full rounded-lg border border-[#e0d6ca] bg-white px-3 py-2 text-sm">
                  {METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium text-[#7a6a5d]">Transaction ID / reference (optional)
                <Input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder="TrxID, sender's number, who handed it over…" maxLength={200} className="mt-1" />
              </label>
              <label className="block text-xs font-medium text-[#7a6a5d]">Date received
                <Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className="mt-1" />
              </label>
              <div className="sm:col-span-2">
                <Button onClick={submit} disabled={add.busy || !amountOk}>{add.busy ? "Adding…" : `Add ${amountOk ? money(amount) : "payment"}`}</Button>
                {!amountOk && form.amount && <span className="ml-2 text-xs text-red-600">Up to {money(order.due)}</span>}
              </div>
            </div>
          ) : (
            <p className="mt-3 text-sm text-[#4a3d33]">{order.status === "CANCELLED" ? "This order is cancelled, so it cannot take a payment." : "Fully paid. Nothing is due."}</p>
          )}
          {done && <p className="mt-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{done}</p>}
        </div>
      )}
    </div>
  );
}

