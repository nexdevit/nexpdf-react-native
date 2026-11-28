package com.nexdevit.nexpdf.rn;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;

import com.facebook.react.bridge.Arguments;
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

    public NexPdfModule(ReactApplicationContext context) {
        super(context);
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
        WORKER.execute(() -> {
            try {
                Context ctx = getReactApplicationContext();
                Uri uri = null;
                if (documentBase64 != null && !documentBase64.isEmpty()) {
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
                if (activity != null) {
                    activity.runOnUiThread(() -> activity.startActivity(intent));
                } else {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(intent);
                }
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
