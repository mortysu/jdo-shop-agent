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

/**
 * JDO 车机 Agent 演示壳(套壳 APK 的唯一 Activity)。
 *
 * <p>职责(刻意保持最薄,壳逻辑全部在 HTML/JS 层):
 * <ul>
 *   <li>全屏 WebView 承载打包进 assets/www 的 demo 静态壳(index.html 五场景),
 *       离线独立可跑,不依赖 PC;</li>
 *   <li>{@link WebView#setWebContentsDebuggingEnabled} 打开调试口:PC 引擎经
 *       adb forward + CDP 驱动(app 与台架 JDO Browser 的 connect 通道同构);</li>
 *   <li>{@link #shouldInterceptRequest} 拦截 /api/u1/notifications,用 assets 内
 *       引擎上次脱敏后的共享数据回放——U1 数据链路形态(存本地→共享→CarPlay 自取)
 *       在离线 APK 里保持一致,不新造接口。</li>
 * </ul>
 */
public class MainActivity extends Activity {

    /** WebView 客户端:拦截 U1 共享数据端点(具名静态类——JDK21 javac 生成的匿名内部类
     *  属性表会触发 build-tools 34 的 R8 8.2.2 崩溃,故不用匿名类) */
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
        /* CDP 调试口:adb forward tcp:9222 localabstract:webview_devtools_remote_<pid> */
        WebView.setWebContentsDebuggingEnabled(true);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        /* file 资产页发起的跨源请求放行(演示壳:U1 端点走本拦截层,局域网端点走 cleartext) */
        s.setAllowUniversalAccessFromFileURLs(true);
        web.setBackgroundColor(Color.parseColor("#070b12"));
        web.setWebViewClient(new U1WebViewClient());
        web.loadUrl("file:///android_asset/www/index.html");
        setContentView(web);
    }

    /**
     * 从 assets 读 JSON 并以 application/json 响应(U1 共享数据脱敏回放)。
     *
     * @param context 宿主 Context(取 assets)
     * @param path assets 内相对路径(如 www/u1_shared_data.json)
     * @return JSON 响应;资产缺失时返回空 JSON 对象(壳侧自行显示拉取失败)
     */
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
        /* 车机演示形态:返回键不退出(台架上由车机 Home 键回桌面) */
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
        }
        super.onDestroy();
    }
}
