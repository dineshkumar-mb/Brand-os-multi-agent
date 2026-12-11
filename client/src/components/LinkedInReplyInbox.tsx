import { useState, type FormEvent } from "react";
import { api } from "../services/api";

const fieldClass = "block w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-slate-100";
type Batch = Awaited<ReturnType<typeof api.draftLinkedInReplies>>;

export function LinkedInReplyInbox() {
  const [postUrl, setPostUrl] = useState("");
  const [postContext, setPostContext] = useState("");
  const [comments, setComments] = useState("");
  const [batch, setBatch] = useState<Batch>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const lines = comments.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const context = postContext.trim();
    setError("");
    setCopyStatus("");
    if (!context || !lines.length || lines.length > 10 || lines.some((line) => line.length > 500)) {
      setError("Enter context and 1–10 comments, one per line and up to 500 characters each.");
      return;
    }
    setBusy(true);
    try {
      setBatch(await api.draftLinkedInReplies({ postUrl: postUrl.trim(), postContext: context, comments: lines }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't draft replies. Nothing was posted.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="glass-card rounded-xl p-5 text-sm text-slate-300">
      <summary className="cursor-pointer font-semibold text-white">LinkedIn reply inbox</summary>
      <div className="mt-4 space-y-4">
        <p>Paste comments from one of your posts. Review the drafts, then post the ones you want on LinkedIn. Brand OS will not post for you.</p>
        <form onSubmit={onSubmit} className="space-y-3">
          <fieldset disabled={busy} className="space-y-3">
            <label className="block">LinkedIn post or comment link
              <input className={fieldClass} type="url" required maxLength={2048} value={postUrl} onChange={(e) => setPostUrl(e.target.value)} />
            </label>
            <label className="block">Post text or verified context
              <textarea className={fieldClass} rows={3} required maxLength={3000} value={postContext} onChange={(e) => setPostContext(e.target.value)} />
            </label>
            <label className="block">Comments (one per line, up to 10)
              <textarea className={fieldClass} rows={4} required maxLength={5010} value={comments} onChange={(e) => setComments(e.target.value)} />
            </label>
          </fieldset>
          <p className="text-xs text-slate-400">Post context and comments go to your configured AI provider for drafting. Don’t include private information or credentials.</p>
          <button disabled={busy} className="rounded-lg bg-indigo-600 px-3 py-2 text-white disabled:opacity-50" type="submit">
            {busy ? "Drafting…" : "Draft replies"}
          </button>
        </form>
        {error && <p role="alert" className="text-rose-300">{error}</p>}
        {batch && (
          <div className="space-y-3 border-t border-slate-700 pt-4" aria-busy={busy}>
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="font-semibold text-white">Review this batch</h3>
              <a href={batch.postUrl} target="_blank" rel="noreferrer" className="text-indigo-300 underline">Open thread on LinkedIn</a>
              <button type="button" disabled={busy} onClick={() => { setBatch(undefined); setCopyStatus(""); }} className="text-slate-300 underline">Clear drafts</button>
            </div>
            <ul className="space-y-3">
              {batch.items.map((item) => (
                <li key={item.id} className="space-y-2 rounded-lg border border-slate-700 p-3">
                  <p className="whitespace-pre-wrap break-words"><strong>Comment {item.id + 1}:</strong> {item.comment}</p>
                  {item.draft !== null ? (
                    <>
                      <label className="block">Your reply
                        <textarea className={fieldClass} rows={3} maxLength={450} value={item.draft}
                          onChange={(e) => {
                            const draft = e.target.value;
                            setBatch((current) => current && ({
                              ...current,
                              items: current.items.map((row) => row.id === item.id ? { ...row, draft } : row),
                            }));
                            setCopyStatus("");
                          }} />
                      </label>
                      <button type="button" disabled={!item.draft.trim()} className="text-indigo-300 underline disabled:opacity-50"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(item.draft!.trim());
                            setCopyStatus(`Copied reply ${item.id + 1}. Paste it in the matching LinkedIn thread.`);
                          } catch {
                            setCopyStatus("Clipboard unavailable. Select and copy the reply text manually.");
                          }
                        }}>Copy reply</button>
                    </>
                  ) : <p className="text-slate-400">{item.skipReason}</p>}
                </li>
              ))}
            </ul>
            <p role="status" className="text-indigo-300">{copyStatus}</p>
          </div>
        )}
      </div>
    </details>
  );
}
