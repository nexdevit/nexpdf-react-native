package com.nexdevit.nexpdf.rn;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.BaseActivityEventListener;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import com.nexdevit.nexpdf.NexPdfJni;
import com.nexdevit.nexpdf.ui.NexPdfReaderActivity;

import java.io.File;
import java.io.FileOutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * React Native bridge: every NexPDF call is one JSON string through {@code nexpdf_invoke}; the
 * ready-made reader opens with {@link #openReader} and reports its events as "NexPdfReaderEvent".
 */
public final class NexPdfModule extends ReactContextBaseJavaModule {
    /** PDF work is CPU-bound; one worker keeps calls on a document in order. */
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "nexpdf-rn");
        t.setDaemon(true);
        return t;
    });

    /** The app's time-stamp authority (NexPdf.setTsaCallback in JS); one per process, like the C callback. */
    private static final NexPdfTsaBridge TSA = new NexPdfTsaBridge();

    /** Request code of the reader launched by openReaderForResult. */
    private static final int REQUEST_READER = 0x4E50;

    /** The openReaderForResult call waiting for the reader to finish (one at a time). */
    private Promise pendingReader;

    public NexPdfModule(ReactApplicationContext context) {
        super(context);
        context.addActivityEventListener(new BaseActivityEventListener() {
            @Override
            public void onActivityResult(Activity activity, int requestCode, int resultCode, Intent data) {
                if (requestCode == REQUEST_READER) finishReader(resultCode, data);
            }
        });
    }

    private void finishReader(int resultCode, Intent data) {
        Promise p;
        synchronized (this) { p = pendingReader; pendingReader = null; }
        if (p == null) return;
        WritableMap m = Arguments.createMap();
        boolean modified = resultCode == Activity.RESULT_OK && data != null && data.getBooleanExtra(NexPdfReaderActivity.RESULT_MODIFIED, false);
        String path = modified ? data.getStringExtra(NexPdfReaderActivity.RESULT_PATH) : null;
        m.putBoolean("modified", modified && path != null);
        if (path != null) m.putString("path", path);
        String name = data == null ? null : data.getStringExtra(NexPdfReaderActivity.RESULT_NAME);
        if (name != null) m.putString("fileName", name);
        p.resolve(m);
    }

    @Override
    public void invalidate() {
        Promise p;
        synchronized (this) { p = pendingReader; pendingReader = null; }
        if (p != null) p.reject("NEXPDF", "the React instance was destroyed before the reader returned");
        super.invalidate();
    }

    @Override
    public String getName() {
        return "NexPdf";
    }

    @ReactMethod
    public void invoke(String requestJson, Promise promise) {
        WORKER.execute(() -> {
            try {
                String reply = NexPdfJni.invoke(requestJson);
                promise.resolve(reply != null ? reply : "{\"ok\":false,\"error\":\"no reply\"}");
            } catch (Throwable t) {
                promise.reject("NEXPDF", t);
            }
        });
    }

    /** Opens the reader with the shared UI configuration; the document (base64) may be null. */
    @ReactMethod
    public void openReader(String documentBase64, String fileName, String configJson, Promise promise) {
        launchReader(documentBase64, null, fileName, configJson, promise, false);
    }

    /**
     * Opens the reader on a document file: a path, a {@code file://} URI or a {@code content://}
     * URI. The reader reads it itself, so no bytes cross the bridge.
     */
    @ReactMethod
    public void openReaderPath(String documentPath, String fileName, String configJson, Promise promise) {
        launchReader(null, documentPath, fileName, configJson, promise, false);
    }

    /** {@link #openReaderPath} that resolves when the reader closes, as {@link #openReaderForResult}. */
    @ReactMethod
    public void openReaderPathForResult(String documentPath, String fileName, String configJson, Promise promise) {
        launchReader(null, documentPath, fileName, configJson, promise, true);
    }

    /**
     * Like openReader, but the promise resolves when the reader is closed with
     * {@code {modified, path?, fileName?}}: {@code path} is the saved PDF in the app's cache
     * directory (read it with {@link #readResultFile}, which also deletes it).
     */
    @ReactMethod
    public void openReaderForResult(String documentBase64, String fileName, String configJson, Promise promise) {
        launchReader(documentBase64, null, fileName, configJson, promise, true);
    }

    /** A path or a file:/content: URI as a Uri the reader can open; null for an empty path. */
    static Uri documentUri(String documentPath) {
        if (documentPath == null || documentPath.isEmpty()) return null;
        String lower = documentPath.toLowerCase(java.util.Locale.ROOT);
        if (lower.startsWith("content:") || lower.startsWith("file:")) return Uri.parse(documentPath);
        if (documentPath.contains(":")) throw new IllegalArgumentException("not a file path or a file:/content: URI: " + documentPath);
        File f = new File(documentPath);
        if (!f.isFile()) throw new IllegalArgumentException("no such file: " + documentPath);
        return Uri.fromFile(f);
    }

    private void launchReader(String documentBase64, String documentPath, String fileName, String configJson, Promise promise, boolean forResult) {
        if (forResult) {
            synchronized (this) {
                if (pendingReader != null) { promise.reject("NEXPDF", "a reader is already open for a result"); return; }
                pendingReader = promise;
            }
        }
        WORKER.execute(() -> {
            try {
                Context ctx = getReactApplicationContext();
                Uri uri = documentUri(documentPath);
                if (uri == null && documentBase64 != null && !documentBase64.isEmpty()) {
                    File dir = new File(ctx.getCacheDir(), "nexpdf-reader");
                    if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("cannot create " + dir);
                    String safe = fileName == null ? "" : fileName.replaceAll("[^A-Za-z0-9._ -]", "_").trim();
                    File f = new File(dir, safe.isEmpty() || safe.startsWith(".") ? "document.pdf" : safe);
                    try (FileOutputStream out = new FileOutputStream(f)) {
                        out.write(Base64.decode(documentBase64, Base64.DEFAULT));
                    }
                    uri = Uri.fromFile(f);
                }
                NexPdfReaderActivity.setEventListener((type, data) -> send(type, data.toString()));
                Activity activity = getCurrentActivity();
                Intent intent = NexPdfReaderActivity.intent(activity != null ? activity : ctx, uri, configJson);
                if (forResult) {
                    if (activity == null) throw new IllegalStateException("no activity to receive the result");
                    // The reader hands the saved document back through setResult when it finishes.
                    intent.putExtra(NexPdfReaderActivity.EXTRA_RETURN_DOCUMENT, true);
                    activity.runOnUiThread(() -> activity.startActivityForResult(intent, REQUEST_READER));
                    return; // resolved in onActivityResult
                }
                if (activity != null) {
                    activity.runOnUiThread(() -> activity.startActivity(intent));
                } else {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(intent);
                }
                promise.resolve(true);
            } catch (Throwable t) {
                if (forResult) synchronized (this) { if (pendingReader == promise) pendingReader = null; }
                promise.reject("NEXPDF", t);
            }
        });
    }

    /**
     * Registers (or clears) the JS time-stamp authority. A NexPDF call that needs a time-stamp
     * sends "NexPdfTsaRequest" {id, request (base64)} and waits on its worker thread, up to
     * {@code timeoutMs}, for {@link #resolveTsa}. Runs on the native-modules thread, never on WORKER.
     */
    @ReactMethod
    public void setTsaEnabled(boolean enabled, double timeoutMs, Promise promise) {
        try {
            if (enabled) {
                TSA.enable((id, request) -> {
                    ReactApplicationContext ctx = getReactApplicationContext();
                    if (!ctx.hasActiveReactInstance()) return false;
                    WritableMap m = Arguments.createMap();
                    m.putInt("id", id);
                    m.putString("request", Base64.encodeToString(request, Base64.NO_WRAP));
                    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class).emit("NexPdfTsaRequest", m);
                    return true;
                }, (long) timeoutMs);
            } else {
                TSA.disable();
            }
            promise.resolve(true);
        } catch (Throwable t) {
            promise.reject("NEXPDF", t);
        }
    }

    /** The JS answer to a "NexPdfTsaRequest": the response (base64) or an error message. */
    @ReactMethod
    public void resolveTsa(double id, String responseBase64, String error, Promise promise) {
        byte[] response = null;
        try {
            if (responseBase64 != null && !responseBase64.isEmpty()) response = Base64.decode(responseBase64, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            error = "the TSA response is not valid base64";
        }
        promise.resolve(TSA.resolve((int) id, response, error));
    }

    /**
     * The bytes (base64) of a result file named by openReaderForResult, which is deleted
     * afterwards. Only files under the app's cache directory are served.
     */
    @ReactMethod
    public void readResultFile(String path, Promise promise) {
        WORKER.execute(() -> {
            try {
                File f = new File(path).getCanonicalFile();
                File cache = getReactApplicationContext().getCacheDir().getCanonicalFile();
                if (!f.getPath().startsWith(cache.getPath() + File.separator)) throw new SecurityException("not a NexPDF result file");
                byte[] bytes = java.nio.file.Files.readAllBytes(f.toPath());
                // Deleted only after a good read: a failed read can be tried again.
                f.delete();
                promise.resolve(Base64.encodeToString(bytes, Base64.NO_WRAP));
            } catch (Throwable t) {
                promise.reject("NEXPDF", t);
            }
        });
    }

    /** Deletes a result file without reading it. */
    @ReactMethod
    public void discardResultFile(String path, Promise promise) {
        WORKER.execute(() -> {
            try {
                File f = new File(path).getCanonicalFile();
                File cache = getReactApplicationContext().getCacheDir().getCanonicalFile();
                if (f.getPath().startsWith(cache.getPath() + File.separator)) f.delete();
                promise.resolve(true);
            } catch (Throwable t) {
                promise.reject("NEXPDF", t);
            }
        });
    }

    @ReactMethod
    public void closeReader(Promise promise) {
        NexPdfReaderActivity.closeCurrent();
        promise.resolve(true);
    }

    private void send(String type, String dataJson) {
        ReactApplicationContext ctx = getReactApplicationContext();
        if (!ctx.hasActiveReactInstance()) return;
        WritableMap m = Arguments.createMap();
        m.putString("type", type);
        m.putString("data", dataJson);
        ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class).emit("NexPdfReaderEvent", m);
    }

    // Required by NativeEventEmitter.
    @ReactMethod
    public void addListener(String eventName) { }

    @ReactMethod
    public void removeListeners(double count) { }
}
