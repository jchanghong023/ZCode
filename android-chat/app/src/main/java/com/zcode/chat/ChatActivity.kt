package com.zcode.chat

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

class ChatActivity : Activity() {
    private var webView: WebView? = null
    private var socketBridge: ChatSocketBridge? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.enableEdgeToEdge(window)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        val frame = FrameLayout(this).apply { setBackgroundColor(BACKGROUND) }
        ViewCompat.setOnApplyWindowInsetsListener(frame) { view, insets ->
            val visible = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(visible.left, visible.top, visible.right, visible.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(frame)

        if (
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)
        ) {
            frame.addView(TextView(this).apply {
                text = getString(R.string.webview_update_required, getString(R.string.app_name))
                setTextColor(Color.WHITE)
                gravity = Gravity.CENTER
            }, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            return
        }

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        val bridge = ChatSocketBridge()
        socketBridge = bridge

        val browser = WebView(this).apply {
            setBackgroundColor(BACKGROUND)
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            }
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? = loader.shouldInterceptRequest(request.url)

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    if (!request.isForMainFrame) return false
                    val url = request.url
                    if (url.scheme == "https" && url.host == WebViewAssetLoader.DEFAULT_DOMAIN) return false
                    if (url.scheme == "http" || url.scheme == "https" || url.scheme == "mailto") {
                        try {
                            startActivity(Intent(Intent.ACTION_VIEW, url))
                        } catch (_: ActivityNotFoundException) {
                            // 设备没有可处理该链接的应用，留在当前聊天页。
                        }
                    }
                    return true
                }

                override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                    bridge.closeConnections()
                }
            }
        }
        webView = browser
        WebViewCompat.addWebMessageListener(
            browser,
            "zcodeAndroid",
            setOf(BUNDLE_ORIGIN),
        ) { _, message, _, isMainFrame, reply ->
            if (isMainFrame) bridge.receive(message, reply)
        }
        frame.addView(browser, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        browser.loadUrl(BUNDLE_ORIGIN + "/index.html")
    }

    override fun onDestroy() {
        socketBridge?.dispose()
        webView?.destroy()
        super.onDestroy()
    }

    private companion object {
        val BACKGROUND = Color.rgb(22, 22, 22)
        const val BUNDLE_ORIGIN = "https://" + WebViewAssetLoader.DEFAULT_DOMAIN
    }
}
