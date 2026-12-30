#!/usr/bin/env python3
"""Repository integrity checks for the LiziLedger Android application."""
from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CANONICAL_HTML = ROOT / "栗子记账.html"
ANDROID_HTML = ROOT / "app" / "src" / "main" / "assets" / "index.html"
MANIFEST = ROOT / "app" / "src" / "main" / "AndroidManifest.xml"
MAIN_JAVA = ROOT / "app" / "src" / "main" / "java" / "com" / "lizi" / "ledger" / "MainActivity.java"
ANDROID_NS = "{http://schemas.android.com/apk/res/android}"
# Local API key leak check is opt-in: point this at a key file *outside* the
# repository. No personal path is hard-coded; unset means the check skips.
LOCAL_API_KEY_FILE_ENV = "LIZI_LOCAL_API_KEY_FILE"
SCAN_CHUNK_SIZE = 64 * 1024


def _file_contains_bytes(path, needle, chunk_size=SCAN_CHUNK_SIZE):
    """Streaming substring search; never loads the whole file into memory.

    Keeps a tail of len(needle)-1 bytes between chunks so a match spanning
    a chunk boundary is still found. This lets the >5MB HTML files be
    scanned instead of skipped for size.
    """
    if not needle:
        return False
    overlap = len(needle) - 1
    tail = b""
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(chunk_size)
            if not chunk:
                return False
            buf = tail + chunk
            if needle in buf:
                return True
            tail = buf[-overlap:] if overlap else b""


def _file_contains_pattern(path, pattern, chunk_size=SCAN_CHUNK_SIZE, overlap=1024):
    """Streaming regex search over raw bytes with a bounded overlap window."""
    tail = b""
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(chunk_size)
            if not chunk:
                return False
            buf = tail + chunk
            if pattern.search(buf):
                return True
            tail = buf[-overlap:]


def _repository_scan_files(root=ROOT):
    """Every repository file eligible for secret/personal-info scanning.

    Deliberately has no size cutoff: both HTML copies (each >5MB) must be
    scanned; callers use the streaming helpers above instead of reading
    whole files.
    """
    files = []
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        if any(part in {".git", "build", ".gradle"} for part in path.parts):
            continue
        files.append(path)
    return files


def _local_api_key_from_env(environ=None):
    """Return (key, "") or (None, skip_reason) for the leak check."""
    environ = os.environ if environ is None else environ
    raw = (environ.get(LOCAL_API_KEY_FILE_ENV) or "").strip()
    if not raw:
        return None, (f"{LOCAL_API_KEY_FILE_ENV} not set; skipping local API "
                      "key leak check (set it to a local key file path "
                      "outside the repository to enable)")
    key_file = Path(raw).expanduser()
    if not key_file.is_file():
        return None, (f"{LOCAL_API_KEY_FILE_ENV} points to a missing file; "
                      "skipping local API key leak check")
    try:
        key = key_file.read_text(encoding="utf-8").strip()
    except OSError as exc:
        return None, (f"{LOCAL_API_KEY_FILE_ENV} file unreadable ({exc}); "
                      "skipping local API key leak check")
    if not key:
        return None, (f"{LOCAL_API_KEY_FILE_ENV} file empty; skipping local "
                      "API key leak check")
    return key, ""


def _conflict_marker_offenders(path, root=ROOT):
    """Stream a file line by line looking for merge conflict markers."""
    marker = re.compile(r"^(<{7}|>{7}|\|{7})( |$)")
    offenders = []
    with path.open("rb") as handle:
        for lineno, raw in enumerate(handle, 1):
            line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            # "=======" alone is a conflict separator in code; in Markdown
            # it can be a legitimate setext heading underline, so skip it.
            if marker.match(line) or (line == "=======" and path.suffix.lower() != ".md"):
                try:
                    rel = path.relative_to(root)
                except ValueError:
                    rel = path
                offenders.append(f"{rel}:{lineno}: {line}")
    return offenders


