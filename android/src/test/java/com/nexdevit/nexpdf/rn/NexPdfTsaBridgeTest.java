package com.nexdevit.nexpdf.rn;

import com.nexdevit.nexpdf.NexPdfJni;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * {@link NexPdfTsaBridge} (the React Native Android module's TSA callback) with the real engine
 * (host-built libnexpdf_jni over libnexpdf_ffi) and the test TSA {@code mock_pki_server}: the
 * engine call runs on a worker thread like the module's WORKER and blocks there, while a separate
 * "JS thread" gets the request, POSTs it and answers through {@link NexPdfTsaBridge#resolve}.
 * Run by {@code scripts/tsa-callback-e2e.sh react-native} (NEXPDF_LICENSE and NEXPDF_MOCK_PKI set).
 */
public final class NexPdfTsaBridgeTest {
    private static void check(boolean cond, String msg) {
        if (!cond) throw new AssertionError("FAILED: " + msg);
    }

    static byte[] blankPdf() {
        String[] objs = {
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>",
        };
        List<Integer> offsets = new ArrayList<>();
        StringBuilder sb = new StringBuilder("%PDF-1.7\n");
        for (int i = 0; i < objs.length; i++) {
            offsets.add(sb.length());
            sb.append(i + 1).append(" 0 obj\n").append(objs[i]).append("\nendobj\n");
        }
        int xref = sb.length();
        sb.append("xref\n0 ").append(objs.length + 1).append("\n0000000000 65535 f \n");
        for (int off : offsets) sb.append(String.format("%010d 00000 n \n", off));
        sb.append("trailer\n<< /Size ").append(objs.length + 1).append(" /Root 1 0 R >>\nstartxref\n").append(xref).append("\n%%EOF\n");
        return sb.toString().getBytes(StandardCharsets.ISO_8859_1);
    }

    static byte[] post(String tsaUrl, byte[] request) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(tsaUrl).openConnection();
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/timestamp-query");
        try (OutputStream out = c.getOutputStream()) {
            out.write(request);
        }
        if (c.getResponseCode() != 200) throw new IllegalStateException("TSA HTTP " + c.getResponseCode());
        try (InputStream in = c.getInputStream()) {
            return in.readAllBytes();
        } finally {
            c.disconnect();
        }
    }

    public static void main(String[] args) throws Exception {
        String license = System.getenv("NEXPDF_LICENSE");
        String mock = System.getenv("NEXPDF_MOCK_PKI");
        if (license == null || license.isEmpty() || mock == null || mock.isEmpty()) {
            System.out.println("NexPdfTsaBridgeTest: skipped (set NEXPDF_LICENSE and NEXPDF_MOCK_PKI; scripts/tsa-callback-e2e.sh react-native)");
            return;
        }
        String key = new String(Files.readAllBytes(Paths.get(license)), StandardCharsets.UTF_8);
        check(NexPdfJni.licenseActivate(key, "server", "nexpdf-webviewer") >= 1, "license: " + NexPdfJni.lastError());
        Process server = new ProcessBuilder(mock).redirectError(ProcessBuilder.Redirect.INHERIT).start();
        ExecutorService worker = Executors.newSingleThreadExecutor();
        ExecutorService js = Executors.newSingleThreadExecutor();
        NexPdfTsaBridge bridge = new NexPdfTsaBridge();
        try {
            String line = new BufferedReader(new InputStreamReader(server.getInputStream(), StandardCharsets.UTF_8)).readLine();
            Matcher m = Pattern.compile("\"tsa_url\":\"([^\"]+)\"").matcher(line == null ? "" : line);
            check(m.find(), "tsa_url in " + line);
            run(m.group(1), bridge, worker, js);
        } finally {
            bridge.disable();
            worker.shutdownNow();
            js.shutdownNow();
            server.getOutputStream().close();
            server.waitFor();
        }
        System.out.println("NexPdfTsaBridgeTest: all passed");
    }

    private static void run(String tsaUrl, NexPdfTsaBridge bridge, ExecutorService worker, ExecutorService js) throws Exception {
        String bt = "{\"name\":\"Ana\",\"level\":\"B-T\"}";
        long doc = NexPdfJni.openBytes(blankPdf());
        check(doc != 0, "open: " + NexPdfJni.lastError());
        Thread workerThread = worker.submit(Thread::currentThread).get();
        AtomicInteger requests = new AtomicInteger();

        // 1. The JS thread answers with the TSA's response (as an async JS function would).
        bridge.enable((id, request) -> {
            check(Thread.currentThread() == workerThread, "the request is emitted on the engine's worker thread");
            requests.incrementAndGet();
            js.execute(() -> {
                try {
                    bridge.resolve(id, post(tsaUrl, request), null);
                } catch (Exception e) {
                    bridge.resolve(id, null, e.toString());
                }
            });
            return true;
        }, 10_000);
        Future<byte[]> signing = worker.submit(() -> NexPdfJni.signPkcs12(doc, null, null, bt));
        byte[] signed = signing.get(30, TimeUnit.SECONDS);
        check(signed != null && signed.length > 0, "B-T signature: " + NexPdfJni.lastError());
        check(requests.get() == 1, "one TSA request: " + requests.get());
        String v = NexPdfJni.verifySignaturesJson(signed);
        check(v.contains("\"timestamp\":true") && v.contains("\"timestamp_ok\":true"), "signature time-stamp: " + v);
        check(bridge.pendingCount() == 0, "nothing pending");

        // Document time-stamp through the same bridge.
        byte[] stamped = worker.submit(() -> NexPdfJni.addDocumentTimestampBytes(signed, null)).get(30, TimeUnit.SECONDS);
        check(stamped != null && stamped.length > 0, "document time-stamp: " + NexPdfJni.lastError());
        check(NexPdfJni.verifySignaturesJson(stamped).contains("\"document_timestamp\":true"), "document time-stamp verified");

        // 2. A JS-side error fails the call.
        bridge.enable((id, request) -> {
            js.execute(() -> bridge.resolve(id, null, "TSA down"));
            return true;
        }, 10_000);
        String err = worker.submit(() -> {
            byte[] r = NexPdfJni.addDocumentTimestampBytes(signed, null);
            return (r == null || r.length == 0) ? NexPdfJni.lastError() : null;
        }).get(30, TimeUnit.SECONDS);
        check(err != null && err.contains("TSA callback failed"), "JS error fails the call: " + err);

        // 3. No answer: the call fails after the timeout and a late answer is ignored.
        int[] lastId = {0};
        bridge.enable((id, request) -> {
            lastId[0] = id;
            return true;
        }, 300);
        long t0 = System.nanoTime();
        String err2 = worker.submit(() -> {
            byte[] r = NexPdfJni.addDocumentTimestampBytes(signed, null);
            return (r == null || r.length == 0) ? NexPdfJni.lastError() : null;
        }).get(30, TimeUnit.SECONDS);
        long ms = (System.nanoTime() - t0) / 1_000_000;
        check(err2 != null && err2.contains("TSA callback failed"), "timeout fails the call: " + err2);
        check(ms >= 250 && ms < 10_000, "waited about the timeout: " + ms + " ms");
        check(bridge.pendingCount() == 0, "nothing pending after the timeout");
        check(!bridge.resolve(lastId[0], new byte[] {1}, null), "a late answer is ignored");

        // 4. No JS listener: fails at once.
        bridge.enable((id, request) -> false, 10_000);
        String err3 = worker.submit(() -> {
            byte[] r = NexPdfJni.addDocumentTimestampBytes(signed, null);
            return (r == null || r.length == 0) ? NexPdfJni.lastError() : null;
        }).get(30, TimeUnit.SECONDS);
        check(err3 != null && err3.contains("TSA callback failed"), "no listener fails the call: " + err3);

        // 5. Cleared: B-T needs tsa_url again.
        bridge.disable();
        String err4 = worker.submit(() -> {
            byte[] r = NexPdfJni.signPkcs12(doc, null, null, bt);
            return (r == null || r.length == 0) ? NexPdfJni.lastError() : null;
        }).get(30, TimeUnit.SECONDS);
        check(err4 != null && err4.contains("tsa_url"), "cleared: " + err4);
        NexPdfJni.free(doc);
    }
}
