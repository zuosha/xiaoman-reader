package com.zuosha.xiaomanreader;

import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

/**
 * 本地原生插件：
 * 1) WebDAV 请求（CapacitorHttp 不支持 PROPFIND/MKCOL，安卓端用 OkHttp 发）；
 * 2) Edge 在线语音合成（WebView 的 WebSocket 不能改 Origin/UA/Cookie 头，
 *    服务端会拒，所以用 OkHttp WebSocket 带齐 Edge 的请求头）；
 * 3) 系统 TTS 兜底（安卓 WebView 的 speechSynthesis 基本不出声）。
 * 账号密码只在请求头里，不落日志。
 */
@CapacitorPlugin(name = "WebDav")
public class WebDavPlugin extends Plugin {

    @Override
    public void load() {
        // 关掉安卓系统选字浮窗（复制/分享/全选）：WebView 没有自己的开关，
        // 但可以拦下窗口的浮动 ActionMode，阅读器有自己的标记工具栏。
        try {
            android.view.Window window = getActivity().getWindow();
            final android.view.Window.Callback original = window.getCallback();
            if (original == null) return;
            window.setCallback(new android.view.Window.Callback() {
                @Override public boolean dispatchKeyEvent(android.view.KeyEvent e) { return original.dispatchKeyEvent(e); }
                @Override public boolean dispatchKeyShortcutEvent(android.view.KeyEvent e) { return original.dispatchKeyShortcutEvent(e); }
                @Override public boolean dispatchTouchEvent(android.view.MotionEvent e) { return original.dispatchTouchEvent(e); }
                @Override public boolean dispatchTrackballEvent(android.view.MotionEvent e) { return original.dispatchTrackballEvent(e); }
                @Override public boolean dispatchGenericMotionEvent(android.view.MotionEvent e) { return original.dispatchGenericMotionEvent(e); }
                @Override public boolean dispatchPopulateAccessibilityEvent(android.view.accessibility.AccessibilityEvent e) { return original.dispatchPopulateAccessibilityEvent(e); }
                @Override public android.view.View onCreatePanelView(int featureId) { return original.onCreatePanelView(featureId); }
                @Override public boolean onCreatePanelMenu(int featureId, android.view.Menu menu) { return original.onCreatePanelMenu(featureId, menu); }
                @Override public boolean onPreparePanel(int featureId, android.view.View view, android.view.Menu menu) { return original.onPreparePanel(featureId, view, menu); }
                @Override public boolean onMenuOpened(int featureId, android.view.Menu menu) { return original.onMenuOpened(featureId, menu); }
                @Override public boolean onMenuItemSelected(int featureId, android.view.MenuItem item) { return original.onMenuItemSelected(featureId, item); }
                @Override public void onWindowAttributesChanged(android.view.WindowManager.LayoutParams attrs) { original.onWindowAttributesChanged(attrs); }
                @Override public void onContentChanged() { original.onContentChanged(); }
                @Override public void onWindowFocusChanged(boolean hasFocus) { original.onWindowFocusChanged(hasFocus); }
                @Override public void onAttachedToWindow() { original.onAttachedToWindow(); }
                @Override public void onDetachedFromWindow() { original.onDetachedFromWindow(); }
                @Override public void onPanelClosed(int featureId, android.view.Menu menu) { original.onPanelClosed(featureId, menu); }
                @Override public boolean onSearchRequested() { return original.onSearchRequested(); }
                @Override public boolean onSearchRequested(android.view.SearchEvent e) { return original.onSearchRequested(e); }
                @Override public android.view.ActionMode onWindowStartingActionMode(android.view.ActionMode.Callback callback) {
                    return original.onWindowStartingActionMode(callback);
                }
                @Override public android.view.ActionMode onWindowStartingActionMode(android.view.ActionMode.Callback callback, int type) {
                    if (type == android.view.ActionMode.TYPE_FLOATING) return null;
                    return original.onWindowStartingActionMode(callback, type);
                }
                @Override public void onActionModeStarted(android.view.ActionMode mode) { original.onActionModeStarted(mode); }
                @Override public void onActionModeFinished(android.view.ActionMode mode) { original.onActionModeFinished(mode); }
            });
        } catch (Exception ignored) {
            // 个别机型拦不住时忽略，标记工具栏在底部也不会被挡
        }
    }


    private final OkHttpClient client = new OkHttpClient.Builder()
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .writeTimeout(120, TimeUnit.SECONDS)
            .pingInterval(20, TimeUnit.SECONDS)
            .build();

