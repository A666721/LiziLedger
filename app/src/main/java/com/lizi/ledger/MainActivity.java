package com.lizi.ledger;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.Settings;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.speech.RecognizerIntent;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.Key;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

public class MainActivity extends Activity {
    private static final int REQ_CHOOSER = 1001;
    private static final int REQ_EXPORT = 1002;
    private static final int REQ_VOICE = 1003;
    private static final int REQ_NOTIFY = 1004;
    private static final String ASSET_URL = "file:///android_asset/index.html";
    private static final String PREFS = "lizi_prefs";
    private static final String PREFS_SECURE = "lizi_secure_prefs";
    private static final String KEY_AI_API_KEY_ENC = "ai_model_api_key_enc";
    private static final String AI_KEYSTORE_ALIAS = "lizi_ai_model_api_key";
    private static final int MAX_AI_API_KEY_CHARS = 4096;
    private static final String KEY_UI_THEME_DARK = "ui_theme_dark";
    private static final String KEY_CLOUD_OCR_APPROVED_HOSTS = "cloud_ocr_approved_hosts";
    private static final String KEY_AI_APPROVED_HOSTS = "ai_approved_hosts";
    // 旧版 AI 与自定义云端 OCR 共用的审批槽（单值 + v1.12.0 列表）：弹窗未
    // 披露发送 AI Key，升级后只迁移到云端 OCR 列表，AI 用途须重新批准。
    private static final String KEY_LEGACY_CLOUD_CUSTOM_HOST = "cloud_custom_host";
    private static final String KEY_LEGACY_CLOUD_APPROVED_HOSTS = "cloud_approved_hosts";
    private static final String KEY_WEBDAV_HOST = "webdav_host";
    private static final String KEY_WIDGET_SUMMARY = "widget_summary";
    private static final String ENC_PREFIX = "LIZI-ENC1:";
    private static final int PBKDF2_ITER = 120000;
    private static final int MAX_CLOUD_RESPONSE = 2 * 1024 * 1024;
    private static final int MAX_WEBDAV_RESPONSE = 32 * 1024 * 1024;
    private static final int MAX_ENCRYPTED_BACKUP_CHARS = 32 * 1024 * 1024;
    private static final int MAX_ENCRYPTED_BACKUP_JSON_BYTES = 28 * 1024 * 1024;
    private static final int MAX_BACKUP_CIPHERTEXT_BYTES = 20 * 1024 * 1024;
    private static final int MAX_FX_RESPONSE = 256 * 1024;
    private static final String[] FX_PROVIDER_IDS = {
        "frankfurter", "erapi", "currencyapi", "currencyapi_cdn"
    };
    private static final String[] FX_PROVIDER_HOSTS = {
        "api.frankfurter.dev", "open.er-api.com", "latest.currency-api.pages.dev", "cdn.jsdelivr.net"
    };
    private static final String[] FX_PROVIDER_URLS = {
        "https://api.frankfurter.dev/v1/latest?base=CNY",
        "https://open.er-api.com/v6/latest/CNY",
        "https://latest.currency-api.pages.dev/v1/currencies/cny.json",
        "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/cny.json"
    };
    static final String ACTION_WIDGET_ADD = "com.lizi.ledger.ACTION_WIDGET_ADD";
    static final String ACTION_OPEN_TOOL = "com.lizi.ledger.ACTION_OPEN_TOOL";
    static final String ACTION_OPEN_APP = "com.lizi.ledger.ACTION_OPEN_APP";
    static final String EXTRA_TOOL = "open_tool";
    private static final Set<String> FIXED_CLOUD_HOSTS = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList("aip.baidubce.com", "ocr.tencentcloudapi.com")));

    private WebView webView;
    private View rootView;
    private volatile boolean systemDarkMode = false;
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;
    private String pendingExportText;
    private String pendingExportOkMsg;
    private boolean pageLoaded = false;
    private boolean pendingOpenAdd = false;
    private String pendingOpenTool = "";
    private final ResponseCache cloudResponses = new ResponseCache(64);
    private final ResponseCache webdavResponses = new ResponseCache(64);
    private final ResponseCache fxResponses = new ResponseCache(64);
    private final ThreadPoolExecutor cloudExecutor = newNetworkExecutor(2, 8, "lizi-cloud-");
    private final ThreadPoolExecutor webdavExecutor = newNetworkExecutor(1, 4, "lizi-webdav-");
    private final ThreadPoolExecutor fxExecutor = newNetworkExecutor(1, 4, "lizi-fx-");

    private static ThreadPoolExecutor newNetworkExecutor(int threads, int queueSize, final String namePrefix) {
        return new ThreadPoolExecutor(
                threads, threads, 30L, TimeUnit.SECONDS,
                new ArrayBlockingQueue<Runnable>(queueSize),
                new ThreadFactory() {
                    private int index = 0;
                    @Override public Thread newThread(Runnable r) {
                        Thread t = new Thread(r, namePrefix + (++index));
                        t.setDaemon(true);
                        return t;
                    }
                },
                new ThreadPoolExecutor.AbortPolicy());
    }
    private LocalApiServer apiServer;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ReminderReceiver.ensureChannel(this);
        handleLaunchIntent(getIntent());
        Window win = getWindow();
        int initialUiMode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        systemDarkMode = initialUiMode == Configuration.UI_MODE_NIGHT_YES;
        boolean initialDark = getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(
                KEY_UI_THEME_DARK, systemDarkMode);
        int initialBg = initialDark ? 0xFF000000 : 0xFFFFFFFF;
        win.setStatusBarColor(initialBg);
        win.setNavigationBarColor(initialBg);
        win.setNavigationBarContrastEnforced(false);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(initialBg);
        rootView = root;
        webView = new WebView(this);
        webView.setBackgroundColor(initialBg);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Android 15（targetSdk 35）默认强制 edge-to-edge：内容绘制到状态栏/导航栏/刘海下方。
            // WebView 会忽略自身 padding，因此由外层 FrameLayout 承担 WindowInsets 内边距，
            // 并在软键盘弹出时缩进底部避免输入框被遮挡。
            win.setDecorFitsSystemWindows(false);
            WindowInsetsController controller = win.getInsetsController();
            if (controller != null) {
                int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(initialDark ? 0 : lightBars, lightBars);
            }
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars()
                                | WindowInsets.Type.displayCutout()
                                | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        } else {
            win.getDecorView().setSystemUiVisibility(initialDark ? 0 :
                    (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR));
        }
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        // 只允许加载 App 内置资源；云端 OCR 走下方的原生 HTTPS 桥，不再放开 file:// 跨域权限
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setLoadWithOverviewMode(false);
        s.setUseWideViewPort(true);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
                String url = u.toString();
                if (scheme.equals("http") || scheme.equals("https")) {
                    return blockedResponse();
                }
                if (scheme.equals("file") && !url.startsWith("file:///android_asset/")) {
                    return blockedResponse();
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                runPendingWebAction();
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
                if (ASSET_URL.equals(u.toString())) return false;
                if (scheme.equals("http") || scheme.equals("https")) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                }
                // 拦截其余所有页面内跳转，只保留本应用内置页面
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) {
                    try { fileCallback.onReceiveValue(null); } catch (Exception ignored) {}
                }
                fileCallback = callback;
                return openChooser(params);
            }
        });

        webView.addJavascriptInterface(new Bridge(), "LizhiNative");
        setContentView(root);
        webView.loadUrl(ASSET_URL);
    }

    private void handleLaunchIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (ACTION_WIDGET_ADD.equals(action)) {
            pendingOpenAdd = true;
            pendingOpenTool = "";
        } else if (ACTION_OPEN_TOOL.equals(action)) {
            String tool = intent.getStringExtra(EXTRA_TOOL);
            if (tool != null && !tool.isEmpty()) {
                pendingOpenTool = tool;
                pendingOpenAdd = false;
            }
        }
    }

    private void runPendingWebAction() {
        if (!pageLoaded || webView == null) return;
        if (pendingOpenAdd) {
            pendingOpenAdd = false;
            webView.evaluateJavascript("window.__liziOpenAdd&&window.__liziOpenAdd()", null);
        } else if (pendingOpenTool != null && !pendingOpenTool.isEmpty()) {
            String tool = pendingOpenTool;
            pendingOpenTool = "";
            String js = "add".equals(tool)
                    ? "window.__liziOpenAdd&&window.__liziOpenAdd()"
                    : "window.__liziOpenTool&&window.__liziOpenTool(" + JSONObject.quote(tool) + ")";
            webView.evaluateJavascript(js, null);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleLaunchIntent(intent);
        runPendingWebAction();
    }

    private void evaluateRefreshNotify() {
        if (webView != null && pageLoaded) {
            webView.evaluateJavascript("window.__liziRefreshNotify&&window.__liziRefreshNotify()", null);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIFY) {
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            Toast.makeText(this, granted ? "通知权限已开启" : "通知权限未开启", Toast.LENGTH_SHORT).show();
            evaluateRefreshNotify();
        }
    }

    private WebResourceResponse blockedResponse() {
        return new WebResourceResponse(
                "text/plain", "utf-8", 403, "Forbidden",
                Collections.<String, String>emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private boolean openChooser(WebChromeClient.FileChooserParams params) {
        try {
            String[] accepts = params.getAcceptTypes();
            String first = (accepts != null && accepts.length > 0 && accepts[0] != null) ? accepts[0] : "";
            boolean imageOnly = first.startsWith("image/") || first.equals(".jpg") || first.equals(".png");
            boolean multiple = params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;
            Intent content = new Intent(Intent.ACTION_GET_CONTENT);
            content.addCategory(Intent.CATEGORY_OPENABLE);
            content.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (multiple) {
                content.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            }
            if (imageOnly) {
                content.setType("image/*");
            } else {
                // 备份 JSON、Excel(.xlsx/.xls)、CSV 模板等都可能从这里选：不限制 MIME，全部文件都显示（避免个别机型把 xlsx 过滤掉）
                content.setType("*/*");
            }
            Intent chooser = Intent.createChooser(content, imageOnly ? "选择图片" : "选择文件");
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (multiple) chooser.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            if (imageOnly && params.isCaptureEnabled()) {
                cameraUri = createCameraUri();
                if (cameraUri != null) {
                    Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    cam.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
                    cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{cam});
                }
            }
            startActivityForResult(chooser, REQ_CHOOSER);
            return true;
        } catch (Exception e) {
            if (cameraUri != null) {
                try { getContentResolver().delete(cameraUri, null, null); } catch (Exception ignored) {}
                cameraUri = null;
            }
            fileCallback = null;
            Toast.makeText(this, "无法打开文件选择器", Toast.LENGTH_SHORT).show();
            return false;
        }
    }

    private Uri createCameraUri() {
        try {
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.Images.Media.DISPLAY_NAME, "lizi_" + System.currentTimeMillis() + ".jpg");
            cv.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
            cv.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/栗子记账");
            return getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
        } catch (Exception e) {
            return null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_NOTIFY) {
            evaluateRefreshNotify();
            return;
        }
        if (requestCode == REQ_VOICE) {
            if (resultCode == RESULT_OK && data != null && webView != null) {
                ArrayList<String> results = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                if (results != null && !results.isEmpty()) {
                    String text = results.get(0);
                    if (text != null && !text.trim().isEmpty()) {
                        webView.evaluateJavascript(
                                "window.__liziVoiceInput&&window.__liziVoiceInput(" + JSONObject.quote(text) + ")",
                                null);
                    } else {
                        Toast.makeText(this, "没有听清，请再说一次", Toast.LENGTH_SHORT).show();
                    }
                } else {
                    Toast.makeText(this, "没有听清，请再说一次", Toast.LENGTH_SHORT).show();
                }
            }
            return;
        }
        if (requestCode == REQ_CHOOSER) {
            if (fileCallback == null) return;
            Uri[] results = null;
            Uri cam = cameraUri;
            Uri picked = (data != null) ? data.getData() : null;
            ClipData clip = (data != null) ? data.getClipData() : null;
            if (resultCode == RESULT_OK) {
                if (clip != null && clip.getItemCount() > 0) {
                    ArrayList<Uri> many = new ArrayList<>();
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        Uri u = clip.getItemAt(i).getUri();
                        if (u != null) many.add(u);
                    }
                    if (!many.isEmpty()) results = many.toArray(new Uri[0]);
                }
                if (results == null && picked != null) results = new Uri[]{picked};
                if (results == null && cam != null) results = new Uri[]{cam};
            }
            if (cam != null && (results == null || results.length == 0 || !cam.equals(results[0]))) {
                try { getContentResolver().delete(cam, null, null); } catch (Exception ignored) {}
            }
            cameraUri = null;
            fileCallback.onReceiveValue(results);
            fileCallback = null;
            return;
        }
        if (requestCode == REQ_EXPORT) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null && pendingExportText != null) {
                OutputStream os = null;
                try {
                    try {
                        os = getContentResolver().openOutputStream(data.getData(), "wt");
                    } catch (Exception e) {
                        os = getContentResolver().openOutputStream(data.getData());
                    }
                    if (os != null) {
                        os.write(pendingExportText.getBytes(StandardCharsets.UTF_8));
                        os.flush();
                        Toast.makeText(this, pendingExportOkMsg != null ? pendingExportOkMsg : "文件已保存", Toast.LENGTH_SHORT).show();
                    } else {
                        Toast.makeText(this, "保存失败：无法写入所选位置", Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception e) {
                    Toast.makeText(this, "保存失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                } finally {
                    if (os != null) { try { os.close(); } catch (Exception ignored) {} }
                }
            }
            pendingExportText = null;
            pendingExportOkMsg = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView == null) { super.onBackPressed(); return; }
        webView.evaluateJavascript(
                "(function(){try{return (window.__liziBack&&window.__liziBack())?'1':'0';}catch(e){return '0';}})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        boolean handled = value != null && value.contains("1");
                        if (handled) return;
                        if (webView != null && webView.canGoBack()) webView.goBack();
                        else MainActivity.super.onBackPressed();
                    }
                });
    }

    @Override
    protected void onDestroy() {
        pendingExportText = null;
        pendingExportOkMsg = null;
        if (fileCallback != null) {
            try { fileCallback.onReceiveValue(null); } catch (Exception ignored) {}
            fileCallback = null;
        }
        cloudExecutor.shutdownNow();
        webdavExecutor.shutdownNow();
        fxExecutor.shutdownNow();
        cloudResponses.clear();
        webdavResponses.clear();
        fxResponses.clear();
        if (apiServer != null) {
            try { apiServer.stop(); } catch (Exception ignored) {}
            apiServer = null;
        }
        pageLoaded = false;
        if (cameraUri != null) {
            try { getContentResolver().delete(cameraUri, null, null); } catch (Exception ignored) {}
            cameraUri = null;
        }
        if (webView != null) {
            try { webView.stopLoading(); } catch (Exception ignored) {}
            try { webView.removeJavascriptInterface("LizhiNative"); } catch (Exception ignored) {}
            try { webView.setWebChromeClient(null); } catch (Exception ignored) {}
            try { webView.setWebViewClient(null); } catch (Exception ignored) {}
            try { webView.loadUrl("about:blank"); } catch (Exception ignored) {}
            try { webView.clearHistory(); } catch (Exception ignored) {}
            try { webView.removeAllViews(); } catch (Exception ignored) {}
            try { webView.destroy(); } catch (Exception ignored) {}
            webView = null;
        }
        super.onDestroy();
    }

    private interface AsyncRequest {
        String execute();
    }

    private void submitNetworkRequest(final String reqId, final ThreadPoolExecutor executor,
                                      final ResponseCache responses, final String callback,
                                      final AsyncRequest request) {
        Runnable task = new Runnable() {
            @Override public void run() {
                String response;
                try {
                    response = request.execute();
                    if (response == null || response.isEmpty()) {
                        response = "{\"ok\":false,\"error\":\"empty_response\"}";
                    }
                } catch (Exception e) {
                    response = "{\"ok\":false,\"error\":\"request_failed\"}";
                }
                publishNetworkResponse(reqId, responses, callback, response);
            }
        };
        try {
            executor.execute(task);
        } catch (RejectedExecutionException e) {
            publishNetworkResponse(reqId, responses, callback,
                    "{\"ok\":false,\"error\":\"busy\"}");
        }
    }

    private void publishNetworkResponse(final String reqId, final ResponseCache responses,
                                        final String callback, final String response) {
        if (webView == null || isFinishing() || isDestroyed()) return;
        responses.put(reqId, response);
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView == null || isFinishing() || isDestroyed()) return;
                String js = callback + "&&" + callback + "(" + JSONObject.quote(reqId) + ")";
                webView.evaluateJavascript(js, null);
            }
        });
    }

    static String normalizeHost(String raw) {
        String h = raw == null ? "" : raw.trim().toLowerCase(Locale.US);
        if (h.endsWith(".")) h = h.substring(0, h.length() - 1);
        if (h.length() > 253) return "";
        if (!h.matches("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$")) return "";
        return h;
    }

    static String mergeApprovedCloudHosts(String rawList, String rawHost) {
        List<String> out = new ArrayList<>();
        if (rawList != null) {
            for (String part : rawList.split(",")) {
                String n = normalizeHost(part);
                if (!n.isEmpty() && !out.contains(n)) out.add(n);
            }
        }
        String host = normalizeHost(rawHost);
        if (!host.isEmpty() && !out.contains(host)) out.add(host);
        while (out.size() > 16) out.remove(0);
        StringBuilder sb = new StringBuilder();
        for (String h : out) {
            if (sb.length() > 0) sb.append(',');
            sb.append(h);
        }
        return sb.toString();
    }

    static boolean isApprovedCloudHostList(String rawList, String rawHost) {
        String host = normalizeHost(rawHost);
        if (host.isEmpty() || rawList == null) return false;
        for (String part : rawList.split(",")) {
            if (host.equals(normalizeHost(part))) return true;
        }
        return false;
    }

    // aiPurpose=true 时无固定主机豁免，只认 AI 批准列表；false 时固定 OCR
    // 主机或自定义 OCR 批准列表。两个用途互不串用，各自保留多主机列表。
    static boolean hostAllowed(boolean aiPurpose, String host, String approvedHosts) {
        if (host == null || host.isEmpty()) return false;
        if (!aiPurpose && FIXED_CLOUD_HOSTS.contains(host)) return true;
        return isApprovedCloudHostList(approvedHosts, host);
    }

    // 旧共用审批只迁移到云端 OCR 列表（旧弹窗未披露发送 AI Key），并清理残值。
    private void migrateLegacyCloudHosts(SharedPreferences sp) {
        if (!sp.contains(KEY_LEGACY_CLOUD_CUSTOM_HOST)
                && !sp.contains(KEY_LEGACY_CLOUD_APPROVED_HOSTS)) return;
        String list = sp.getString(KEY_CLOUD_OCR_APPROVED_HOSTS, "");
        for (String part : String.valueOf(sp.getString(KEY_LEGACY_CLOUD_APPROVED_HOSTS, "")).split(",")) {
            list = mergeApprovedCloudHosts(list, part);
        }
        list = mergeApprovedCloudHosts(list, sp.getString(KEY_LEGACY_CLOUD_CUSTOM_HOST, ""));
        sp.edit().putString(KEY_CLOUD_OCR_APPROVED_HOSTS, list)
                .remove(KEY_LEGACY_CLOUD_CUSTOM_HOST)
                .remove(KEY_LEGACY_CLOUD_APPROVED_HOSTS).apply();
    }

    private String approvedHostsFor(boolean aiPurpose) {
        SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
        migrateLegacyCloudHosts(sp);
        String v = sp.getString(aiPurpose ? KEY_AI_APPROVED_HOSTS : KEY_CLOUD_OCR_APPROVED_HOSTS, "");
        return v == null ? "" : v;
    }
    }

    static boolean isValidAiApiKey(String raw) {
        if (raw == null) return false;
        String key = raw.trim();
        if (key.isEmpty() || key.length() > MAX_AI_API_KEY_CHARS) return false;
        for (int i = 0; i < key.length(); i++) {
            char ch = key.charAt(i);
            if (ch < 0x21 || ch > 0x7e) return false;
        }
        return true;
    }

    private SecretKey getOrCreateAiKeystoreKeyLocked() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(AI_KEYSTORE_ALIAS)) {
            Key existing = ks.getKey(AI_KEYSTORE_ALIAS, null);
            if (existing instanceof SecretKey) return (SecretKey) existing;
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(
                AI_KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build());
        return kg.generateKey();
    }

    private synchronized boolean saveAiApiKeySecure(String rawKey) {
        String key = rawKey == null ? "" : rawKey.trim();
        if (!isValidAiApiKey(key)) return false;
        try {
            SecretKey secretKey = getOrCreateAiKeystoreKeyLocked();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            // AndroidKeyStore 启用 randomizedEncryptionRequired 后，IV 必须由 Keystore 生成，调用方不能自带 IV。
            cipher.init(Cipher.ENCRYPT_MODE, secretKey);
            byte[] iv = cipher.getIV();
            if (iv == null || iv.length != 12) return false;
            byte[] ct = cipher.doFinal(key.getBytes(StandardCharsets.UTF_8));
            byte[] blob = new byte[iv.length + ct.length];
            System.arraycopy(iv, 0, blob, 0, iv.length);
            System.arraycopy(ct, 0, blob, iv.length, ct.length);
            String enc = Base64.encodeToString(blob, Base64.NO_WRAP);
            return getSharedPreferences(PREFS_SECURE, MODE_PRIVATE).edit()
                    .putString(KEY_AI_API_KEY_ENC, enc).commit();
        } catch (Exception e) {
            return false;
        }
    }

    private enum AiKeyState { OK, MISSING, DECRYPT_FAILED }

    private static final class AiKeyResult {
        final AiKeyState state;
        final String key;
        AiKeyResult(AiKeyState state, String key) { this.state = state; this.key = key; }
    }

    // 解密失败（Keystore 瞬时异常、密文损坏等）绝不删除密文或别名：
    // 恢复靠用户在设置页清除后重存，或直接保存新 Key 覆盖。
    private synchronized AiKeyResult decryptAiApiKeySecure() {
        SharedPreferences sp = getSharedPreferences(PREFS_SECURE, MODE_PRIVATE);
        String enc = sp.getString(KEY_AI_API_KEY_ENC, "");
        if (enc == null || enc.isEmpty()) return new AiKeyResult(AiKeyState.MISSING, "");
        try {
            byte[] blob = Base64.decode(enc, Base64.NO_WRAP);
            if (blob.length < 12 + 16 || blob.length > 8192) {
                return new AiKeyResult(AiKeyState.DECRYPT_FAILED, "");
            }
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (!ks.containsAlias(AI_KEYSTORE_ALIAS)) return new AiKeyResult(AiKeyState.DECRYPT_FAILED, "");
            Key existing = ks.getKey(AI_KEYSTORE_ALIAS, null);
            if (!(existing instanceof SecretKey)) return new AiKeyResult(AiKeyState.DECRYPT_FAILED, "");
            byte[] iv = Arrays.copyOfRange(blob, 0, 12);
            byte[] ct = Arrays.copyOfRange(blob, 12, blob.length);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, (SecretKey) existing, new GCMParameterSpec(128, iv));
            String out = new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
            return isValidAiApiKey(out)
                    ? new AiKeyResult(AiKeyState.OK, out)
                    : new AiKeyResult(AiKeyState.DECRYPT_FAILED, "");
        } catch (Exception e) {
            return new AiKeyResult(AiKeyState.DECRYPT_FAILED, "");
        }
    }

    // 只查密文是否存在，不解密：渲染设置页不触碰 Keystore，
    // 密文损坏时清除入口仍可见，用户可清除后重存。
    private synchronized boolean hasAiApiKeySecure() {
        String enc = getSharedPreferences(PREFS_SECURE, MODE_PRIVATE)
                .getString(KEY_AI_API_KEY_ENC, "");
        return enc != null && !enc.isEmpty();
    }

    private synchronized boolean clearAiApiKeySecure() {
        boolean ok = true;
        try {
            ok = getSharedPreferences(PREFS_SECURE, MODE_PRIVATE).edit()
                    .remove(KEY_AI_API_KEY_ENC).commit();
        } catch (Exception e) {
            ok = false;
        }
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(AI_KEYSTORE_ALIAS)) ks.deleteEntry(AI_KEYSTORE_ALIAS);
        } catch (Exception ignored) {}
        return ok;
    }

    private static String cloudError(String msg) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("error", msg);
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"云端请求失败\"}";
        }
    }

    private static String cloudError(String msg, String code) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("error", msg);
            if (code != null && !code.isEmpty()) o.put("code", code);
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"云端请求失败\"}";
        }
    }

    private String cloudHttpRequestSync(String rawUrl, String method, String headersJson, String body, int timeoutMs) {
        return cloudHttpRequestSync(rawUrl, method, headersJson, body, timeoutMs, false);
    }

    // aiPurpose=true 时：只认 AI 槽批准（无固定主机豁免），忽略 JS 传入的
    // headers，由原生解密 AI Key 并注入 Authorization，JS 不接触明文 Key。
    private String cloudHttpRequestSync(String rawUrl, String method, String headersJson, String body,
                                        int timeoutMs, boolean aiPurpose) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(rawUrl == null ? "" : rawUrl);
            if (!"https".equalsIgnoreCase(url.getProtocol())) return cloudError("仅支持 HTTPS 云端接口");
            String host = normalizeHost(url.getHost());
            if (host.isEmpty()) return cloudError("云端接口地址格式不正确");
            if (url.getPort() != -1 && url.getPort() != 443) return cloudError("仅支持 HTTPS 默认端口");
            if (url.getUserInfo() != null) return cloudError("云端接口地址格式不正确");
            String approved = approvedHostsFor(aiPurpose);
            if (!hostAllowed(aiPurpose, host, approved)) {
                return aiPurpose
                        ? cloudError("未允许访问该 AI 接口地址", "ai_host_not_approved")
                        : cloudError("未允许访问该云端地址", "cloud_host_not_approved");
            }
            String aiApiKey = "";
            if (aiPurpose) {
                // 主机批准通过后才解密 Key，未批准不触碰 Key。
                AiKeyResult kr = decryptAiApiKeySecure();
                if (kr.state == AiKeyState.MISSING) {
                    return cloudError("还没有保存 AI API Key，请先在「设置 → AI 视觉识别」保存", "ai_key_missing");
                }
                if (kr.state != AiKeyState.OK) {
                    return cloudError("已保存的 AI API Key 无法解密（可能因系统安全存储变化），请在「设置 → AI 视觉识别」清除后重新保存", "ai_key_decrypt_failed");
                }
                aiApiKey = kr.key;
>>>>>>> 6597769 (fix: AI Key 原生代发与主机审批按用途分离)
            }
            String m = (method == null ? "GET" : method.trim().toUpperCase(Locale.US));
            if (!m.equals("GET") && !m.equals("POST")) return cloudError("不支持的请求方式");
            int timeout = Math.max(5000, Math.min(timeoutMs <= 0 ? 30000 : timeoutMs, 60000));
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(timeout);
            conn.setReadTimeout(timeout);
            conn.setRequestMethod(m);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/json, text/plain, */*");
            if (aiPurpose) {
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setRequestProperty("Authorization", "Bearer " + aiApiKey);
            } else if (headersJson != null && !headersJson.trim().isEmpty()) {
                try {
                    JSONObject hj = new JSONObject(headersJson);
                    Iterator<String> it = hj.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        if (k == null || k.length() > 128 || k.indexOf(':') >= 0
                                || k.indexOf('\r') >= 0 || k.indexOf('\n') >= 0) continue;
                        if (k.equalsIgnoreCase("Host") || k.equalsIgnoreCase("Connection") || k.equalsIgnoreCase("Content-Length")) continue;
                        String v = hj.optString(k, "");
                        if (v.length() > 4096 || v.indexOf('\r') >= 0 || v.indexOf('\n') >= 0) continue;
                        if (!v.isEmpty()) conn.setRequestProperty(k, v);
                    }
                } catch (Exception ignored) {}
            }
            if ("POST".equals(m)) {
                byte[] payload = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(payload.length);
                OutputStream os = conn.getOutputStream();
                try { os.write(payload); os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
            }
            int status = conn.getResponseCode();
            InputStream is = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
            String text = "";
            if (is != null) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try {
                    byte[] buf = new byte[8192];
                    int n, total = 0;
                    while ((n = is.read(buf)) != -1) {
                        total += n;
                        if (total > MAX_CLOUD_RESPONSE) return cloudError("云端返回内容过大");
                        bos.write(buf, 0, n);
                    }
                    text = bos.toString("UTF-8");
                } finally {
                    try { is.close(); } catch (Exception ignored) {}
                }
            }
            JSONObject ret = new JSONObject();
            ret.put("ok", true);
            ret.put("status", status);
            ret.put("body", text);
            return ret.toString();
        } catch (SocketTimeoutException e) {
            return cloudError("云端识别超时，请稍后再试");
        } catch (Exception e) {
            String msg = e.getMessage();
            return cloudError("网络请求失败：" + (msg == null || msg.isEmpty() ? "请检查网络连接" : msg));
        } finally {
            if (conn != null) { try { conn.disconnect(); } catch (Exception ignored) {} }
        }
    }


    private static String webdavError(String msg) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("error", msg);
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"WebDAV 请求失败\"}";
        }
    }

    private String webdavRequestSync(String rawUrl, String method, String user, String pass,
                                     String body, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(rawUrl == null ? "" : rawUrl);
            if (!"https".equalsIgnoreCase(url.getProtocol())) return webdavError("WebDAV 仅支持 HTTPS");
            String host = normalizeHost(url.getHost());
            if (host.isEmpty()) return webdavError("WebDAV 地址格式不正确");
            if (url.getPort() != -1 && url.getPort() != 443) return webdavError("仅支持 HTTPS 默认端口");
            if (url.getUserInfo() != null) return webdavError("WebDAV 地址格式不正确");
            String approved = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_WEBDAV_HOST, "");
            if (!host.equals(approved)) return webdavError("未允许访问该 WebDAV 地址");
            String m = (method == null ? "GET" : method.trim().toUpperCase(Locale.US));
            if (!m.equals("GET") && !m.equals("PUT") && !m.equals("HEAD") && !m.equals("DELETE")) {
                return webdavError("不支持的请求方式");
            }
            int timeout = Math.max(5000, Math.min(timeoutMs <= 0 ? 45000 : timeoutMs, 60000));
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(timeout);
            conn.setReadTimeout(timeout);
            conn.setRequestMethod(m);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            String uaVersion = getAppVersionName();
            if (uaVersion == null || uaVersion.isEmpty()) uaVersion = "X.Y.Z";
            conn.setRequestProperty("User-Agent", "LiziLedger/" + uaVersion + " (Android)");
            conn.setRequestProperty("Accept", "*/*");
            String u = user == null ? "" : user;
            String p = pass == null ? "" : pass;
            if (!u.isEmpty() || !p.isEmpty()) {
                String creds = u + ":" + p;
                conn.setRequestProperty("Authorization",
                        "Basic " + Base64.encodeToString(creds.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP));
            }
            if (m.equals("PUT")) {
                byte[] payload = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                if (payload.length > MAX_ENCRYPTED_BACKUP_CHARS) return webdavError("上传内容过大");
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(payload.length);
                conn.setRequestProperty("Content-Type", "text/plain; charset=utf-8");
                OutputStream os = conn.getOutputStream();
                try {
                    os.write(payload);
                    os.flush();
                } finally {
                    try { os.close(); } catch (Exception ignored) {}
                }
            }
            int status = conn.getResponseCode();
            InputStream is = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
            String text = "";
            if (is != null) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try {
                    byte[] buf = new byte[8192];
                    int n, total = 0;
                    while ((n = is.read(buf)) != -1) {
                        total += n;
                        if (total > MAX_WEBDAV_RESPONSE) return webdavError("远端文件过大（超过 32MB）");
                        bos.write(buf, 0, n);
                    }
                    text = bos.toString("UTF-8");
                } finally {
                    try { is.close(); } catch (Exception ignored) {}
                }
            }
            JSONObject ret = new JSONObject();
            ret.put("ok", true);
            ret.put("status", status);
            ret.put("body", text);
            return ret.toString();
        } catch (SocketTimeoutException e) {
            return webdavError("请求超时，请检查网络");
        } catch (Exception e) {
            String msg = e.getMessage();
            return webdavError("网络请求失败：" + (msg == null || msg.isEmpty() ? "请检查网络连接" : msg));
        } finally {
            if (conn != null) { try { conn.disconnect(); } catch (Exception ignored) {} }
        }
    }

    private static String fxError(String msg) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("error", msg);
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"汇率请求失败\"}";
        }
    }

    private static String fxProviderUrl(String provider) {
        if (provider == null) return null;
        for (int i = 0; i < FX_PROVIDER_IDS.length; i++) {
            if (FX_PROVIDER_IDS[i].equals(provider)) return FX_PROVIDER_URLS[i];
        }
        return null;
    }

    private static boolean fxIsAllowedHost(String host) {
        if (host == null) return false;
        for (String allowed : FX_PROVIDER_HOSTS) {
            if (allowed.equals(host)) return true;
        }
        return false;
    }

    private String fxRequestSync(String provider) {
        HttpURLConnection conn = null;
        try {
            String target = fxProviderUrl(provider);
            if (target == null) return fxError("未知汇率来源");
            URL url = new URL(target);
            if (!"https".equalsIgnoreCase(url.getProtocol())) return fxError("汇率接口仅支持 HTTPS");
            if (!fxIsAllowedHost(normalizeHost(url.getHost()))) return fxError("汇率接口域名不被允许");
            if (url.getPort() != -1 && url.getPort() != 443) return fxError("汇率接口仅支持 HTTPS 默认端口");
            if (url.getUserInfo() != null) return fxError("汇率接口地址格式不正确");
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(8000);
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            String uaVersion = getAppVersionName();
            if (uaVersion == null || uaVersion.isEmpty()) uaVersion = "X.Y.Z";
            conn.setRequestProperty("User-Agent", "LiziLedger/" + uaVersion + " (Android)");
            conn.setRequestProperty("Accept", "application/json");
            int status = conn.getResponseCode();
            InputStream is = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
            String text = "";
            if (is != null) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try {
                    byte[] buf = new byte[8192];
                    int n, total = 0;
                    while ((n = is.read(buf)) != -1) {
                        total += n;
                        if (total > MAX_FX_RESPONSE) return fxError("汇率响应内容过大");
                        bos.write(buf, 0, n);
                    }
                    text = bos.toString("UTF-8");
                } finally {
                    try { is.close(); } catch (Exception ignored) {}
                }
            }
            JSONObject ret = new JSONObject();
            boolean ok = status >= 200 && status < 300;
            ret.put("ok", ok);
            ret.put("status", status);
            ret.put("provider", provider);
            ret.put("body", text);
            if (!ok) ret.put("error", "汇率服务返回错误");
            return ret.toString();
        } catch (SocketTimeoutException e) {
            return fxError("汇率同步超时，请稍后再试");
        } catch (Exception e) {
            String msg = e.getMessage();
            return fxError("汇率同步失败：" + (msg == null || msg.isEmpty() ? "请检查网络连接" : msg));
        } finally {
            if (conn != null) { try { conn.disconnect(); } catch (Exception ignored) {} }
        }
    }

    private static SecretKeySpec deriveAesKey(String password, byte[] salt, int iterations) throws Exception {
        PBEKeySpec spec = new PBEKeySpec(password.toCharArray(), salt, iterations, 256);
        try {
            SecretKeyFactory skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
            byte[] key = skf.generateSecret(spec).getEncoded();
            return new SecretKeySpec(key, "AES");
        } finally {
            spec.clearPassword();
        }
    }

    private static String encryptBackupPayload(String password, String plain) {
        if (password == null || password.isEmpty() || plain == null) return "";
        try {
            byte[] salt = new byte[16];
            byte[] iv = new byte[12];
            SecureRandom sr = new SecureRandom();
            sr.nextBytes(salt);
            sr.nextBytes(iv);
            SecretKeySpec key = deriveAesKey(password, salt, PBKDF2_ITER);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, iv));
            byte[] ct = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
            JSONObject obj = new JSONObject();
            obj.put("v", 1);
            obj.put("kdf", "PBKDF2-SHA256");
            obj.put("iter", PBKDF2_ITER);
            obj.put("salt", Base64.encodeToString(salt, Base64.NO_WRAP));
            obj.put("iv", Base64.encodeToString(iv, Base64.NO_WRAP));
            obj.put("ct", Base64.encodeToString(ct, Base64.NO_WRAP));
            String wrapped = Base64.encodeToString(obj.toString().getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
            return ENC_PREFIX + wrapped;
        } catch (Exception e) {
            return "";
        }
    }

    private static String decryptBackupPayload(String password, String payload) {
        if (password == null || password.isEmpty() || payload == null) return "";
        try {
            String p = payload.trim();
            if (p.length() > MAX_ENCRYPTED_BACKUP_CHARS || !p.startsWith(ENC_PREFIX)) return "";
            String b64 = p.substring(ENC_PREFIX.length()).trim();
            if (b64.length() > MAX_ENCRYPTED_BACKUP_CHARS) return "";
            byte[] raw = Base64.decode(b64, Base64.DEFAULT);
            if (raw.length > MAX_ENCRYPTED_BACKUP_JSON_BYTES) return "";
            String json = new String(raw, StandardCharsets.UTF_8);
            JSONObject obj = new JSONObject(json);
            if (obj.optInt("v", 0) != 1) return "";
            if (!"PBKDF2-SHA256".equals(obj.optString("kdf", ""))) return "";
            int iter = obj.optInt("iter", 0);
            if (iter < 10000 || iter > 2000000) return "";
            byte[] salt = Base64.decode(obj.optString("salt", ""), Base64.DEFAULT);
            byte[] iv = Base64.decode(obj.optString("iv", ""), Base64.DEFAULT);
            byte[] ct = Base64.decode(obj.optString("ct", ""), Base64.DEFAULT);
            if (salt.length < 8 || salt.length > 64) return "";
            if (iv.length < 12 || iv.length > 32) return "";
            if (ct.length < 16 || ct.length > MAX_BACKUP_CIPHERTEXT_BYTES) return "";
            SecretKeySpec key = deriveAesKey(password, salt, iter);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }

    private String getAppVersionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        systemDarkMode = (newConfig.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        if (webView != null) {
            webView.post(() -> webView.evaluateJavascript(
                    "window.__liziSystemThemeChanged && window.__liziSystemThemeChanged()", null));
        }
    }

    private void applySystemBarAppearance(final boolean dark) {
        runOnUiThread(() -> {
            Window win = getWindow();
            int barColor = dark ? 0xFF000000 : 0xFFFFFFFF;
            win.setStatusBarColor(barColor);
            win.setNavigationBarColor(barColor);
            if (webView != null) webView.setBackgroundColor(barColor);
            if (rootView != null) rootView.setBackgroundColor(barColor);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsController controller = win.getInsetsController();
                if (controller != null) {
                    int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    controller.setSystemBarsAppearance(dark ? 0 : lightBars, lightBars);
                }
            } else {
                int lightFlags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                int vis = win.getDecorView().getSystemUiVisibility();
                win.getDecorView().setSystemUiVisibility(dark ? (vis & ~lightFlags) : (vis | lightFlags));
            }
        });
    }

    private class Bridge {
        @JavascriptInterface
        public boolean isAndroidApp() { return true; }

        @JavascriptInterface
        public boolean isDebugBuild() {
            return (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        }

        @JavascriptInterface
        public boolean isSystemDarkMode() {
            return systemDarkMode;
        }

        @JavascriptInterface
        public void setAppTheme(boolean dark) {
            try {
                getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_UI_THEME_DARK, dark).apply();
            } catch (Exception ignored) {}
            applySystemBarAppearance(dark);
        }

        @JavascriptInterface
        public String startLocalApi(final int port, final String token) {
            try {
                synchronized (MainActivity.this) {
                    if (apiServer != null) { apiServer.stop(); apiServer = null; }
                    LocalApiServer server = new LocalApiServer(webView, new LocalApiServer.VersionProvider() {
                        @Override public String versionName() { return getAppVersionName(); }
                    }, port, token);
                    if (!server.start()) {
                        JSONObject o = new JSONObject();
                        o.put("ok", false);
                        o.put("error", "start_failed");
                        return o.toString();
                    }
                    apiServer = server;
                    JSONObject o = new JSONObject();
                    o.put("ok", true);
                    o.put("port", port);
                    return o.toString();
                }
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"start_failed\"}";
            }
        }

        @JavascriptInterface
        public String stopLocalApi() {
            try {
                synchronized (MainActivity.this) {
                    if (apiServer != null) { apiServer.stop(); apiServer = null; }
                }
            } catch (Exception ignored) {}
            return "{\"ok\":true}";
        }

        @JavascriptInterface
        public String localApiStatus() {
            try {
                boolean run = apiServer != null && apiServer.isRunning();
                int p = apiServer != null ? apiServer.getPort() : 0;
                JSONObject o = new JSONObject();
                o.put("ok", true);
                o.put("running", run);
                o.put("port", p);
                return o.toString();
            } catch (Exception e) {
                return "{\"ok\":false}";
            }
        }

        @JavascriptInterface
        public void exportBackup(final String fileName, final String json) {
            saveTextFile(fileName, "application/json", json, "备份已保存");
        }

        @JavascriptInterface
        public void exportFile(final String fileName, final String mime, final String content) {
            String m = (mime == null || mime.trim().isEmpty()) ? "application/octet-stream" : mime.trim();
            saveTextFile(fileName, m, content == null ? "" : content, "文件已保存");
        }

        private void saveTextFile(final String fileName, final String mime, final String content, final String okMsg) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    pendingExportText = content;
                    pendingExportOkMsg = okMsg;
                    try {
                        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                        i.addCategory(Intent.CATEGORY_OPENABLE);
                        i.setType(mime);
                        i.putExtra(Intent.EXTRA_TITLE, fileName);
                        startActivityForResult(i, REQ_EXPORT);
                    } catch (Exception e) {
                        pendingExportText = null;
                        pendingExportOkMsg = null;
                        Toast.makeText(MainActivity.this, "无法调起保存界面", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void showToast(final String msg) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show();
                }
            });
        }

        private boolean approveHostInternal(final String rawHost, final String prefKey,
                                            final boolean allowFixed, final String title,
                                            final String message) {
            final String host = normalizeHost(rawHost);
            if (host.isEmpty()) return false;
            if (allowFixed && FIXED_CLOUD_HOSTS.contains(host)) return true;
            SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
            migrateLegacyCloudHosts(sp);
            if (isApprovedCloudHostList(sp.getString(prefKey, ""), host)) return true;
            if (isFinishing() || isDestroyed()) return false;
            final boolean[] result = {false};
            final CountDownLatch latch = new CountDownLatch(1);
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        new AlertDialog.Builder(MainActivity.this)
                                .setTitle(title)
                                .setMessage(message)
                                .setPositiveButton("允许", new DialogInterface.OnClickListener() {
                                    @Override public void onClick(DialogInterface d, int w) { result[0] = true; latch.countDown(); }
                                })
                                .setNegativeButton("拒绝", new DialogInterface.OnClickListener() {
                                    @Override public void onClick(DialogInterface d, int w) { result[0] = false; latch.countDown(); }
                                })
                                .setOnCancelListener(new DialogInterface.OnCancelListener() {
                                    @Override public void onCancel(DialogInterface d) { result[0] = false; latch.countDown(); }
                                })
                                .setOnDismissListener(new DialogInterface.OnDismissListener() {
                                    @Override public void onDismiss(DialogInterface d) { latch.countDown(); }
                                })
                                .show();
                    } catch (Exception e) {
                        result[0] = false;
                        latch.countDown();
                    }
                }
            });
            try { latch.await(90, TimeUnit.SECONDS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); return false; }
            if (result[0]) {
                sp.edit().putString(prefKey,
                        mergeApprovedCloudHosts(sp.getString(prefKey, ""), host)).apply();
            }
            return result[0];
        }

        @JavascriptInterface
        public boolean approveAiHost(final String rawHost) {
            final String host = normalizeHost(rawHost);
            return approveHostInternal(rawHost, KEY_AI_APPROVED_HOSTS, false,
                    "允许 AI 接口访问？",
                    "即将连接：\n" + host + "\n\n只有你主动点击「AI 重新识别」时，才会把当前账单截图和已保存的 AI API Key 一起发送到该地址。更换接口地址需要重新允许；已允许的地址可在「设置 → AI 视觉识别」中撤销。");
        }

        @JavascriptInterface
        public boolean approveCloudOcrHost(final String rawHost) {
            final String host = normalizeHost(rawHost);
            return approveHostInternal(rawHost, KEY_CLOUD_OCR_APPROVED_HOSTS, true,
                    "允许访问自定义云端 OCR？",
                    "即将连接：\n" + host + "\n\n只有你主动点击云端识别时，才会把当前账单截图发送到该地址；如已填写访问令牌，也会一并发送。已允许的地址可在「设置 → 云端 OCR」中撤销。");
        }

        @JavascriptInterface
        public String getApprovedAiHost() {
            return approvedHostsFor(true);
        }

        @JavascriptInterface
        public String getApprovedCloudOcrHost() {
            return approvedHostsFor(false);
        }

        @JavascriptInterface
        public boolean revokeAiHost() {
            return getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove(KEY_AI_APPROVED_HOSTS).commit();
        }

        @JavascriptInterface
        public boolean revokeCloudOcrHost() {
            return getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .remove(KEY_CLOUD_OCR_APPROVED_HOSTS)
                    .remove(KEY_LEGACY_CLOUD_CUSTOM_HOST)
                    .remove(KEY_LEGACY_CLOUD_APPROVED_HOSTS).commit();
        }

        @JavascriptInterface
        public void cloudHttpRequestAsync(final String reqId, final String rawUrl, final String method,
                                           final String headersJson, final String body, final int timeoutMs) {
            if (reqId == null || reqId.isEmpty()) return;
            submitNetworkRequest(reqId, cloudExecutor, cloudResponses, "window.__liziCloudResponse", new AsyncRequest() {
                @Override public String execute() {
                    return cloudHttpRequestSync(rawUrl, method, headersJson, body, timeoutMs);
                }
            });
        }

        // AI 专用通道：JS 只传 url/body/超时，Authorization 由原生注入。
        @JavascriptInterface
        public void aiHttpRequestAsync(final String reqId, final String rawUrl,
                                       final String body, final int timeoutMs) {
            if (reqId == null || reqId.isEmpty()) return;
            submitNetworkRequest(reqId, cloudExecutor, cloudResponses, "window.__liziCloudResponse", new AsyncRequest() {
                @Override public String execute() {
                    return cloudHttpRequestSync(rawUrl, "POST", null, body, timeoutMs, true);
                }
            });
        }

        @JavascriptInterface
        public String takeCloudResponse(String reqId) {
            if (reqId == null) return "";
            String res = cloudResponses.take(reqId);
            return res == null ? "" : res;
        }

        @JavascriptInterface
        public boolean saveAiApiKey(final String key) {
            return saveAiApiKeySecure(key);
        }

        @JavascriptInterface
        public boolean hasAiApiKey() {
            return hasAiApiKeySecure();
        }

        @JavascriptInterface
        public boolean clearAiApiKey() {
            return clearAiApiKeySecure();
        }

        @JavascriptInterface
        public boolean areNotificationsEnabled() {
            return ReminderReceiver.canNotify(MainActivity.this);
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                                    == PackageManager.PERMISSION_GRANTED) {
                                Toast.makeText(MainActivity.this, "通知权限已开启", Toast.LENGTH_SHORT).show();
                                evaluateRefreshNotify();
                            } else {
                                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
                            }
                        } else {
                            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                            if (nm != null && nm.areNotificationsEnabled()) {
                                Toast.makeText(MainActivity.this, "通知权限已开启", Toast.LENGTH_SHORT).show();
                                evaluateRefreshNotify();
                            } else {
                                Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                                i.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                                startActivityForResult(i, REQ_NOTIFY);
                            }
                        }
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "无法打开通知设置", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void notifyNow(final String id, final String title, final String message) {
            try {
                String key = (id == null || id.isEmpty()) ? "lizi_notice" : id;
                ReminderReceiver.showNotification(MainActivity.this, key, title, message,
                        ReminderReceiver.toolForId(key));
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void scheduleReminder(String id, long triggerAt, String title, String message) {
            try {
                if (id == null || id.isEmpty() || id.length() > 128) return;
                String t = ReminderReceiver.safeText(title, 60);
                String m = ReminderReceiver.safeText(message, 240);
                ReminderScheduler.schedule(MainActivity.this, id, triggerAt, t, m);
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void cancelRemindersWithPrefix(String prefix) {
            try {
                if (prefix == null || prefix.isEmpty() || prefix.length() > 64) return;
                ReminderScheduler.cancelPrefix(MainActivity.this, prefix);
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void updateWidgetSummary(String json) {
            if (json == null || json.length() > 4096) return;
            try {
                new JSONObject(json);
                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                        .putString(KEY_WIDGET_SUMMARY, json).apply();
                WidgetProvider.updateAllWidgets(getApplicationContext());
                BudgetWidgetProvider.updateAllWidgets(getApplicationContext());
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void startVoiceInput() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
                        i.putExtra(RecognizerIntent.EXTRA_PROMPT, "说一句话，如：午餐花了25元");
                        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                        startActivityForResult(i, REQ_VOICE);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this,
                                "设备没有可用的语音识别服务，请在系统设置中安装语音输入",
                                Toast.LENGTH_LONG).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public boolean approveWebdavHost(final String rawHost) {
            final String host = normalizeHost(rawHost);
            if (host.isEmpty()) return false;
            SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
            if (host.equals(sp.getString(KEY_WEBDAV_HOST, ""))) return true;
            if (isFinishing() || isDestroyed()) return false;
            final boolean[] result = {false};
            final CountDownLatch latch = new CountDownLatch(1);
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        new AlertDialog.Builder(MainActivity.this)
                                .setTitle("允许访问 WebDAV 备份地址？")
                                .setMessage("即将连接：\n" + host + "\n\n只有你主动点击上传、恢复或测试连接时才会访问该地址；备份会先在本机加密。")
                                .setPositiveButton("允许", new DialogInterface.OnClickListener() {
                                    @Override public void onClick(DialogInterface d, int w) { result[0] = true; latch.countDown(); }
                                })
                                .setNegativeButton("拒绝", new DialogInterface.OnClickListener() {
                                    @Override public void onClick(DialogInterface d, int w) { result[0] = false; latch.countDown(); }
                                })
                                .setOnCancelListener(new DialogInterface.OnCancelListener() {
                                    @Override public void onCancel(DialogInterface d) { result[0] = false; latch.countDown(); }
                                })
                                .setOnDismissListener(new DialogInterface.OnDismissListener() {
                                    @Override public void onDismiss(DialogInterface d) { latch.countDown(); }
                                })
                                .show();
                    } catch (Exception e) {
                        result[0] = false;
                        latch.countDown();
                    }
                }
            });
            try { latch.await(90, TimeUnit.SECONDS); } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
            if (result[0]) getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .putString(KEY_WEBDAV_HOST, host).apply();
            return result[0];
        }

        @JavascriptInterface
        public void webdavRequestAsync(final String reqId, final String rawUrl, final String method,
                                       final String user, final String pass, final String body,
                                       final int timeoutMs) {
            if (reqId == null || reqId.isEmpty()) return;
            submitNetworkRequest(reqId, webdavExecutor, webdavResponses, "window.__liziWebdavResponse", new AsyncRequest() {
                @Override public String execute() {
                    return webdavRequestSync(rawUrl, method, user, pass, body, timeoutMs);
                }
            });
        }

        @JavascriptInterface
        public String takeWebdavResponse(String reqId) {
            if (reqId == null) return "";
            String res = webdavResponses.take(reqId);
            return res == null ? "" : res;
        }

        @JavascriptInterface
        public void fxRatesAsync(final String reqId, final String provider) {
            if (reqId == null || reqId.isEmpty()) return;
            submitNetworkRequest(reqId, fxExecutor, fxResponses, "window.__liziFxResponse", new AsyncRequest() {
                @Override public String execute() {
                    return fxRequestSync(provider);
                }
            });
        }

        @JavascriptInterface
        public String takeFxResponse(String reqId) {
            if (reqId == null) return "";
            String res = fxResponses.take(reqId);
            return res == null ? "" : res;
        }

        @JavascriptInterface
        public String encryptBackupText(String password, String plain) {
            return encryptBackupPayload(password, plain);
        }

        @JavascriptInterface
        public String decryptBackupText(String password, String payload) {
            return decryptBackupPayload(password, payload);
        }
    }
}