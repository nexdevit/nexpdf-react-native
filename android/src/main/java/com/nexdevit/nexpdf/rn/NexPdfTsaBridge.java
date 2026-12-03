package com.nexdevit.nexpdf.rn;

import com.nexdevit.nexpdf.NexPdfTsa;

import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The time-stamp authority of a React Native app, as {@link NexPdfTsa}'s process-wide callback
 * (no React dependency, so it runs in plain JVM tests too).
 *
 * <p>The engine calls {@link #timestamp} on the thread of the NexPDF call that needs a
 * time-stamp (the module's worker, never the JS thread). It hands the request to the
 * {@link Emitter} (the module sends it to JavaScript as an event) and waits until
 * {@link #resolve} brings the answer for that request id, from any other thread (React Native's
 * native-modules thread), or until the timeout passes. Answers for unknown or expired ids are
 * ignored.
 */
public final class NexPdfTsaBridge {
    /** Delivers a request to JavaScript; returns false when it cannot (no JS listener, no instance). */
    public interface Emitter {
        boolean emit(int id, byte[] request);
    }

    private final Map<Integer, CompletableFuture<byte[]>> pending = new ConcurrentHashMap<>();
    private final AtomicInteger nextId = new AtomicInteger();
    private volatile Emitter emitter;
    private volatile long timeoutMs = 60_000;

    /** Registers this bridge as NexPDF's TSA callback; requests go to {@code emitter}. */
    public synchronized void enable(Emitter emitter, long timeoutMs) {
        if (emitter == null) throw new NullPointerException("emitter");
        this.emitter = emitter;
        this.timeoutMs = timeoutMs > 0 ? timeoutMs : 60_000;
        NexPdfTsa.setCallback(this::timestamp);
    }

    /** Unregisters the callback; requests still waiting fail at once. */
    public synchronized void disable() {
        NexPdfTsa.clearCallback();
        emitter = null;
        for (Integer id : pending.keySet()) {
            CompletableFuture<byte[]> f = pending.remove(id);
            if (f != null) f.completeExceptionally(new IllegalStateException("TSA callback cleared"));
        }
    }

    /**
     * The answer of JavaScript for request {@code id}: the response bytes, or an error message.
     * Returns false when no request with that id is waiting (late or unknown).
     */
    public boolean resolve(int id, byte[] response, String error) {
        CompletableFuture<byte[]> f = pending.remove(id);
        if (f == null) return false;
        if (error != null && !error.isEmpty()) {
            f.completeExceptionally(new IllegalStateException(error));
        } else if (response == null || response.length == 0) {
            f.completeExceptionally(new IllegalStateException("the TSA callback returned no bytes"));
        } else {
            f.complete(response);
        }
        return true;
    }

    /** Requests waiting for an answer (for tests). */
    public int pendingCount() {
        return pending.size();
    }

    /** NexPdfTsa.Callback: blocks the calling NexPDF thread until JavaScript answers. */
    byte[] timestamp(byte[] request) throws Exception {
        Emitter e = emitter;
        if (e == null) throw new IllegalStateException("TSA callback cleared");
        int id = nextId.incrementAndGet();
        CompletableFuture<byte[]> f = new CompletableFuture<>();
        pending.put(id, f);
        try {
            if (!e.emit(id, request)) throw new IllegalStateException("no JavaScript listener for the TSA request");
            return f.get(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (TimeoutException t) {
            throw new IllegalStateException("the TSA callback did not answer within " + timeoutMs + " ms");
        } catch (ExecutionException x) {
            Throwable c = x.getCause();
            throw c instanceof Exception ? (Exception) c : x;
        } finally {
            pending.remove(id);
        }
    }
}