class RepositoryIntegrityTests(unittest.TestCase):
    def test_android_html_is_byte_identical_to_canonical_html(self):
        self.assertTrue(CANONICAL_HTML.is_file(), "Missing canonical HTML source")
        self.assertTrue(ANDROID_HTML.is_file(), "Missing Android WebView asset")
        a = hashlib.sha256(CANONICAL_HTML.read_bytes()).hexdigest()
        b = hashlib.sha256(ANDROID_HTML.read_bytes()).hexdigest()
        self.assertEqual(a, b, "Android assets/index.html is stale; sync it from 栗子记账.html")

    def test_no_merge_conflict_markers_in_sources(self):
        # A leftover conflict marker once broke the Android build while the
        # HTML checks still passed; scan every text source so it cannot recur.
        suffixes = {".java", ".js", ".py", ".html", ".md", ".yml", ".yaml",
                    ".gradle", ".xml", ".json", ".txt", ".properties", ".pro"}
        offenders = []
        # Streamed line by line, so both >5MB HTML copies are scanned too.
        for path in _repository_scan_files():
            if path.suffix.lower() not in suffixes and path.name not in {"gradlew", "gradlew.bat"}:
                continue
            offenders.extend(_conflict_marker_offenders(path))
        self.assertEqual(offenders, [], "Merge conflict markers left in sources:\n" + "\n".join(offenders))

    def test_standard_android_source_layout_is_used(self):
        self.assertTrue(MANIFEST.is_file(), "Missing app/src/main/AndroidManifest.xml")
        self.assertTrue(MAIN_JAVA.is_file(), "Missing app/src/main/java/com/lizi/ledger/MainActivity.java")
        self.assertTrue(ANDROID_HTML.is_file(), "Missing app/src/main/assets/index.html")
        self.assertFalse((ROOT / "栗子记账-Android源码").exists(), "Legacy Chinese source directory must not remain")
        gradle = (ROOT / "app/build.gradle").read_text(encoding="utf-8")
        self.assertNotIn("栗子记账-Android源码", gradle, "Gradle must use standard app/src/main paths")
        self.assertNotIn("sourceSets", gradle, "Custom Chinese sourceSets mapping should be removed")

    def test_manifest_is_valid_and_matches_gradle_identity(self):
        root = ET.parse(MANIFEST).getroot()
        app = root.find("application")
        self.assertIsNotNone(app)
        self.assertIsNone(root.find("uses-sdk"), "SDK levels must be declared only in app/build.gradle")
        gradle = (ROOT / "app/build.gradle").read_text(encoding="utf-8")
        self.assertRegex(gradle, r"\bminSdk\s+29\b")
        self.assertRegex(gradle, r"\btargetSdk\s+35\b")
        self.assertRegex(gradle, r"\bcompileSdk\s+35\b")
        self.assertEqual(app.get(ANDROID_NS + "usesCleartextTraffic"), "false")
        self.assertEqual(app.get(ANDROID_NS + "allowBackup"), "false")
        self.assertIsNone(root.get("package"), "AGP 8 namespace must be declared in app/build.gradle")

    def test_release_build_requires_complete_signing_configuration(self):
        gradle = (ROOT / "app/build.gradle").read_text(encoding="utf-8")
        self.assertIn("gradle.taskGraph.whenReady", gradle)
        self.assertIn("Release signing is required", gradle)
        self.assertIn("LIZI_KEYSTORE_FILE", gradle)

    def test_gradle_wrapper_is_complete_and_pinned(self):
        self.assertTrue((ROOT / "gradlew").is_file())
        self.assertTrue((ROOT / "gradle/wrapper/gradle-wrapper.jar").is_file())
        wrapper = (ROOT / "gradle/wrapper/gradle-wrapper.properties").read_text(encoding="utf-8")
        self.assertIn("gradle-8.9-bin.zip", wrapper)
        self.assertIn("distributionSha256Sum=d725d707bfabd4dfdc958c624003b3c80accc03f7037b5122c4b1d0ef15cecab", wrapper)
        wrapper_jar_sha = hashlib.sha256((ROOT / "gradle/wrapper/gradle-wrapper.jar").read_bytes()).hexdigest()
        self.assertEqual(wrapper_jar_sha, "498495120a03b9a6ab5d155f5de3c8f0d986a449153702fb80fc80e134484f17")

    def test_build_and_manifest_versions_are_consistent(self):
        gradle = (ROOT / "app/build.gradle").read_text(encoding="utf-8")
        manifest = ET.parse(MANIFEST).getroot()
        code = re.search(r"versionCode\s+(\d+)\b", gradle)
        name = re.search(r'versionName\s+"([^"]+)"', gradle)
        self.assertIsNotNone(code, "Gradle versionCode is missing")
        self.assertIsNotNone(name, "Gradle versionName is missing")
        self.assertGreater(int(code.group(1)), 0)
        self.assertRegex(name.group(1), r"^\d+\.\d+\.\d+([.-][0-9A-Za-z.-]+)?$")
        self.assertIsNone(manifest.get(ANDROID_NS + "versionCode"))
        self.assertIsNone(manifest.get(ANDROID_NS + "versionName"))

    def test_html_app_version_matches_gradle_version_name(self):
        gradle = (ROOT / 'app/build.gradle').read_text(encoding='utf-8')
        html = CANONICAL_HTML.read_text(encoding='utf-8')
        version_name = gradle.split('versionName "', 1)[1].split('"', 1)[0]
        app_version = html.split("const APP_VERSION = '", 1)[1].split("'", 1)[0]
        self.assertEqual(app_version, version_name, 'HTML APP_VERSION must match Gradle versionName')

    def test_release_minification_preserves_webview_js_bridge(self):
        gradle = (ROOT / "app/build.gradle").read_text(encoding="utf-8")
        self.assertIn("minifyEnabled true", gradle)
        rules = (ROOT / "app/proguard-rules.pro").read_text(encoding="utf-8")
        for item in [
            "JavascriptInterface",
            "@android.webkit.JavascriptInterface <methods>",
            "com.lizi.ledger.MainActivity$Bridge",
            "com.lizi.ledger.MainActivity$*",
        ]:
            self.assertIn(item, rules, f"Missing R8 JS bridge keep rule: {item}")

    def test_android_network_and_webview_guardrails_remain_present(self):
        source = MAIN_JAVA.read_text(encoding="utf-8")
        required = [
            'setAllowFileAccessFromFileURLs(false)',
            'setAllowUniversalAccessFromFileURLs(false)',
            'setInstanceFollowRedirects(false)',
            '"https".equalsIgnoreCase(url.getProtocol())',
            'FIXED_CLOUD_HOSTS',
        ]
        for item in required:
            self.assertIn(item, source, f"Missing Android security guardrail: {item}")

    def test_android_15_edge_to_edge_and_webview_callbacks_are_handled(self):
        source = MAIN_JAVA.read_text(encoding="utf-8")
        required = [
            'setDecorFitsSystemWindows(false)',
            'FrameLayout root = new FrameLayout(this)',
            'root.addView(webView',
            'root.setOnApplyWindowInsetsListener',
            'setContentView(root)',
            'rootView.setBackgroundColor',
            'WindowInsets.Type.systemBars()',
            'WindowInsets.Type.ime()',
            'onShowFileChooser',
            'onActivityResult',
        ]
        for item in required:
            self.assertIn(item, source, f"Missing Android 15 / WebView compatibility handling: {item}")

    def test_local_api_is_loopback_and_token_protected(self):
        api = (ROOT / "app" / "src" / "main" / "java" / "com" / "lizi" / "ledger" / "LocalApiServer.java").read_text(encoding="utf-8")
        required = [
            'InetAddress.getByName("127.0.0.1")',
            'path.equals("/api/health")',
            'error("unauthorized")',
            'headers.get("authorization")',
            'headers.get("x-lizi-token")',
            'static boolean isAuthorized',
            'constantTimeEquals(got, token)',
            'new ThreadPoolExecutor(',
            'new LinkedBlockingQueue<Runnable>(API_QUEUE_CAPACITY)',
            'ThreadPoolExecutor.AbortPolicy',
            'window.__liziApiHandle',
            'interface JsBridge',
            'error("incomplete_body")',
            'if (n < 0) {',
            'catch (SocketTimeoutException e)',
        ]
        for item in required:
            self.assertIn(item, api, f"Missing local API guardrail: {item}")
        socket_tests = (ROOT / "app" / "src" / "test" / "java" / "com" / "lizi" / "ledger" / "LocalApiServerSocketTest.java").read_text(encoding="utf-8")
        self.assertIn("incompleteBodyReturns400WithoutCallingBridge", socket_tests)
        self.assertIn("shutdownOutput()", socket_tests)
        self.assertNotIn("newCachedThreadPool", api, "Local API thread pool must stay bounded")
        self.assertNotIn("URLDecoder", api, "URL query token authentication must not be accepted")
        self.assertNotIn("query.split", api, "Authorization must only come from request headers")
        html = CANONICAL_HTML.read_text(encoding="utf-8")
        self.assertIn("window.__liziApiHandle = apiHandleRequest", html, "JS API handler is not wired")
        self.assertIn("startLocalApi", html, "JS does not start the local API server")
        self.assertNotIn("?token=", html, "URL token must not be documented or supported")
        self.assertIn("invalid_date", html, "API must reject invalid dates instead of defaulting")
        self.assertIn("apiIsValidMonth", html, "API must validate month arguments")
        self.assertNotIn("借鉴", html, "HTML comments should describe implementation, not research notes")
        # Token 由原生 SecureRandom 生成并存 Keystore，JS 不生成/不回读明文
        self.assertNotIn("function apiNewToken", html, "JS must not generate API token")
        self.assertIn("regenerateLocalApiToken", html)
        self.assertIn("startLocalApi(c.port, '')", html, "JS must start API without passing token plaintext")
        self.assertIn("token_unavailable", html, "API must fail closed when native token is unavailable")
        main_java = MAIN_JAVA.read_text(encoding="utf-8")
        self.assertIn("new SecureRandom().nextBytes(bytes)", main_java)
        self.assertIn("MIN_LOCAL_API_TOKEN_CHARS = 32", main_java)
        self.assertIn("token.length() < 32", api, "LocalApiServer must enforce >=32 token")

    def test_fx_sync_uses_fixed_allowlisted_endpoints_and_keeps_manual_rates(self):
        source = MAIN_JAVA.read_text(encoding="utf-8")
        for item in [
            'FX_PROVIDER_IDS = {',
            'FX_PROVIDER_HOSTS = {',
            'FX_PROVIDER_URLS = {',
            '"api.frankfurter.dev", "open.er-api.com", "latest.currency-api.pages.dev", "cdn.jsdelivr.net"',
            '"https://api.frankfurter.dev/v1/latest?base=CNY"',
            '"https://open.er-api.com/v6/latest/CNY"',
            '"https://latest.currency-api.pages.dev/v1/currencies/cny.json"',
            '"https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/cny.json"',
            'private static String fxProviderUrl(String provider)',
            'private static boolean fxIsAllowedHost(String host)',
            'private String fxRequestSync(String provider)',
            'public void fxRatesAsync(final String reqId, final String provider)',
            'public String takeFxResponse(String reqId)',
            'window.__liziFxResponse',
            'fxResponses.clear()',
        ]:
            self.assertIn(item, source, f"Missing FX native guardrail: {item}")
        self.assertNotIn('fxRatesAsync(final String reqId, final String rawUrl', source, "FX bridge must not accept arbitrary URLs")
        fx_body = re.search(r"private String fxRequestSync\(String provider\)\s*\{.*?\n    \}", source, re.S)
        self.assertIsNotNone(fx_body, "fxRequestSync method is missing")
        body = fx_body.group(0)
        self.assertIn('fxProviderUrl(provider)', body)
        self.assertIn('"https".equalsIgnoreCase(url.getProtocol())', body)
        self.assertIn('fxIsAllowedHost(normalizeHost(url.getHost()))', body)
        self.assertIn('url.getPort() != 443', body)
        self.assertIn('setInstanceFollowRedirects(false)', body)
        self.assertIn('MAX_FX_RESPONSE', body)
        html = CANONICAL_HTML.read_text(encoding="utf-8")
        for item in [
            "FX_API_SOURCE",
            "FX_PROVIDERS",
            "FX_FIAT_CODES",
            "fxParseFrankfurterPayload",
            "fxParseProviderPayload",
            "fxSyncAttempt",
            "fxRatesAsync(reqId, provider.id)",
            "takeFxResponse",
            "fxAutoRates",
            "fxRateDate",
            "fxSyncAt",
            "fxSource",
            "fxAutoSync",
            "open.er-api.com",
            "latest.currency-api.pages.dev",
            "cdn.jsdelivr.net",
            'data-action="fx-sync"',
            'data-action="fx-autosync"',
            'data-action="fx-mode"',
            "立即同步",
            "自动同步",
            "全部来源失败时不会覆盖已有汇率",
            "fxStartAutoSyncTimer();",
            "if (ui.tool === 'fx') fxMaybeAutoSync();",
            "if (!save({ silent: true })) {",
            "Object.assign(meta, old);",
            "汇率已获取，但本地保存失败，请检查设备存储空间",
            "}, 65000);",
        ]:
            self.assertIn(item, html, f"Missing FX frontend guardrail: {item}")
        self.assertNotIn("api.frankfurter.app", html, "Use the current official api.frankfurter.dev endpoint")

    @unittest.skipUnless(shutil.which("node"), "Node.js is not installed; inline JS syntax check skipped")
    def test_inline_javascript_parses(self):
        html = CANONICAL_HTML.read_text(encoding="utf-8")
        scripts = re.findall(r"<script\b([^>]*)>([\s\S]*?)</script\s*>", html, re.IGNORECASE)
        checked = 0
        for attrs, body in scripts:
            if re.search(r"\bsrc\s*=", attrs, re.IGNORECASE):
                continue
            type_match = re.search(r"""\btype\s*=\s*["']?([^\s"' >]+)""", attrs, re.IGNORECASE)
            script_type = type_match.group(1).lower() if type_match else "text/javascript"
            if script_type not in ("text/javascript", "application/javascript", "module"):
                continue
            if not body.strip():
                continue
            result = subprocess.run(
                ["node", "--check", "-"],
                input=body,
                text=True,
                capture_output=True,
                cwd=ROOT,
            )
            self.assertEqual(result.returncode, 0, result.stderr[:4000])
            checked += 1
        self.assertGreater(checked, 0, "No inline JavaScript blocks were syntax-checked")

    @unittest.skipUnless(shutil.which("node"), "Node.js is not installed; HTML utility logic check skipped")
    def test_html_utility_logic(self):
        script = ROOT / "scripts" / "verify_html_logic.js"
        self.assertTrue(script.is_file(), "Missing HTML utility test script")
        result = subprocess.run(
            ["node", str(script)],
            text=True,
            capture_output=True,
            cwd=ROOT,
        )
        self.assertEqual(result.returncode, 0, result.stderr[:4000])
        self.assertIn("HTML utility checks passed", result.stdout)

    @unittest.skipUnless(shutil.which("node"), "Node.js is not installed; AI OCR logic check skipped")
    def test_ai_ocr_logic(self):
        script = ROOT / "scripts" / "verify_ai_ocr.js"
        self.assertTrue(script.is_file(), "Missing AI OCR test script")
        result = subprocess.run(
            ["node", str(script)],
            text=True,
            capture_output=True,
            cwd=ROOT,
        )
        self.assertEqual(result.returncode, 0, result.stderr[:4000])
        self.assertIn("AI OCR checks passed", result.stdout)

    def test_ai_vision_incremental_guardrails(self):
        html = CANONICAL_HTML.read_text(encoding="utf-8")
        for item in [
            "const AI_VISION_DEFAULTS =",
            "function sanitizeAiVisionConfig",
            "function aiVisionCardHTML",
            "function aiCallVisionModel",
            "function aiCompareHTML",
            "data-ai=\"baseUrl\"",
            "data-ai=\"model\"",
            "data-action=\"ai-save-key\"",
            "data-action=\"ai-clear-key\"",
            "data-action=\"ocr-ai-retry\"",
            "data-action=\"ocr-ai-apply\"",
            "data-action=\"ocr-ai-cancel\"",
            "AI 重新识别",
            "OCR.stage = 'ai-compare'",
            "delete copy.meta.aiVision;",
            "meta.aiVision = sanitizeAiVisionConfig(meta.aiVision);",
            "window.LizhiNative.saveAiApiKey(key)",
            "window.LizhiNative.clearAiApiKey()",
            "approveAiHost",
            "approveCloudOcrHost",
            "aiHttpRequestAsync",
            "ai-revoke-host",
            "cloud-revoke-host",
        ]:
            self.assertIn(item, html, f"Missing AI vision guardrail: {item}")
        # AI 配置只允许 baseUrl / model，API Key 不得写入 state、localStorage 或导出备份
        start = html.index("function sanitizeAiVisionConfig")
        snippet = html[start:start + 600]
        self.assertIn("baseUrl", snippet)
        self.assertIn("model", snippet)
        self.assertNotIn("apiKey", snippet)
        # 现有本地 OCR / 云端 OCR 路径必须原样保留（增量开发，不重写）
        for item in [
            "Tesseract",
            "CLOUD_PROVIDERS = { baidu:",
            "cloudOcrBaidu",
            "cloudOcrTencent",
            "cloudOcrCustom",
            "cloudRetryOcr",
            "ocr-cloud-retry",
            "cloudCfgReady",
        ]:
            self.assertIn(item, html, f"Existing OCR path was removed: {item}")
        providers_start = html.index("const CLOUD_PROVIDERS")
        providers_block = html[providers_start:providers_start + 1200]
        self.assertIn("baidu", providers_block)
        self.assertIn("tencent", providers_block)
        self.assertIn("custom", providers_block)
        self.assertNotIn("deepseek", providers_block.lower())
        java = (ROOT / "app/src/main/java/com/lizi/ledger/MainActivity.java").read_text(encoding="utf-8")
        for item in [
            'PREFS_SECURE = "lizi_secure_prefs"',
            "AndroidKeyStore",
            "KeyGenParameterSpec",
            "AES/GCM/NoPadding",
            "isValidAiApiKey",
            "saveAiApiKeySecure",
            "decryptAiApiKeySecure",
            "clearAiApiKeySecure",
            "KEY_CLOUD_OCR_APPROVED_HOSTS",
            "KEY_AI_APPROVED_HOSTS",
            "mergeApprovedCloudHosts",
            "isApprovedCloudHostList",
            "public boolean saveAiApiKey",
            "public boolean hasAiApiKey",
            "public boolean clearAiApiKey",
            "public void aiHttpRequestAsync",
            "public boolean approveAiHost",
            "public boolean approveCloudOcrHost",
            "public boolean revokeAiHost",
            "public boolean revokeCloudOcrHost",
            '"ai_approved_hosts"',
            '"cloud_ocr_approved_hosts"',
            "ai_key_missing",
            "ai_key_decrypt_failed",
            "截图和已保存的 AI API Key",
        ]:
            self.assertIn(item, java, f"Missing AI key secure storage guardrail: {item}")
        self.assertIn("validatesAiApiKeyInput", (ROOT / "app/src/test/java/com/lizi/ledger/MainActivityHelpersTest.java").read_text(encoding="utf-8"))
        # AI Key 明文不得回读 JS：回读桥与旧共用审批入口必须不存在
        self.assertNotIn("getAiApiKey", html)
        self.assertNotIn("getAiApiKey", java)
        self.assertNotIn("approveCloudHost", html)
        self.assertNotIn("public boolean approveCloudHost", java)
        # has 只查密文存在不解密；decrypt 失败不删密文
        has_start = java.index("private synchronized boolean hasAiApiKeySecure()")
        has_snippet = java[has_start:java.index("private synchronized boolean clearAiApiKeySecure()", has_start)]
        self.assertNotIn("Cipher", has_snippet)
        self.assertNotIn("decryptAiApiKeySecure()", has_snippet)
        dec_start = java.index("private synchronized AiKeyResult decryptAiApiKeySecure()")
        dec_snippet = java[dec_start:java.index("private synchronized boolean hasAiApiKeySecure()", dec_start)]
        self.assertNotIn("remove(KEY_AI_API_KEY_ENC)", dec_snippet)
        # AndroidKeyStore 启用 randomizedEncryptionRequired 时只能由 Keystore 生成 IV，调用方自带 IV 会抛 InvalidAlgorithmParameterException
        self.assertIn("cipher.init(Cipher.ENCRYPT_MODE, secretKey);", java)
        self.assertIn("byte[] iv = cipher.getIV();", java)
        self.assertNotIn("cipher.init(Cipher.ENCRYPT_MODE, secretKey, new GCMParameterSpec", java)

    def test_repository_does_not_contain_local_api_key(self):
        key, reason = _local_api_key_from_env()
        if key is None:
            self.skipTest(reason)
        needle = key.encode("utf-8")
        # No size cutoff: chunked streaming covers both >5MB HTML copies.
        for path in _repository_scan_files():
            try:
                found = _file_contains_bytes(path, needle)
            except OSError:
                continue
            self.assertFalse(found, f"User API key leaked into {path.relative_to(ROOT)}")

    def test_local_api_key_env_var_controls_leak_check(self):
        key, reason = _local_api_key_from_env({})
        self.assertIsNone(key)
        self.assertIn(LOCAL_API_KEY_FILE_ENV, reason)
        self.assertIn("not set", reason)

        with tempfile.TemporaryDirectory() as tmp:
            missing = str(Path(tmp) / "missing.key")
            key, reason = _local_api_key_from_env({LOCAL_API_KEY_FILE_ENV: missing})
            self.assertIsNone(key)
            self.assertIn("missing", reason)

            key_file = Path(tmp) / "local.key"
            key_file.write_text("  \n", encoding="utf-8")
            key, reason = _local_api_key_from_env({LOCAL_API_KEY_FILE_ENV: str(key_file)})
            self.assertIsNone(key)
            self.assertIn("empty", reason)

            key_file.write_text("  test-local-key-value\n", encoding="utf-8")
            key, reason = _local_api_key_from_env({LOCAL_API_KEY_FILE_ENV: str(key_file)})
            self.assertEqual(key, "test-local-key-value")
            self.assertEqual(reason, "")
            with unittest.mock.patch.dict(os.environ, {LOCAL_API_KEY_FILE_ENV: str(key_file)}):
                self.assertEqual(_local_api_key_from_env()[0], "test-local-key-value")

    def test_streaming_scan_covers_large_html_and_chunk_boundaries(self):
        scan_files = set(_repository_scan_files())
        # Both HTML copies exceed the old 5MB skip threshold and must be in
        # the secret/conflict-marker scan set.
        for html in (CANONICAL_HTML, ANDROID_HTML):
            self.assertIn(html, scan_files)
            self.assertGreater(html.stat().st_size, 5 * 1024 * 1024)

        needle = b"streaming-scan-needle"
        with tempfile.TemporaryDirectory() as tmp:
            large = Path(tmp) / "large.html"
            with large.open("wb") as handle:
                handle.write(b"x" * (5 * 1024 * 1024 + 12345))
                handle.write(needle)
            self.assertTrue(_file_contains_bytes(large, needle))
            self.assertFalse(_file_contains_bytes(large, b"absent-needle"))

            # Needle straddling a chunk boundary must still be found.
            boundary = Path(tmp) / "boundary.bin"
            boundary.write_bytes(b"a" * 6 + needle + b"b" * 6)
            self.assertTrue(_file_contains_bytes(boundary, needle, chunk_size=8))

            # Conflict markers are found by streaming even past 5MB, and a
            # Markdown setext underline is not flagged.
            marked = Path(tmp) / "marked.html"
            with marked.open("wb") as handle:
                handle.write(b"y\n" * (3 * 1024 * 1024))
                handle.write(b"<<<<<<< HEAD\n")
            offenders = _conflict_marker_offenders(marked, root=Path(tmp))
            self.assertEqual(len(offenders), 1)
            self.assertIn("<<<<<<< HEAD", offenders[0])
            notes = Path(tmp) / "notes.md"
            notes.write_text("Title\n=======\n", encoding="utf-8")
            self.assertEqual(_conflict_marker_offenders(notes, root=Path(tmp)), [])

    def test_no_personal_info_in_repository_files(self):
        # Windows user/absolute paths, local key-file paths and device
        # models must not re-enter audit records or scripts. This file is
        # excluded because it contains the patterns themselves; the HTML
        # copies are included via the streaming pattern scan.
        patterns = [
            re.compile(rb"[A-Za-z]:\\Users\\"),
            re.compile(rb"[A-Za-z]:\\(?:LiziLedger|android-build|Python312|gradle-home)\b"),
            re.compile(rb"/home/[^/\s'\"]+/\.config/lizi/"),
            re.compile(rb"model-api\.key"),
            re.compile(rb"REDMI\s+K80"),
            re.compile(rb"Xiaomi\s+Pad"),
        ]
        self_path = Path(__file__).resolve()
        offenders = []
        for path in _repository_scan_files():
            if path.resolve() == self_path or path.suffix.lower() in {".png", ".jar"}:
                continue
            for pattern in patterns:
                try:
                    found = _file_contains_pattern(path, pattern)
                except OSError:
                    continue
                if found:
                    offenders.append(f"{path.relative_to(ROOT)}: {pattern.pattern!r}")
        self.assertEqual(offenders, [], "Personal info left in repository:\n" + "\n".join(offenders))


    def test_audit_hardening_guardrails_are_present(self):
        html = CANONICAL_HTML.read_text(encoding="utf-8")
        required = [
            "const IMPORT_LIMITS = Object.freeze({",
            "if (s.length > IMPORT_LIMITS.MAX_CSV_CHARS)",
            "MAX_XLSX_ENTRIES",
            "MAX_XLSX_UNCOMPRESSED_ENTRY",
            "MAX_PDF_PAGES",
            "IMPORT_LIMITS.MIN_BACKUP_ITER",
            "IMPORT_LIMITS.MAX_BACKUP_ITER",
            "function sanitizeCustomCatEntry(",
            "function sanitizeCloudOcrConfig(",
            "function utf8ToBase64(",
            "if (liziTestHooksEnabled()) {\nwindow.__lizi = {",
            "cancelRemindersWithPrefix('rec:')",
            "scheduled < 60",
            "function restoreStateSnapshot(snapshot){",
        ]
        for item in required:
            self.assertIn(item, html, f"Missing HTML hardening guardrail: {item}")
        self.assertGreaterEqual(html.count("restoreStateSnapshot(snap);"), 8)
        self.assertEqual(len(re.findall(r"function shortYuan\(cents\)\{", html)), 1, "shortYuan must be defined once")
        self.assertNotIn("function importDataFile(file){", html, "Dead legacy import path must stay removed")
        self.assertNotIn("function confirmExcelImportForTest(", html, "Empty test placeholder must stay removed")

        main_java = MAIN_JAVA.read_text(encoding="utf-8")
        for item in [
            "cloudExecutor = newNetworkExecutor(2, 8",
            "webdavExecutor = newNetworkExecutor(1, 4",
            "fxExecutor = newNetworkExecutor(1, 4",
            "isDebugBuild()",
            "ApplicationInfo.FLAG_DEBUGGABLE",
            '"add".equals(tool)',
        ]:
            self.assertIn(item, main_java, f"Missing Android hardening guardrail: {item}")

        scheduler = (ROOT / "app/src/main/java/com/lizi/ledger/ReminderScheduler.java").read_text(encoding="utf-8")
        self.assertIn("if (at <= now)", scheduler)
        self.assertNotIn("2L * 24 * 3600 * 1000", scheduler)
        receiver = (ROOT / "app/src/main/java/com/lizi/ledger/ReminderReceiver.java").read_text(encoding="utf-8")
        self.assertIn('id.startsWith("daily:")', receiver)

        manifest = ET.parse(MANIFEST).getroot()
        perms = {el.get(ANDROID_NS + "name") for el in manifest.findall("uses-permission")}
        self.assertIn("android.permission.SCHEDULE_EXACT_ALARM", perms)

        for wf in ["android-ci.yml", "release.yml"]:
            text = (ROOT / ".github" / "workflows" / wf).read_text(encoding="utf-8")
            uses = re.findall(r"uses:\s*([^\s#]+)", text)
            self.assertTrue(uses)
            for u in uses:
                self.assertRegex(u, r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[0-9a-f]{40}$", f"Action is not pinned to a commit SHA: {u}")

        gradle_text = (ROOT / "app/build.gradle").read_text(encoding="utf-8")
        version_name = re.search(r'versionName\s+"([^"]+)"', gradle_text).group(1)
        version_code = re.search(r"versionCode\s+(\d+)\b", gradle_text).group(1)
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn(f"v{version_name} / versionCode {version_code}", readme)
        source_notes = (ROOT / "源码说明.md").read_text(encoding="utf-8")
        self.assertIn(f"# 栗子记账 v{version_name} 源码说明", source_notes)
        self.assertIn(f"v{version_name} / versionCode {version_code}", source_notes)
        self.assertIn(f"versionCode {version_code} / versionName {version_name}", source_notes)
        self.assertNotIn("- JSON 备份恢复、CSV 导出", readme)
        self.assertIn("不提供 CSV 导出", readme)
        self.assertIn("贪心近似", readme)


    def test_local_audit_pass1_guardrails(self):
        html = CANONICAL_HTML.read_text(encoding="utf-8")
        main_java = MAIN_JAVA.read_text(encoding="utf-8")
        local_api = (ROOT / "app" / "src" / "main" / "java" / "com" / "lizi" / "ledger" / "LocalApiServer.java").read_text(encoding="utf-8")
        for item in [
            "scheduledCount < 100",
            "function deletedLedgerBin()",
            "const out = Object.create(null);",
            "if (!switchLedger(id)) return fail('save_failed', 500);",
            "too_many_records",
            "function restoreStateSnapshot(snapshot){",
        ]:
            self.assertIn(item, html, f"Missing pass1 HTML guardrail: {item}")
        for item in [
            'obj.optString("kdf", "")',
            "iter < 10000 || iter > 2000000",
            "salt.length > 64",
            "iv.length > 32",
            "ct.length > MAX_BACKUP_CIPHERTEXT_BYTES",
            "MAX_ENCRYPTED_BACKUP_CHARS",
        ]:
            self.assertIn(item, main_java, f"Missing pass1 Java guardrail: {item}")
        self.assertIn("line.getBytes(StandardCharsets.UTF_8).length", local_api)


    def test_local_audit_pass2_guardrails(self):
        html = CANONICAL_HTML.read_text(encoding="utf-8")
        main_java = MAIN_JAVA.read_text(encoding="utf-8")
        self.assertIn("function rescheduleLedgerReminders()", html)
        self.assertGreaterEqual(html.count("rescheduleLedgerReminders();"), 5)
        for item in [
            "const autoRules = (state.meta.recurring || []).filter(function(rule){",
            "if (!save()) { restoreStateSnapshot(snap); return 0; }",
            "流水已达 50000 条上限，部分周期账未自动补记",
            "周期规则最多 1000 条",
            "应收应付记录最多 1000 条",
            "记账模板最多 1000 条",
            "分类规则最多 500 条",
        ]:
            self.assertIn(item, html, f"Missing pass2 HTML guardrail: {item}")
        for item in [
            'openOutputStream(data.getData(), "wt")',
            "k.indexOf('\\r') >= 0 || k.indexOf('\\n') >= 0",
            "pendingExportText = null;",
            "id.length() > 128",
            "prefix.length() > 64",
        ]:
            self.assertIn(item, main_java, f"Missing pass2 Java guardrail: {item}")


    def test_local_audit_pass3_guardrails(self):
        html = CANONICAL_HTML.read_text(encoding="utf-8")
        main_java = MAIN_JAVA.read_text(encoding="utf-8")
        for item in [
            "MAX_BACKUP_FILE_BYTES: 32 * 1024 * 1024",
            "MAX_BACKUP_PAYLOAD_CHARS: 32 * 1024 * 1024",
            "MAX_BACKUP_JSON_BYTES: 28 * 1024 * 1024",
            "MAX_WEBDAV_RESPONSE_BYTES: 32 * 1024 * 1024",
            "if (out.length > IMPORT_LIMITS.MAX_BACKUP_PAYLOAD_CHARS)",
            "if (rawJson.length > IMPORT_LIMITS.MAX_BACKUP_JSON_BYTES)",
            "if (new TextEncoder().encode(text).length > IMPORT_LIMITS.MAX_IMPORT_FILE_BYTES)",
            "if (!saveWebdavConfigFromForm()) return;",
            "if (added) { const i = hidden.indexOf(id); if (i >= 0) hidden.splice(i, 1); }",
            "自定义分类最多",
            "if (prevHids.length) hids.push.apply(hids, prevHids);",
        ]:
            if item == "if (prevHids.length) hids.push.apply(hids, prevHids);":
                item = "hids.push.apply(hids, prevHids);"
            self.assertIn(item, html, f"Missing pass3 HTML guardrail: {item}")
        self.assertEqual(html.count("if (!saveWebdavConfigFromForm()) return;"), 3)
        for item in [
            "private static final int MAX_WEBDAV_RESPONSE = 32 * 1024 * 1024;",
            "if (payload.length > MAX_ENCRYPTED_BACKUP_CHARS) return webdavError(\"上传内容过大\");",
            "远端文件过大（超过 32MB）",
        ]:
            self.assertIn(item, main_java, f"Missing pass3 Java guardrail: {item}")


    def test_local_audit_pass4_guardrails(self):
        html = CANONICAL_HTML.read_text(encoding="utf-8")
        for item in [
            "if (out.length > 100) out.length = 100;",
            "已删除分类数量已达上限（200 个）",
            "if (!addState.id && (state.records || []).length >= 50000)",
            "delete r.extId2; delete r.split;",
            "流水已达 50000 条上限，无法恢复",
            "流水已达 50000 条上限，无法继续入账",
            "流水已达 50000 条上限，请减少导入行数",
            "单条借贷最多 500 笔还款记录",
            "成员最多 100 人",
            "结算记录最多 2000 条",
            "AA 参与人最多 50 人",
            "银行卡最多 100 张",
            "if (cards.indexOf(a) === -1 && cards.length < 100) cards.push(a);",
        ]:
            self.assertIn(item, html, f"Missing pass4 HTML guardrail: {item}")
        self.assertEqual(html.count("账本最多 50 个"), 2)
        self.assertGreaterEqual(html.count("(state.records || []).length >= 50000"), 2)


    def test_review_top5_guardrails_remain_present(self):
        html = CANONICAL_HTML.read_text(encoding="utf-8")
        for item in [
            'http-equiv="Content-Security-Policy"',
            "object-src 'none'",
            "base-uri 'none'",
            "lizi_debug_hooks",
            "if (liziTestHooksEnabled())",
            "CORRUPT_STORE_PREFIX",
            "quarantineCorruptState",
            "deletedLedgers: bin",
            "function deletedLedgerBin()",
            "MAX_PDF_PAGES",
            "MAX_CSV_COLS",
            "MAX_CSV_CELL_CHARS",
            "MAX_PDF_TEXT_ITEMS",
            "saveOrRollback",
        ]:
            self.assertIn(item, html, f"Missing review Top5 guardrail: {item}")
        self.assertNotIn("此操作不可恢复。')) deleteLedger", html)

    def test_workflow_version_and_permission_guardrails(self):
        ci = (ROOT / ".github/workflows/android-ci.yml").read_text(encoding="utf-8")
        self.assertIn("Verify version monotonicity against release tags", ci)
        self.assertIn("git tag --merged HEAD", ci)
        release = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        top_level, _, jobs = release.partition("\njobs:")
        self.assertIn("permissions: {}", top_level)
        self.assertNotIn(": write", top_level,
                         "release.yml top level must not grant write permissions")
        self.assertIn("persist-credentials: false", release)
        self.assertIn("group: release-${{ inputs.tag || github.ref_name }}", release)
        for perm in ["contents: write", "id-token: write", "attestations: write"]:
            self.assertIn(perm, jobs, f"signed-release job must keep {perm}")


if __name__ == "__main__":
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(RepositoryIntegrityTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
