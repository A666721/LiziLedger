package com.lizi.ledger;

import android.webkit.ValueCallback;
import android.webkit.WebView;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Loopback-only HTTP API bridge.
 *
 * Binds strictly to 127.0.0.1, requires a per-install bearer token, and forwards requests to the
 * WebView JS handler ({@code window.__liziApiHandle}) so external scripts / AI agents can use the
 * same local bookkeeping data without any cloud service. No new Android permission is required.
 */
final class LocalApiServer {
    interface VersionProvider {
        String versionName();
    }

    interface JsBridge {
        String evaluate(String js);
    }

    private static final int MAX_BODY = 65536;
    private static final int MAX_HEADER_BYTES = 16384;
    private static final long JS_TIMEOUT_MS = 8000;
    static final int API_WORKER_THREADS = 4;
    static final int API_QUEUE_CAPACITY = 16;
    private static final Pattern RESULT_OK_FALSE = Pattern.compile("\"ok\"\\s*:\\s*false(?:\\s*[,}])");
    private static final Pattern RESULT_STATUS = Pattern.compile("\"status\"\\s*:\\s*(\\d{3})(?:\\s*[,}])");

    static ExecutorService newWorkerPool() {
        ThreadPoolExecutor executor = new ThreadPoolExecutor(
                API_WORKER_THREADS, API_WORKER_THREADS,
                30L, TimeUnit.SECONDS,
                new LinkedBlockingQueue<Runnable>(API_QUEUE_CAPACITY),
                new ThreadFactory() {
                    private int index = 0;
                    @Override public Thread newThread(Runnable r) {
                        Thread t = new Thread(r, "lizi-api-worker-" + (++index));
                        t.setDaemon(true);
                        return t;
                    }
                },
                new ThreadPoolExecutor.AbortPolicy());
        executor.allowCoreThreadTimeOut(true);
        return executor;
    }

    private final VersionProvider versionProvider;
    private final int port;
    private final String token;
    private final JsBridge jsBridge;
    private final int socketTimeoutMs;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile ServerSocket serverSocket;
    private volatile Thread acceptThread;
    private volatile ExecutorService pool;

    LocalApiServer(WebView webView, VersionProvider versionProvider, int port, String token) {
        this(versionProvider, port, token, webView == null ? null : new JsBridge() {
            @Override public String evaluate(String js) { return evaluateJsSync(webView, js); }
        });
    }

    LocalApiServer(VersionProvider versionProvider, int port, String token, JsBridge jsBridge) {
        this(versionProvider, port, token, jsBridge, 15000);
    }

    LocalApiServer(VersionProvider versionProvider, int port, String token, JsBridge jsBridge, int socketTimeoutMs) {
        this.versionProvider = versionProvider;
        this.port = port;
        this.token = token == null ? "" : token;
        this.jsBridge = jsBridge;
        this.socketTimeoutMs = socketTimeoutMs > 0 ? socketTimeoutMs : 15000;
    }

    boolean isRunning() {
        return running.get();
    }

    int getPort() {
        return port;
    }

