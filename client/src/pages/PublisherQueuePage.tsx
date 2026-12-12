import React, { useEffect, useState } from "react";
import { Clock, RefreshCw, Loader2, CheckCircle2, AlertTriangle, ExternalLink, ShieldCheck } from "lucide-react";
import { api } from "../services/api";

export const PublisherQueuePage: React.FC = () => {
  const [jobs, setJobs] = useState<any[]>([]);
  const [ledgerData, setLedgerData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [notification, setNotification] = useState<string | null>(null);

  const fetchJobs = async () => {
    setLoading(true);
    try {
      const [jobsRes, ledgerRes] = await Promise.all([
        api.getJobs().catch(() => ({ jobs: [] })),
        api.getPublicationLedger().catch(() => null),
      ]);
      if (jobsRes?.jobs) setJobs(jobsRes.jobs);
      if (ledgerRes) setLedgerData(ledgerRes);
    } catch (err) {
      console.log("Jobs fetch error:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchJobs();
  }, []);

  const handleScheduleNew = async () => {
    try {
      await api.publishPost("LINKEDIN", { title: "Manual Queue Entry", scheduledFor: new Date().toISOString() });
      setNotification("Publication request validated against durable ledger.");
      fetchJobs();
    } catch (err: any) {
      setNotification(err?.message || "Publication blocked by safety ledger.");
    }
    setTimeout(() => setNotification(null), 5000);
  };

  const statusBadgeClass = (status: string) => {
    if (status === "PUBLISHED") return "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30";
    if (status === "PARTIALLY_COMPLETED") return "bg-amber-500/20 text-amber-300 border border-amber-500/30";
    if (status === "RECONCILIATION_REQUIRED" || status === "UNKNOWN_OUTCOME") {
      return "bg-rose-500/20 text-rose-300 border border-rose-500/30";
    }
    if (status === "SKIPPED_DUPLICATE" || status === "SKIPPED_ALREADY_PUBLISHED") {
      return "bg-slate-700/60 text-slate-300 border border-slate-600/50";
    }
    if (status === "RESERVED" || status === "PUBLISHING" || status === "SCHEDULED") {
      return "bg-indigo-500/20 text-indigo-300 border border-indigo-500/30";
    }
    return "bg-amber-500/20 text-amber-300 border border-amber-500/30";
  };

  return (
    <div className="space-y-6">
      {notification && (
        <div className="p-3.5 rounded-xl bg-indigo-950/70 border border-indigo-500/40 text-indigo-200 text-xs font-semibold flex items-center justify-between shadow-lg backdrop-blur-md transition-all">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>{notification}</span>
          </div>
          <button onClick={() => setNotification(null)} className="text-slate-400 hover:text-white text-xs">✕</button>
        </div>
      )}

      {ledgerData && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="glass-card p-4 rounded-xl border border-slate-800">
            <div className="text-[11px] text-slate-400 uppercase tracking-wider">Durable Ledger Records</div>
            <div className="text-xl font-bold text-white mt-1">{ledgerData.records?.length ?? 0}</div>
          </div>
          <div className="glass-card p-4 rounded-xl border border-slate-800">
            <div className="text-[11px] text-slate-400 uppercase tracking-wider">Pending Reconciliation</div>
            <div className={`text-xl font-bold mt-1 ${(ledgerData.pendingReconciliationCount ?? 0) > 0 ? "text-rose-400" : "text-emerald-400"}`}>
              {ledgerData.pendingReconciliationCount ?? 0}
            </div>
          </div>
          <div className="glass-card p-4 rounded-xl border border-slate-800">
            <div className="text-[11px] text-slate-400 uppercase tracking-wider">Notification Outbox Events</div>
            <div className="text-xl font-bold text-indigo-300 mt-1">{ledgerData.outbox?.length ?? 0}</div>
          </div>
        </div>
      )}

      <div className="glass-card p-6 rounded-xl space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div>
            <h3 className="text-base font-semibold text-white">Publication Ledger & Queue</h3>
            <p className="text-xs text-slate-400">Account-scoped reservation status, deduplication hashes, reconciliation queue, and notification status.</p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={fetchJobs} className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300">
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={handleScheduleNew}
              className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white text-xs font-semibold shadow-lg shadow-indigo-600/30 flex items-center gap-1.5 transition-all"
            >
              <Clock className="h-3.5 w-3.5" />
              <span>Run Guarded Dispatch</span>
            </button>
          </div>
        </div>

        <div className="space-y-3 font-mono text-xs">
          {loading ? (
            <div className="flex items-center justify-center p-6 text-indigo-400 gap-2 text-xs font-semibold">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Loading durable publication ledger...</span>
            </div>
          ) : jobs.length === 0 ? (
            <div className="p-6 text-center text-slate-400 text-xs flex flex-col items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
              <span>No ledger executions recorded in current workspace store yet.</span>
            </div>
          ) : (
            jobs.map((job: any, i: number) => (
              <div key={job.id || i} className="p-4 rounded-lg bg-slate-900 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      job.platform === "LINKEDIN" ? "bg-blue-500/20 text-blue-300 border border-blue-500/30" : "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                    }`}>
                      {job.platform}
                    </span>
                    <span className="text-slate-200 font-semibold text-xs">{job.name || job.title}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 font-sans flex flex-wrap items-center gap-3">
                    <span className="flex items-center gap-1"><Clock className="h-3 w-3 text-slate-500" /> Slot: {job.scheduledFor || "N/A"}</span>
                    {job.normalizedContentHash && <span>Hash: {String(job.normalizedContentHash).slice(0, 12)}</span>}
                    {job.notificationStatus && <span>Notify: {job.notificationStatus}</span>}
                    {job.attemptCount ? <span>Attempts: {job.attemptCount}</span> : null}
                  </div>
                  {job.failureReason && (
                    <div className="text-[11px] text-amber-300 font-sans flex items-center gap-1">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      <span>{job.failureReason}</span>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  {job.externalPostUrl && (
                    <a
                      href={job.externalPostUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1 text-[11px]"
                    >
                      <span>View Post</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  <span className={`px-2.5 py-1 rounded text-[10px] font-bold ${statusBadgeClass(job.status)}`}>
                    {job.status}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
