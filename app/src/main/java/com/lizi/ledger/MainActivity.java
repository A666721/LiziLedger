package com.lizi.ledger;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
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
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

public class MainActivity extends Activity {
    private static final int REQ_CHOOSER = 1001;
    private static final int REQ_EXPORT = 1002;
    private static final String ASSET_URL = "file:///android_asset/index.html";
    private static final String PREFS = "lizi_prefs";
    private static final String KEY_CLOUD_CUSTOM_HOST = "cloud_custom_host";
    private static final int MAX_CLOUD_RESPONSE = 2 * 1024 * 1024;
    private static final Set<String> FIXED_CLOUD_HOSTS = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList("aip.baidubce.com", "ocr.tencentcloudapi.com")));

    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;
    private String pendingExportText;
    private String pendingExportOkMsg;
    private final Map<String, String> cloudResponses = new ConcurrentHashMap<>();
    private LocalApiServer apiServer;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window win = getWindow();
        win.setStatusBarColor(0xFFF4F6FB);
        win.setNavigationBarColor(0xFFFFFFFF);
        win.setNavigationBarContrastEnforced(false);

        webView = new WebView(this);
        webView.setBackgroundColor(0xFFF4F6FB);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Android 15（targetSdk 35）默认强制 edge-to-edge：内容绘制到状态栏/导航栏/刘海下方，
            // 用 WindowInsets 给 WebView 留出安全内边距，并在软键盘弹出时缩进底部避免输入框被遮挡。
            win.setDecorFitsSystemWindows(false);
            WindowInsetsController controller = win.getInsetsController();
            if (controller != null) {
                int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(lightBars, lightBars);
            }
            webView.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars()
                                | WindowInsets.Type.displayCutout()
                                | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        } else {
            win.getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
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
        setContentView(webView);
        webView.loadUrl(ASSET_URL);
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
                    os = getContentResolver().openOutputStream(data.getData());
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
        if (fileCallback != null) {
            try { fileCallback.onReceiveValue(null); } catch (Exception ignored) {}
            fileCallback = null;
        }
        cloudResponses.clear();
        if (apiServer != null) {
            try { apiServer.stop(); } catch (Exception ignored) {}
            apiServer = null;
        }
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

    static String normalizeHost(String raw) {
        String h = raw == null ? "" : raw.trim().toLowerCase(Locale.US);
        if (h.endsWith(".")) h = h.substring(0, h.length() - 1);
        if (h.length() > 253) return "";
        if (!h.matches("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$")) return "";
        return h;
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

    private String cloudHttpRequestSync(String rawUrl, String method, String headersJson, String body, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(rawUrl == null ? "" : rawUrl);
            if (!"https".equalsIgnoreCase(url.getProtocol())) return cloudError("仅支持 HTTPS 云端接口");
            String host = normalizeHost(url.getHost());
            if (host.isEmpty()) return cloudError("云端接口地址格式不正确");
            if (url.getPort() != -1 && url.getPort() != 443) return cloudError("仅支持 HTTPS 默认端口");
            if (url.getUserInfo() != null) return cloudError("云端接口地址格式不正确");
            if (!FIXED_CLOUD_HOSTS.contains(host)) {
                String approved = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_CLOUD_CUSTOM_HOST, "");
                if (!host.equals(approved)) return cloudError("未允许访问该云端地址");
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
            if (headersJson != null && !headersJson.trim().isEmpty()) {
                try {
                    JSONObject hj = new JSONObject(headersJson);
                    Iterator<String> it = hj.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        if (k == null || k.equalsIgnoreCase("Host") || k.equalsIgnoreCase("Connection") || k.equalsIgnoreCase("Content-Length")) continue;
                        String v = hj.optString(k, "");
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

    private String getAppVersionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }

    private class Bridge {
        @JavascriptInterface
        public boolean isAndroidApp() { return true; }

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

        @JavascriptInterface
        public boolean approveCloudHost(final String rawHost) {
            final String host = normalizeHost(rawHost);
            if (host.isEmpty()) return false;
            if (FIXED_CLOUD_HOSTS.contains(host)) return true;
            SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
            if (host.equals(sp.getString(KEY_CLOUD_CUSTOM_HOST, ""))) return true;
            if (isFinishing() || isDestroyed()) return false;
            final boolean[] result = {false};
            final CountDownLatch latch = new CountDownLatch(1);
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        new AlertDialog.Builder(MainActivity.this)
                                .setTitle("允许访问云端 OCR 接口？")
                                .setMessage("即将连接自定义地址：\n" + host + "\n\n只有你主动点击云端识别时，才会把当前账单截图发送到该地址。")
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
            if (result[0]) sp.edit().putString(KEY_CLOUD_CUSTOM_HOST, host).apply();
            return result[0];
        }

        @JavascriptInterface
        public void cloudHttpRequestAsync(final String reqId, final String rawUrl, final String method,
                                           final String headersJson, final String body, final int timeoutMs) {
            if (reqId == null || reqId.isEmpty()) return;
            new Thread(new Runnable() {
                @Override public void run() {
                    String res = cloudHttpRequestSync(rawUrl, method, headersJson, body, timeoutMs);
                    if (webView == null || isFinishing() || isDestroyed()) return;
                    if (cloudResponses.size() > 20) cloudResponses.clear();
                    cloudResponses.put(reqId, res);
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (webView == null) return;
                            String js = "window.__liziCloudResponse&&window.__liziCloudResponse(" + JSONObject.quote(reqId) + ")";
                            webView.evaluateJavascript(js, null);
                        }
                    });
                }
            }).start();
        }

        @JavascriptInterface
        public String takeCloudResponse(String reqId) {
            if (reqId == null) return "";
            String res = cloudResponses.remove(reqId);
            return res == null ? "" : res;
        }
    }
}