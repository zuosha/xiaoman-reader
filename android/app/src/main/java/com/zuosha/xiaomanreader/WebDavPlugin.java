package com.zuosha.xiaomanreader;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.util.Iterator;
import java.util.concurrent.TimeUnit;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/**
 * WebDAV 请求插件：CapacitorHttp 只支持标准 HTTP 方法，
 * PROPFIND / MKCOL 会被拒，所以安卓端用 OkHttp 自己发。
 * 只做一件事：把 JS 给的 method/url/headers/body 原样发出，
 * 返回 { status, bodyText }。账号密码只在请求头里，不落日志。
 */
@CapacitorPlugin(name = "WebDav")
public class WebDavPlugin extends Plugin {

    private final OkHttpClient client = new OkHttpClient.Builder()
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .writeTimeout(120, TimeUnit.SECONDS)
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
}
