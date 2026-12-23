package com.jdo.caragent;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {

    public static class U1WebViewClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            String url = req.getUrl().toString();
            if (url.contains("/api/u1/notifications")) {
                return assetJson(view.getContext(), "www/u1_shared_data.json");
            }
            return null;
        }
    }

    private WebView web;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        WebView.setWebContentsDebuggingEnabled(true);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        web.setBackgroundColor(Color.parseColor("#070b12"));
        web.setWebViewClient(new U1WebViewClient());
        web.loadUrl("file:///android_asset/www/index.html");
        setContentView(web);
    }

    private static WebResourceResponse assetJson(Context context, String path) {
        try {
            InputStream in = context.getAssets().open(path);
            return new WebResourceResponse("application/json", "utf-8", in);
        } catch (Exception e) {
            InputStream empty = new ByteArrayInputStream("{}".getBytes(StandardCharsets.UTF_8));
            return new WebResourceResponse("application/json", "utf-8", empty);
        }
    }

    @Override
    public void onBackPressed() {
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
        }
        super.onDestroy();
    }
}