    synchronized boolean start() {
        if (running.get()) return true;
        if (jsBridge == null || token.length() < 32) return false;
        if (port < 1024 || port > 65535) return false;
        try {
            ServerSocket ss = new ServerSocket();
            ss.setReuseAddress(true);
            ss.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port));
            ss.setSoTimeout(1000);
            serverSocket = ss;
        } catch (Exception e) {
            serverSocket = null;
            return false;
        }
        running.set(true);
        pool = newWorkerPool();
        acceptThread = new Thread(new Runnable() {
            @Override public void run() { acceptLoop(); }
        }, "lizi-api-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
        return true;
    }

    synchronized void stop() {
        running.set(false);
        ServerSocket ss = serverSocket;
        serverSocket = null;
        if (ss != null) {
            try { ss.close(); } catch (Exception ignored) {}
        }
        ExecutorService p = pool;
        pool = null;
        if (p != null) {
            try { p.shutdownNow(); } catch (Exception ignored) {}
        }
        acceptThread = null;
    }

    private void acceptLoop() {
        while (running.get()) {
            try {
                final Socket socket = serverSocket.accept();
                ExecutorService p = pool;
                if (p != null) {
                    try {
                        p.execute(new Runnable() {
                            @Override public void run() { handle(socket); }
                        });
                    } catch (Exception rejected) {
                        try { socket.close(); } catch (Exception ignored) {}
                    }
                } else {
                    try { socket.close(); } catch (Exception ignored) {}
                }
            } catch (SocketTimeoutException ignored) {
                // periodic wakeup to re-check running flag
            } catch (Exception e) {
                if (!running.get()) break;
            }
        }
    }

    private void handle(Socket socket) {
        try {
            socket.setSoTimeout(socketTimeoutMs);
            InputStream in = socket.getInputStream();
            OutputStream out = socket.getOutputStream();

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) { writeJson(out, 400, error("bad_request")); return; }
            String method = parts[0].toUpperCase(Locale.US);
            String target = parts[1];

            Map<String, String> headers = new HashMap<>();
            String line;
            int headerBytes = 0;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                headerBytes += line.getBytes(StandardCharsets.UTF_8).length;
                if (headerBytes > MAX_HEADER_BYTES) { writeJson(out, 431, error("headers_too_large")); return; }
                int idx = line.indexOf(':');
                if (idx > 0) {
                    headers.put(line.substring(0, idx).trim().toLowerCase(Locale.US), line.substring(idx + 1).trim());
                }
            }

            String path = target;
            String query = "";
            int q = target.indexOf('?');
            if (q >= 0) {
                path = target.substring(0, q);
                query = target.substring(q + 1);
            }

            if (method.equals("OPTIONS")) { writeEmpty(out, 204); return; }

            // Unauthenticated liveness probe only; contains no user data.
            if (path.equals("/api/health") && method.equals("GET")) {
                String health = "{\"ok\":true,\"app\":\"LiziLedger\",\"api\":1,\"version\":"
                        + jsonQuote(safeVersion()) + "}";
                writeJson(out, 200, health);
                return;
            }

            if (!isAuthorized(headers, token)) {
                writeJson(out, 401, error("unauthorized"));
                return;
            }

            int contentLength = 0;
            String cl = headers.get("content-length");
            if (cl != null) {
                try { contentLength = Integer.parseInt(cl.trim()); } catch (Exception ignored) { contentLength = -1; }
            }
            if (contentLength < 0 || contentLength > MAX_BODY) { writeJson(out, 413, error("body_too_large")); return; }

            String body = "";
            if (contentLength > 0) {
                byte[] buf = new byte[contentLength];
                int read = 0;
                try {
                    while (read < contentLength) {
                        int n = in.read(buf, read, contentLength - read);
                        if (n < 0) {
                            writeJson(out, 400, error("incomplete_body"));
                            return;
                        }
                        if (n == 0) continue;
                        read += n;
                    }
                } catch (SocketTimeoutException e) {
                    writeJson(out, 400, error("incomplete_body"));
                    return;
                }
                body = new String(buf, 0, read, StandardCharsets.UTF_8);
            }

            String js = "window.__liziApiHandle&&window.__liziApiHandle("
                    + jsonQuote(method) + ","
                    + jsonQuote(path) + ","
                    + jsonQuote(query) + ","
                    + jsonQuote(body) + ")";
            String result = jsBridge.evaluate(js);
            if (result == null || result.trim().isEmpty() || "null".equals(result.trim())) {
                writeJson(out, 503, error("bridge_unavailable"));
                return;
            }
            int status = 200;
            if (apiResultFailed(result)) status = apiResultStatus(result);
            writeRaw(out, status, result);
        } catch (Exception e) {
            try { writeJson(socket.getOutputStream(), 500, error("internal_error")); } catch (Exception ignored) {}
        } finally {
            try { socket.close(); } catch (Exception ignored) {}
        }
    }

    private static String evaluateJsSync(final WebView wv, final String js) {
        if (wv == null) return null;
        final String[] result = {null};
        final CountDownLatch latch = new CountDownLatch(1);
        try {
            wv.post(new Runnable() {
                @Override public void run() {
                    try {
                        wv.evaluateJavascript(js, new ValueCallback<String>() {
                            @Override public void onReceiveValue(String value) {
                                result[0] = value;
                                latch.countDown();
                            }
                        });
                    } catch (Exception e) {
                        latch.countDown();
                    }
                }
            });
            if (!latch.await(JS_TIMEOUT_MS, TimeUnit.MILLISECONDS)) return null;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        }
        return result[0];
    }

    static boolean isAuthorized(Map<String, String> headers, String token) {
        if (headers == null || token == null || token.isEmpty()) return false;
        String got = headers.get("authorization");
        if (got != null && got.toLowerCase(Locale.US).startsWith("bearer ")) {
            got = got.substring(7).trim();
        }
        if (got == null || got.isEmpty()) got = headers.get("x-lizi-token");
        if (got == null || got.isEmpty()) return false;
        return constantTimeEquals(got, token);
    }

    private static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null) return false;
        int diff = a.length() ^ b.length();
        int n = Math.min(a.length(), b.length());
        for (int i = 0; i < n; i++) diff |= a.charAt(i) ^ b.charAt(i);
        return diff == 0;
    }

    private String safeVersion() {
        try {
            String v = versionProvider == null ? null : versionProvider.versionName();
            return v == null ? "" : v;
        } catch (Exception e) {
            return "";
        }
    }

    private static String error(String code) {
        return "{\"ok\":false,\"error\":" + jsonQuote(code) + "}";
    }

    private static boolean apiResultFailed(String result) {
        return result != null && RESULT_OK_FALSE.matcher(result).find();
    }

    private static int apiResultStatus(String result) {
        Matcher matcher = RESULT_STATUS.matcher(result);
        if (matcher.find()) {
            try {
                int status = Integer.parseInt(matcher.group(1));
                if (status >= 400 && status <= 599) return status;
            } catch (Exception ignored) {}
        }
        return 400;
    }

    private static String jsonQuote(String value) {
        String s = value == null ? "" : value;
        StringBuilder sb = new StringBuilder(s.length() + 16);
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20 || c == '\u2028' || c == '\u2029') {
                        sb.append(String.format(Locale.US, "\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        sb.append('"');
        return sb.toString();
    }

    private static String readLine(InputStream in) throws Exception {
        StringBuilder sb = new StringBuilder();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') {
                if (sb.length() >= 8192) throw new Exception("line_too_long");
                sb.append((char) c);
            }
        }
        if (c == -1 && sb.length() == 0) return null;
        return sb.toString();
    }

    private static void writeEmpty(OutputStream out, int status) throws Exception {
        String head = "HTTP/1.1 " + status + " " + reason(status) + "\r\n"
                + "Content-Length: 0\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    private static void writeJson(OutputStream out, int status, String json) throws Exception {
        writeRaw(out, status, json == null ? "{}" : json);
    }

    private static void writeRaw(OutputStream out, int status, String body) throws Exception {
        byte[] bytes = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
        String head = "HTTP/1.1 " + status + " " + reason(status) + "\r\n"
                + "Content-Type: application/json; charset=utf-8\r\n"
                + "Content-Length: " + bytes.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "X-Content-Type-Options: nosniff\r\n"
                + "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
        out.write(bytes);
        out.flush();
    }

    private static String reason(int status) {
        switch (status) {
            case 200: return "OK";
            case 204: return "No Content";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 404: return "Not Found";
            case 413: return "Payload Too Large";
            case 431: return "Request Header Fields Too Large";
            case 503: return "Service Unavailable";
            default: return "Error";
        }
    }
}