    @PluginMethod
    public void request(PluginCall call) {
        String method = call.getString("method", "GET");
        String url = call.getString("url");
        String body = call.getString("body", "");
        JSObject headers = call.getObject("headers", new JSObject());
        if (url == null || url.isEmpty()) {
            call.reject("缺少请求地址");
            return;
        }
        new Thread(() -> {
            try {
                Request.Builder builder = new Request.Builder().url(url);
                String contentType = "text/plain; charset=utf-8";
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.optString(key, "");
                    if (key.equalsIgnoreCase("Content-Type") && !value.isEmpty()) {
                        contentType = value;
                    }
                    builder.header(key, value);
                }
                // GET/HEAD 不能带 body；MKCOL 带 body 可能被服务器拒；
                // 其余方法（PUT/PROPFIND 等）带上 body（可为空串）
                RequestBody requestBody = null;
                if (!method.equalsIgnoreCase("GET")
                        && !method.equalsIgnoreCase("HEAD")
                        && !method.equalsIgnoreCase("MKCOL")) {
                    requestBody = RequestBody.create(body, MediaType.parse(contentType));
                }
                builder.method(method, requestBody);
                try (Response response = client.newCall(builder.build()).execute()) {
                    String bodyText = response.body() != null ? response.body().string() : "";
                    JSObject result = new JSObject();
                    result.put("status", response.code());
                    result.put("bodyText", bodyText);
                    call.resolve(result);
                }
            } catch (IOException | IllegalArgumentException e) {
                call.reject("网络请求失败：" + e.getMessage());
            }
        }).start();
    }

    // ---------- Edge 在线语音 ----------
    @PluginMethod
    public void synthesize(PluginCall call) {
        String url = call.getString("url");
        String config = call.getString("config", "");
        String ssml = call.getString("ssml", "");
        if (url == null || url.isEmpty()) {
            call.reject("缺少语音服务地址");
            return;
        }
        String muid = UUID.randomUUID().toString().replace("-", "").toUpperCase();
        Request request = new Request.Builder()
                .url(url)
                .header("Pragma", "no-cache")
                .header("Cache-Control", "no-cache")
                .header("Origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold")
                .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
                        + " (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0")
                .header("Accept-Language", "en-US,en;q=0.9")
                .header("Cookie", "muid=" + muid + ";")
                .build();
        ByteArrayOutputStream audio = new ByteArrayOutputStream();
        AtomicBoolean settled = new AtomicBoolean(false);
        Handler handler = new Handler(Looper.getMainLooper());
        final WebSocket[] socketRef = new WebSocket[1];
        Runnable timeout = () -> {
            if (settled.compareAndSet(false, true)) {
                if (socketRef[0] != null) socketRef[0].close(1000, null);
                call.reject("语音合成超时");
            }
        };
        handler.postDelayed(timeout, 35000);
        socketRef[0] = client.newWebSocket(request, new WebSocketListener() {
            private void finish(String error) {
                if (!settled.compareAndSet(false, true)) return;
                handler.removeCallbacks(timeout);
                if (socketRef[0] != null) socketRef[0].close(1000, null);
                if (error != null) {
                    call.reject(error);
                } else if (audio.size() == 0) {
                    call.reject("语音服务没有返回音频");
                } else {
                    JSObject result = new JSObject();
                    result.put("audioBase64", Base64.encodeToString(audio.toByteArray(), Base64.NO_WRAP));
                    call.resolve(result);
                }
            }

            @Override
            public void onOpen(WebSocket webSocket, Response response) {
                webSocket.send(config);
                webSocket.send(ssml);
            }

            @Override
            public void onMessage(WebSocket webSocket, String text) {
                if (text.contains("Path:turn.end")) finish(null);
            }

            @Override
            public void onMessage(WebSocket webSocket, ByteString bytes) {
                byte[] data = bytes.toByteArray();
                if (data.length < 2) return;
                int headerLen = ((data[0] & 0xff) << 8) | (data[1] & 0xff);
                if (2 + headerLen > data.length) return;
                String header = new String(data, 2, headerLen, StandardCharsets.UTF_8);
                if (header.contains("Path:audio")) {
                    audio.write(data, 2 + headerLen, data.length - 2 - headerLen);
                }
            }

            @Override
            public void onFailure(WebSocket webSocket, Throwable t, Response response) {
                String detail = response != null ? ("HTTP " + response.code()) : String.valueOf(t.getMessage());
                finish("连接语音服务失败：" + detail);
            }

            @Override
            public void onClosed(WebSocket webSocket, int code, String reason) {
                finish(audio.size() > 0 ? null : "语音服务连接已关闭（" + code + "）");
            }
        });
    }

    // ---------- 系统 TTS 兜底 ----------
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private PluginCall pendingSpeak;

    private void initTts() {
        if (tts != null) return;
        tts = new TextToSpeech(getContext(), status -> {
            if (status == TextToSpeech.SUCCESS) {
                int result = tts.setLanguage(Locale.CHINA);
                ttsReady = result != TextToSpeech.LANG_MISSING_DATA
                        && result != TextToSpeech.LANG_NOT_SUPPORTED;
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) { }

                    @Override
                    public void onDone(String utteranceId) {
                        JSObject data = new JSObject();
                        data.put("utteranceId", utteranceId);
                        notifyListeners("ttsDone", data);
                    }

                    @Override
                    public void onError(String utteranceId) {
                        JSObject data = new JSObject();
                        data.put("utteranceId", utteranceId);
                        notifyListeners("ttsError", data);
                    }
                });
            }
            if (pendingSpeak != null) {
                PluginCall call = pendingSpeak;
                pendingSpeak = null;
                doSpeak(call);
            }
        });
    }

    private void doSpeak(PluginCall call) {
        if (!ttsReady) {
            call.reject("系统没有可用的中文语音");
            return;
        }
        String text = call.getString("text", "");
        float rate = call.getFloat("rate", 1.0f);
        tts.setSpeechRate(rate);
        String utteranceId = UUID.randomUUID().toString();
        int result = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, utteranceId);
        if (result == TextToSpeech.ERROR) {
            call.reject("系统语音朗读失败");
            return;
        }
        JSObject res = new JSObject();
        res.put("utteranceId", utteranceId);
        call.resolve(res);
    }

    @PluginMethod
    public void ttsSpeak(PluginCall call) {
        if (tts == null) {
            pendingSpeak = call;
            initTts();
        } else if (!ttsReady && pendingSpeak == null) {
            // 还在初始化中，等回调
            pendingSpeak = call;
        } else {
            doSpeak(call);
        }
    }

    @PluginMethod
    public void ttsStop(PluginCall call) {
        if (tts != null) tts.stop();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        if (tts != null) {
            tts.stop();
            tts.shutdown();
            tts = null;
        }
        super.handleOnDestroy();
    }
}
