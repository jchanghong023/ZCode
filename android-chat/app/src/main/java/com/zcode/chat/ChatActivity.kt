package com.zcode.chat

import android.app.Activity
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Uri
import android.provider.MediaStore
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import androidx.core.content.FileProvider
import java.io.File
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.WebMessageCompat
import org.json.JSONObject
import java.io.ByteArrayInputStream

// 后台回收 Activity 只应销毁页面，不能连带释放仍由前台服务维持的提醒。
class ChatApplication : Application() {
    internal val reminder by lazy { ChatReminder(this) }
    internal val bridge by lazy {
        ChatSocketBridge(LanDiscovery(getSystemService(ConnectivityManager::class.java)), reminder) { text ->
            getSystemService(ClipboardManager::class.java)
                .setPrimaryClip(ClipData.newPlainText(getString(R.string.app_name), text))
        }
    }
}

class ChatActivity : Activity() {
    private val chat get() = application as ChatApplication
    private var webView: WebView? = null
    private var unregisterBack: (() -> Unit)? = null
    private var checkingBack = false
    private var reminderInset = false
    private var imeVisible = false
    private var availableHeightDp = Float.MAX_VALUE
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var cameraUri: Uri? = null
    private val captures = mutableListOf<File>()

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
            imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
            val heightPx = if (view.height > 0) view.height else resources.displayMetrics.heightPixels
            availableHeightDp = (heightPx - visible.top - visible.bottom) /
                resources.displayMetrics.density
            refreshReminderBar()
            WindowInsetsCompat.CONSUMED
        }
        frame.addOnLayoutChangeListener { view, left, top, right, bottom, _, _, _, _ ->
            val heightDp = (bottom - top - view.paddingTop - view.paddingBottom) /
                resources.displayMetrics.density
            if (kotlin.math.abs(heightDp - availableHeightDp) > 0.5f) {
                availableHeightDp = heightDp
                refreshReminderBar()
            }
        }
        setContentView(frame)

        val binaryMessages = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        val bridge = chat.bridge

        val browser = WebView(this).apply {
            setBackgroundColor(BACKGROUND)
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    view: WebView,
                    callback: ValueCallback<Array<Uri>>,
                    params: FileChooserParams,
                ): Boolean {
                    if (!isBundledChat(view) || fileCallback != null) return false
                    val images = "image/*" in params.acceptTypes
                    val intent = if (images && params.isCaptureEnabled) {
                        val dir = File(cacheDir, "camera").apply { mkdirs() }
                        val photo = try {
                            File.createTempFile("photo-", ".jpg", dir)
                        } catch (_: java.io.IOException) {
                            Toast.makeText(this@ChatActivity, "无法保存照片", Toast.LENGTH_SHORT).show()
                            return false
                        }
                        captures.add(photo)
                        val uri = FileProvider.getUriForFile(this@ChatActivity, "$packageName.camera", photo)
                        cameraUri = uri
                        Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                            putExtra(MediaStore.EXTRA_OUTPUT, uri)
                            clipData = ClipData.newRawUri("photo", uri)
                            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                    } else {
                        Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = if (images) "image/*" else "*/*"
                            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                        }
                    }
                    return try {
                        startActivityForResult(intent, PICK_ATTACHMENT)
                        fileCallback = callback
                        true
                    } catch (_: ActivityNotFoundException) {
                        cameraUri = null
                        Toast.makeText(this@ChatActivity, "未找到可用的相机或文件选择器", Toast.LENGTH_SHORT).show()
                        false
                    } catch (_: SecurityException) {
                        cameraUri = null
                        Toast.makeText(this@ChatActivity, "系统不允许打开相机或文件选择器", Toast.LENGTH_SHORT).show()
                        false
                    }
                }
            }
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? {
                    val local = loader.shouldInterceptRequest(request.url)
                    if (local != null) {
                        if (!binaryMessages && request.isForMainFrame) {
                            // 旧桥接会注入子帧，只让 APK 自带的脚本在无子帧的文档中运行。
                            local.responseHeaders = local.responseHeaders.orEmpty() +
                                ("Content-Security-Policy" to LEGACY_DOCUMENT_POLICY)
                        }
                        return local
                    }
                    if (request.url.host != WebViewAssetLoader.DEFAULT_DOMAIN) return null
                    return WebResourceResponse(
                        "text/plain", "UTF-8", 404, "Not Found", emptyMap(),
                        ByteArrayInputStream(ByteArray(0)),
                    )
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    if (!request.isForMainFrame) return !binaryMessages
                    val url = request.url
                    if (url.scheme == "https" && url.host == WebViewAssetLoader.DEFAULT_DOMAIN) return false
                    openExternalLink(url)
                    return true
                }

                override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                    bridge.closeConnections()
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    if (reminderInset) {
                        view.evaluateJavascript(
                            "document.documentElement.classList.add('android-reminder-visible')",
                            null,
                        )
                    }
                }
            }
        }
        webView = browser
        val openExternal = ::openExternalWebLink
        if (binaryMessages) {
            WebViewCompat.addWebMessageListener(
                browser,
                "zcodeAndroid",
                setOf(BUNDLE_ORIGIN),
            ) { _, message, _, isMainFrame, response ->
                if (isMainFrame) {
                    val reply = ChatSocketReply(response::postMessage, response::postMessage)
                    when (message.type) {
                        WebMessageCompat.TYPE_STRING -> message.data?.let {
                            bridge.receiveText(it, reply, openExternal)
                        }
                        WebMessageCompat.TYPE_ARRAY_BUFFER -> bridge.receiveFrame(message.arrayBuffer, reply)
                    }
                }
            }
        } else {
            // 卓易通等运行环境可能没有 AndroidX 二进制桥接，仍可用标准 WebView 文本接口。
            val reply = ChatSocketReply(
                text = { sendLegacyMessage(browser, it) },
                frame = { sendLegacyMessage(browser, ChatSocketBridge.encodeTextFrame(it)) },
            )
            browser.addJavascriptInterface(LegacyChatBridge { message ->
                browser.post {
                    if (isBundledChat(browser)) bridge.receiveText(message, reply, openExternal)
                }
            }, "zcodeAndroidText")
        }
        frame.addView(browser, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        frame.addView(chat.reminder.attach(this))
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED && savedInstanceState == null
        ) requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 2)
        browser.loadUrl(BUNDLE_ENTRY)
        if (Build.VERSION.SDK_INT >= 33) {
            val callback = OnBackInvokedCallback(::closeSurfaceOrGoBack)
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                callback,
            )
            unregisterBack = { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(callback) }
        }
    }

    private fun openExternalWebLink(address: String): Boolean {
        val url = Uri.parse(address)
        if (url.scheme != "http" && url.scheme != "https") return false
        if (url.host.isNullOrEmpty() || url.host == WebViewAssetLoader.DEFAULT_DOMAIN) return false
        return openExternalLink(url)
    }

    private fun openExternalLink(url: Uri): Boolean {
        if (url.scheme != "http" && url.scheme != "https" && url.scheme != "mailto") return false
        return try {
            startActivity(Intent(Intent.ACTION_VIEW, url))
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        }
    }

    private fun isBundledChat(browser: WebView): Boolean =
        webView === browser && browser.url?.substringBefore('#') == BUNDLE_ENTRY

    // 原生提醒条在键盘展开且可视高度不足同时容纳提醒条与单行输入区时临时收起，
    // 避免遮挡输入/发送；键盘关闭或空间足够时恢复，提醒状态本身不变。
    fun refreshReminderBar() {
        val alerting = chat.reminder.isAlerting
        val show = alerting && !(imeVisible && availableHeightDp < 100f)
        chat.reminder.setStopButtonVisible(show)
        setReminderInset(show)
    }

    private fun setReminderInset(visible: Boolean) {
        if (reminderInset == visible) return
        reminderInset = visible
        val script =
            "document.documentElement.classList.toggle('android-reminder-visible', " +
                if (visible) "true)" else "false)"
        val browser = webView ?: return
        browser.post {
            if (isBundledChat(browser)) browser.evaluateJavascript(script, null)
        }
    }

    private fun sendLegacyMessage(browser: WebView, message: String) {
        if (isBundledChat(browser)) {
            browser.evaluateJavascript(
                "window.zcodeAndroidReceive && window.zcodeAndroidReceive(${JSONObject.quote(message)})",
                null,
            )
        }
    }

    @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION") // 安卓 12 及以下仍经 Activity 旧入口回传返回键。
    override fun onBackPressed() = closeSurfaceOrGoBack()

    private fun closeSurfaceOrGoBack() {
        if (checkingBack) return
        val browser = webView
        if (browser == null || !isBundledChat(browser)) {
            leaveActivity()
            return
        }
        // 有些 WebView 的输入法不会独占返回回调；先收键盘，不把同一次返回送给页面。
        if (ViewCompat.getRootWindowInsets(browser)?.isVisible(WindowInsetsCompat.Type.ime()) == true) {
            WindowCompat.getInsetsController(window, browser).hide(WindowInsetsCompat.Type.ime())
            return
        }
        checkingBack = true
        // 先交给页面的 Esc 关闭弹层或会话列表；WebView 没有为这些 UI 创建浏览历史。
        browser.evaluateJavascript("window.zcodeAndroidBack && window.zcodeAndroidBack()") { handled ->
            checkingBack = false
            if (webView === browser && handled != "true") {
                if (browser.canGoBack()) browser.goBack() else leaveActivity()
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun leaveActivity() {
        super.onBackPressed()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != PICK_ATTACHMENT) {
            super.onActivityResult(requestCode, resultCode, data)
            return
        }
        val capture = cameraUri
        cameraUri = null
        val callback = fileCallback
        fileCallback = null
        val selected = when {
            resultCode != RESULT_OK || webView?.let(::isBundledChat) != true -> null
            capture != null -> arrayOf(capture)
            else -> {
                val clip = data?.clipData
                val uris = if (clip != null) {
                    (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
                } else listOfNotNull(data?.data)
                uris.filter { it.scheme == "content" && it.authority != "$packageName.camera" }
                    .takeIf { it.isNotEmpty() }?.toTypedArray()
            }
        }
        callback?.onReceiveValue(selected)
    }

    override fun onResume() {
        super.onResume()
        chat.reminder.chatInForeground = true
    }

    override fun onPause() {
        chat.reminder.chatInForeground = false
        super.onPause()
    }

    override fun onDestroy() {
        reminderInset = false
        fileCallback?.onReceiveValue(null)
        captures.forEach { it.delete() }
        unregisterBack?.invoke()
        chat.reminder.detach(this)
        chat.bridge.closeConnections()
        val browser = webView
        webView = null
        browser?.destroy()
        super.onDestroy()
    }

    private companion object {
        const val PICK_ATTACHMENT = 1
        val BACKGROUND = Color.rgb(22, 22, 22)
        const val BUNDLE_ORIGIN = "https://" + WebViewAssetLoader.DEFAULT_DOMAIN
        const val BUNDLE_ENTRY = "$BUNDLE_ORIGIN/index.html"
        const val LEGACY_DOCUMENT_POLICY =
            "script-src 'self' 'wasm-unsafe-eval'; frame-src 'none'; object-src 'none'; base-uri 'none'"
    }
}

internal class LegacyChatBridge(private val receive: (String) -> Unit) {
    @JavascriptInterface
    fun postMessage(message: String) = receive(message)
}
