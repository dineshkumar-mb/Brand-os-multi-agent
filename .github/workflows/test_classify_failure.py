import unittest
import json
from importlib.machinery import SourceFileLoader
from pathlib import Path
mod = SourceFileLoader("classifier", str(Path(__file__).with_name("classify-failure.py"))).load_module()
def job(step, publish_skipped=False):
    steps = [{"name": step, "conclusion": "failure"}]
    if publish_skipped:
        steps.append({"name": mod.PUBLISH, "conclusion": "skipped"})
    return [{"conclusion": "failure", "steps": steps}]

def event(message, **extra):
    return "2026-12-22T10:40:05.427Z " + json.dumps(dict(workflow="daily-automated-post", level="ERROR", step="fatal", message=message, **extra))

class ClassifierTests(unittest.TestCase):
    def test_pg(self):
        self.assertEqual(mod.classify(job(mod.DB), "401 Unauthorized"), "DATABASE_UNAVAILABLE")
    def test_legacy_redis(self):
        log = event("Pipeline failed with error: [Preflight Failure] Critical checks failed:\n- Redis: Failed to connect (Redis connection timeout)")
        self.assertEqual(mod.classify(job(mod.PUBLISH), log+"\n2026-12-22T10:40:05.427Z \033[36;1m echo '401 UNKNOWN_OUTCOME'\033[0m"), "REDIS_UNAVAILABLE")
    def test_new_redis(self):
        self.assertEqual(mod.classify(job(mod.PUBLISH), event("Redis", failureCode="REDIS_UNAVAILABLE", publishAttempted=False)), "REDIS_UNAVAILABLE")
    def test_real_auth(self):
        self.assertEqual(mod.classify(job(mod.PUBLISH), event("[Preflight Failure]\n- LinkedIn: Token invalid (HTTP 401 Unauthorized)")), "LINKEDIN_AUTH")
    def test_unrelated_auth(self):
        self.assertEqual(mod.classify(job(mod.PUBLISH), event("OpenRouter returned 401")), "UNKNOWN_FAILURE")
    def test_post_publish(self):
        self.assertEqual(mod.classify(job(mod.HISTORY), ""), "HISTORY_ONLY")
        self.assertEqual(mod.classify(job(mod.PUBLISH), event("Error", failureCode="REDIS_UNAVAILABLE", publishAttempted=True)), "HISTORY_ONLY")
    def test_unknown(self):
        self.assertEqual(mod.classify([], ""), "UNKNOWN_FAILURE")
        self.assertEqual(mod.classify(job(mod.PUBLISH), "401 UNKNOWN_OUTCOME timeout"), "UNKNOWN_FAILURE")
    def test_mixed(self):
        self.assertEqual(mod.classify(job(mod.PUBLISH), event("Redis", failureCode="REDIS_UNAVAILABLE") + "\n" + event("Unknown")), "UNKNOWN_FAILURE")
    def test_registry_retry_only_before_publish(self):
        log = "2026-12-22T10:40:05.427Z ERR_PNPM_FETCH_503 registry"
        self.assertEqual(mod.classify(job("Install Monorepo Dependencies", True), log), "RETRY_DEPS")
        self.assertEqual(mod.classify(job("Install Monorepo Dependencies"), log), "UNKNOWN_FAILURE")
if __name__ == "__main__":
    unittest.main()
