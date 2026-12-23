"""Read GitHub job metadata and runtime logs; never dispatch a publisher."""
import datetime
import json
import os
import re
import sys
import urllib.request

PUBLISH = "Run Autonomous Verified Agent Swarm & Publish Post"
DB = "Verify Shared Production PostgreSQL Connectivity & Schema"
HISTORY = "Commit and Push Updated Post History"
REASONS = {
    "UNKNOWN_FAILURE": "Failure evidence missing or inconclusive; inspect job before retrying.",
    "DATABASE_UNAVAILABLE": "PostgreSQL connectivity or schema check failed.",
    "CONFIGURATION_ERROR": "Required production secret is absent; check repository secrets.",
    "REDIS_UNAVAILABLE": "Redis preflight failed; verify existing REDIS_URL and connectivity.",
    "LINKEDIN_AUTH": "LinkedIn preflight explicitly rejected authentication.",
    "HISTORY_ONLY": "Publication may have happened; verify ledger/history before retrying.",
    "BUILD_ERROR": "Build failed; inspect code or dependencies.",
    "RETRY_DEPS": "Confirmed transient package registry failure before publishing.",
}
def classify(jobs, log):
    failed = [(job, step) for job in jobs if job.get("conclusion") == "failure"
              for step in job.get("steps", []) if step.get("conclusion") == "failure"]
    if len(failed) != 1:
        return "UNKNOWN_FAILURE"
    job, step = failed[0]
    name = step.get("name")
    if name == HISTORY:
        return "HISTORY_ONLY"
    if name == DB:
        return "DATABASE_UNAVAILABLE"
    if name == "Verify Required Production Secrets":
        return "CONFIGURATION_ERROR"
    if name == "Build Monorepo Workspace Packages":
        return "BUILD_ERROR"
    # Runtime JSON only, not echoed workflow script text or commands.
    events = []
    for line in log.splitlines():
        candidate = re.sub(r"^\d{4}-\d\d-\d\dT\S+\s+", "", line)
        if not candidate.startswith("{"):
            continue
        try:
            value = json.loads(candidate)
        except ValueError:
            continue
        if isinstance(value, dict) and value.get("workflow") == "daily-automated-post" and value.get("step") == "fatal" and value.get("level") == "ERROR":
            events.append(value)
    if name == PUBLISH:
        if any(e.get("publishAttempted") is True or e.get("failureCode") == "LEASE_OWNERSHIP_LOST" for e in events):
            return "HISTORY_ONLY"
        if not events:
            return "UNKNOWN_FAILURE"
        # Recognize legacy structured preflight errors in already-failed runs.
        # Contradictory or mixed outcomes fail closed.
        codes = set()
        for e in events:
            message = e.get("message", "")
            if e.get("failureCode") == "REDIS_UNAVAILABLE" or ("[Preflight Failure]" in message and "\n- Redis:" in message):
                codes.add("REDIS_UNAVAILABLE")
            elif e.get("failureCode") == "RESERVATION_STORAGE_UNAVAILABLE" or message.startswith("Pipeline failed with error: RESERVATION_STORAGE_UNAVAILABLE:"):
                codes.add("DATABASE_UNAVAILABLE")
            elif "[Preflight Failure]" in message and re.search(r"\n- LinkedIn:[^\n]*HTTP 401 Unauthorized", message):
                codes.add("LINKEDIN_AUTH")
            else:
                codes.add("UNKNOWN_FAILURE")
        return next(iter(codes)) if len(codes) == 1 else "UNKNOWN_FAILURE"
    if name == "Install Monorepo Dependencies":
        publish_steps = [s for s in job.get("steps", []) if s.get("name") == PUBLISH]
        if len(publish_steps) == 1 and publish_steps[0].get("conclusion") == "skipped":
            if re.search(r"(?m)^\d{4}-\d\d-\d\dT\S+\s+ERR_PNPM_(?:FETCH_50[234]|META_FETCH_FAIL)\b", log):
                return "RETRY_DEPS"
    return "UNKNOWN_FAILURE"

class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected is not None:
            redirected.remove_header("Authorization")
        return redirected

def fetch(url):
    request = urllib.request.Request(url, headers={"Authorization": "Bearer " + os.environ["GH_TOKEN"], "Accept": "application/vnd.github+json"})
    with urllib.request.build_opener(SafeRedirect()).open(request, timeout=20) as response:
        return response.read().decode("utf-8", errors="replace")

def main():
    strategy = "UNKNOWN_FAILURE"
    try:
        run = os.environ["FAILED_RUN_ID"]
        if not run.isdigit():
            raise ValueError("missing run")
        base = "https://api.github.com/repos/" + os.environ["REPO"] + "/actions"
        metadata = json.loads(fetch(f"{base}/runs/{run}"))
        if (metadata.get("head_branch") != "main"
                or metadata.get("path", "").split("@")[0] != ".github/workflows/daily-automated-post.yml"
                or metadata.get("conclusion") != "failure"
                or not metadata.get("created_at", "").startswith(datetime.datetime.now(datetime.timezone.utc).date().isoformat())):
            raise ValueError("stale or mismatched run")
        data = json.loads(fetch(f"{base}/runs/{run}/jobs"))
        jobs = data["jobs"]
        failed = [j for j in jobs if j.get("conclusion") == "failure"]
        if len(failed) == 1:
            # Metadata-only diagnoses need no log download.
            strategy = classify(jobs, "")
            if strategy == "UNKNOWN_FAILURE":
                strategy = classify(jobs, fetch(f"{base}/jobs/{int(failed[0]['id'])}/logs"))
    except Exception:
        pass  # Never print secret-bearing API exceptions.
    print(f"Failure classification: {strategy}")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
        f.write(f"strategy={strategy}\nreason={REASONS[strategy]}\nretry_allowed={str(strategy == 'RETRY_DEPS').lower()}\nwait_seconds={30 if strategy == 'RETRY_DEPS' else 0}\n")

if __name__ == "__main__":
    main()
