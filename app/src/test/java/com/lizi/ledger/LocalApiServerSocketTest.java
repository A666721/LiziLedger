package com.lizi.ledger;

import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class LocalApiServerSocketTest {
    private static final String TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    private static final class FakeBridge implements LocalApiServer.JsBridge {
        final AtomicInteger calls = new AtomicInteger();
        final AtomicReference<String> lastJs = new AtomicReference<String>("");
        volatile String response = "{\"ok\":true,\"data\":{\"echo\":1}}";

        @Override public String evaluate(String js) {
            calls.incrementAndGet();
            lastJs.set(js);
            return response;
        }
    }

    private static final class RawResponse {
        final int status;
        final String headers;
        final String body;

        RawResponse(int status, String headers, String body) {
            this.status = status;
            this.headers = headers;
            this.body = body;
        }
    }

    private static int freeLoopbackPort() throws Exception {
        ServerSocket socket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
        try {
            return socket.getLocalPort();
        } finally {
            socket.close();
        }
    }

    private static RawResponse readResponse(Socket socket) throws Exception {
        socket.setSoTimeout(5000);
        InputStream in = socket.getInputStream();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
        String raw = out.toString("UTF-8");
        int split = raw.indexOf("\r\n\r\n");
        String head = split >= 0 ? raw.substring(0, split) : raw;
        String body = split >= 0 ? raw.substring(split + 4) : "";
        String[] statusLine = head.split("\r\n", 2)[0].split(" ");
        int status = statusLine.length >= 2 ? Integer.parseInt(statusLine[1]) : -1;
        return new RawResponse(status, head, body);
    }

    private static RawResponse send(int port, String raw) throws Exception {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 2000);
            OutputStream out = socket.getOutputStream();
            out.write(raw.getBytes(StandardCharsets.UTF_8));
            out.flush();
            return readResponse(socket);
        }
    }

    @Test public void socketAuthAndForwardingWorkOverLoopback() throws Exception {
        FakeBridge bridge = new FakeBridge();
        int port = freeLoopbackPort();
        LocalApiServer server = new LocalApiServer(new LocalApiServer.VersionProvider() {
            @Override public String versionName() { return "9.9.9"; }
        }, port, TOKEN, bridge);
        assertTrue(server.start());
        try {
            RawResponse health = send(port, "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
            assertEquals(200, health.status);
            assertTrue(health.body.contains("\"app\":\"LiziLedger\""));
            assertTrue(health.body.contains("\"version\":\"9.9.9\""));
            assertEquals(0, bridge.calls.get());

            RawResponse missing = send(port, "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
            assertEquals(401, missing.status);
            assertTrue(missing.body.contains("\"error\":\"unauthorized\""));

            RawResponse wrong = send(port, "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer wrong-token\r\n\r\n");
            assertEquals(401, wrong.status);

            RawResponse empty = send(port, "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer \r\n\r\n");
            assertEquals(401, empty.status);

            RawResponse bearer = send(port, "POST /api/records?q=hello HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                    + "Authorization: Bearer " + TOKEN + "\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}");
            assertEquals(200, bearer.status);
            assertEquals("{\"ok\":true,\"data\":{\"echo\":1}}", bearer.body);
            assertEquals(1, bridge.calls.get());
            String js = bridge.lastJs.get();
            assertTrue(js.contains("window.__liziApiHandle"));
            assertTrue(js.contains("\"POST\""));
            assertTrue(js.contains("\"/api/records\""));
            assertTrue(js.contains("\"q=hello\""));
            assertTrue(js.contains("\"{}\""));

            RawResponse headerToken = send(port, "GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Lizi-Token: " + TOKEN + "\r\n\r\n");
            assertEquals(200, headerToken.status);
            assertEquals(2, bridge.calls.get());

            RawResponse options = send(port, "OPTIONS /api/records HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
            assertEquals(204, options.status);
            assertEquals("", options.body);
        } finally {
            server.stop();
        }
    }

    @Test public void unauthorizedRequestIsRejectedBeforeReadingBody() throws Exception {
        FakeBridge bridge = new FakeBridge();
        int port = freeLoopbackPort();
        LocalApiServer server = new LocalApiServer(new LocalApiServer.VersionProvider() {
            @Override public String versionName() { return "9.9.9"; }
        }, port, TOKEN, bridge, 500);
        assertTrue(server.start());
        try {
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 2000);
                OutputStream out = socket.getOutputStream();
                out.write(("POST /api/records HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                        + "Content-Length: 100\r\n\r\n").getBytes(StandardCharsets.UTF_8));
                out.flush();
                RawResponse response = readResponse(socket);
                assertEquals(401, response.status);
                assertTrue(response.body.contains("\"error\":\"unauthorized\""));
            }
            assertEquals(0, bridge.calls.get());
            RawResponse health = send(port, "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
            assertEquals(200, health.status);
        } finally {
            server.stop();
        }
    }

    @Test public void incompleteBodyReturns400WithoutCallingBridge() throws Exception {
        FakeBridge bridge = new FakeBridge();
        int port = freeLoopbackPort();
        LocalApiServer server = new LocalApiServer(new LocalApiServer.VersionProvider() {
            @Override public String versionName() { return "9.9.9"; }
        }, port, TOKEN, bridge, 500);
        assertTrue(server.start());
        try {
            String jsonBody = "{\"amount\":12.5,\"note\":\"ok\"}";
            RawResponse valid = send(port, "POST /api/records HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                    + "Authorization: Bearer " + TOKEN + "\r\nContent-Type: application/json\r\n"
                    + "Content-Length: " + jsonBody.getBytes(StandardCharsets.UTF_8).length + "\r\n\r\n" + jsonBody);
            assertEquals(200, valid.status);
            assertEquals(1, bridge.calls.get());
            assertTrue(bridge.lastJs.get().contains("\\\"amount\\\":12.5"));
            assertTrue(bridge.lastJs.get().contains("\\\"note\\\":\\\"ok\\\""));

            String partial = "{\"amount\":12.5";
            String headers = "POST /api/records HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                    + "Authorization: Bearer " + TOKEN + "\r\nContent-Type: application/json\r\n"
                    + "Content-Length: " + jsonBody.getBytes(StandardCharsets.UTF_8).length + "\r\n\r\n";

            // Content-Length exceeds the bytes actually sent, then the client closes its write side.
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 2000);
                OutputStream out = socket.getOutputStream();
                out.write((headers + partial).getBytes(StandardCharsets.UTF_8));
                out.flush();
                socket.shutdownOutput();
                RawResponse eof = readResponse(socket);
                assertEquals(400, eof.status);
                assertTrue(eof.body.contains("\"error\":\"incomplete_body\""));
                assertFalse(eof.body.contains("internal_error"));
            }
            assertEquals(1, bridge.calls.get());

            // Client stays connected: the server's read timeout must also be classified as incomplete_body.
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 2000);
                OutputStream out = socket.getOutputStream();
                out.write((headers + partial).getBytes(StandardCharsets.UTF_8));
                out.flush();
                RawResponse timedOut = readResponse(socket);
                assertEquals(400, timedOut.status);
                assertTrue(timedOut.body.contains("\"error\":\"incomplete_body\""));
                assertFalse(timedOut.body.contains("internal_error"));
            }
            assertEquals(1, bridge.calls.get());

            RawResponse alive = send(port, "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
            assertEquals(200, alive.status);
        } finally {
            server.stop();
        }
    }

    @Test public void socketRejectsBadInputsAndKeepsServing() throws Exception {
        FakeBridge bridge = new FakeBridge();
        bridge.response = "{\"ok\":false,\"status\":404,\"error\":\"not_found\"}";
        int port = freeLoopbackPort();
        LocalApiServer server = new LocalApiServer(new LocalApiServer.VersionProvider() {
            @Override public String versionName() { return "9.9.9"; }
        }, port, TOKEN, bridge);
        assertTrue(server.start());
        try {
            RawResponse notFound = send(port, "GET /api/missing HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                    + "Authorization: Bearer " + TOKEN + "\r\n\r\n");
            assertEquals(404, notFound.status);
            assertTrue(notFound.body.contains("\"error\":\"not_found\""));
            assertEquals(1, bridge.calls.get());

            RawResponse malformed = send(port, "GARBAGE\r\n\r\n");
            assertEquals(400, malformed.status);
            assertTrue(malformed.body.contains("\"error\":\"bad_request\""));
            assertEquals(1, bridge.calls.get());

            RawResponse oversized = send(port, "POST /api/records HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                    + "Authorization: Bearer " + TOKEN + "\r\nContent-Length: 65537\r\n\r\n");
            assertEquals(413, oversized.status);
            assertTrue(oversized.body.contains("\"error\":\"body_too_large\""));
            assertEquals(1, bridge.calls.get());

            StringBuilder hugeHeaders = new StringBuilder("GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\n");
            for (int i = 0; i < 20; i++) {
                hugeHeaders.append("X-Test-").append(i).append(": ");
                for (int j = 0; j < 1000; j++) hugeHeaders.append('a');
                hugeHeaders.append("\r\n");
            }
            hugeHeaders.append("\r\n");
            RawResponse headersTooLarge = send(port, hugeHeaders.toString());
            assertEquals(431, headersTooLarge.status);
            assertTrue(headersTooLarge.body.contains("\"error\":\"headers_too_large\""));

            // Incomplete request and abrupt disconnect must not crash or wedge the server.
            try (Socket partial = new Socket()) {
                partial.connect(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 2000);
                partial.getOutputStream().write("GET /api/he".getBytes(StandardCharsets.UTF_8));
                partial.getOutputStream().flush();
                partial.shutdownOutput();
            }
            try (Socket silent = new Socket()) {
                silent.connect(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 2000);
            }

            RawResponse alive = send(port, "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
            assertEquals(200, alive.status);
        } finally {
            server.stop();
        }
    }

    @Test public void serverRejectsEmptyShortOrMissingTokenAndMissingBridge() throws Exception {
        int port = freeLoopbackPort();
        FakeBridge bridge = new FakeBridge();
        LocalApiServer.VersionProvider version = new LocalApiServer.VersionProvider() {
            @Override public String versionName() { return "9.9.9"; }
        };
        assertFalse(new LocalApiServer(version, port, "", bridge).start());
        assertFalse(new LocalApiServer(version, port, "short-token", bridge).start());
        assertFalse(new LocalApiServer(version, port, "0123456789abcdef0123456789abcde", bridge).start());
        assertFalse(new LocalApiServer(version, port, TOKEN, null).start());
        assertFalse(new LocalApiServer((android.webkit.WebView) null, version, port, TOKEN).start());
    }
}