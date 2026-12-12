package com.zcode.chat

import android.os.Handler
import android.os.Looper
import android.util.Base64
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONException
import org.json.JSONObject
import java.net.InetAddress
import java.net.Proxy
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException

internal class ChatSocketReply(val text: (String) -> Unit, val frame: (ByteArray) -> Unit)

internal class ChatSocketBridge(
    private val lan: LanDiscovery,
    private val reminder: ChatReminder,
    private val copyText: (String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder()
        .followRedirects(false)
        .build()
    private val sockets = mutableMapOf<UInt, WebSocket>()
    private var turnSocket: UInt? = null
    private var turnHeader: ByteString? = null
    private val discoveries = mutableMapOf<UInt, Future<*>>()
    private val discoveryWorker = Executors.newFixedThreadPool(2)

    fun receiveText(message: String, reply: ChatSocketReply) {
        if (!message.startsWith(TEXT_FRAME_PREFIX)) {
            control(message, reply)
            return
        }
        val frame = try {
            Base64.decode(message.substring(1), Base64.NO_WRAP)
        } catch (_: IllegalArgumentException) {
            return
        }
        receiveFrame(frame, reply)
    }

    fun receiveFrame(bytes: ByteArray, reply: ChatSocketReply) {
        if (bytes.size < ID_BYTES) return
        val id = ByteBuffer.wrap(bytes).int.toUInt()
        val socket = sockets[id] ?: return
        if (!socket.send(bytes.toByteString(ID_BYTES, bytes.size - ID_BYTES))) {
            dropSocket(id)
            socket.cancel()
            reply.event(id, "error") { put("message", "无法向服务器发送消息。") }
        }
    }

    private fun detachTurn(id: UInt) {
        if (turnSocket != id) return
        turnSocket = null
        turnHeader = null
        reminder.disconnect()
    }

    private fun dropSocket(id: UInt): WebSocket? {
        detachTurn(id)
        return sockets.remove(id)
    }

    fun closeConnections() {
        turnSocket?.let(::detachTurn)
        val active = sockets.values.toList()
        sockets.clear()
        active.forEach(WebSocket::cancel)
        discoveries.values.forEach { it.cancel(true) }
        discoveries.clear()
    }

    fun dispose() {
        closeConnections()
        discoveryWorker.shutdownNow()
        client.dispatcher.executorService.shutdown()
        client.connectionPool.evictAll()
    }

    private fun control(json: String, reply: ChatSocketReply) {
        val message = try {
            JSONObject(json)
        } catch (_: JSONException) {
            return
        }
        val value = message.optLong("id", -1)
        if (value !in 0..UInt.MAX_VALUE.toLong()) return
        val id = value.toUInt()

        when (message.optString("type")) {
            "turn-listen" -> {
                if (id !in sockets) return
                val header = message.optJSONArray("header") ?: return
                turnHeader = ByteArray(header.length()) { header.optInt(it).toByte() }.toByteString()
                turnSocket = id
            }
            "turn-dispose" -> detachTurn(id)
            "turn-state" -> reminder.update(
                message.optString("turnId"), message.optString("state"), message.optBoolean("newlyCreated"),
            )
            "copy" -> {
                val text = message.opt("text") as? String ?: return
                if (runCatching { copyText(text) }.isSuccess) {
                    reply.event(id, "copied")
                } else {
                    reply.event(id, "error") { put("message", "无法写入系统剪贴板。") }
                }
            }
            "close" -> dropSocket(id)?.cancel()
            "cancel-discovery" -> discoveries.remove(id)?.cancel(true)
            "discover" -> discover(id, reply)
            "connect" -> {
                val url = message.optString("url")
                val request = try {
                    require(url.startsWith("ws://") || url.startsWith("wss://"))
                    Request.Builder().url(url).build()
                } catch (_: IllegalArgumentException) {
                    reply.event(id, "error") { put("message", "服务器地址无效。") }
                    return
                }
                val connector = if (message.optBoolean("directLan")) {
                    val network = lan.network()
                    if (network == null) {
                        reply.event(id, "error") { put("message", NO_DIRECT_LAN) }
                        return
                    }
                    client.newBuilder()
                        .socketFactory(network.socketFactory)
                        .dns(object : Dns {
                            override fun lookup(hostname: String): List<InetAddress> =
                                network.getAllByName(hostname).toList()
                        })
                        .proxy(Proxy.NO_PROXY)
                        .pingInterval(15, TimeUnit.SECONDS)
                        .build()
                } else {
                    client
                }
                dropSocket(id)?.cancel()
                sockets[id] = connector.newWebSocket(request, listener(id, reply))
            }
        }
    }

    private fun discover(id: UInt, reply: ChatSocketReply) {
        discoveries.remove(id)?.cancel(true)
        val network = lan.network()
        if (network == null) {
            reply.event(id, "error") { put("message", NO_DIRECT_LAN) }
            return
        }
        lateinit var task: Future<*>
        task = discoveryWorker.submit {
            val result = runCatching { lan.search(network) }.getOrNull()
            main.post {
                if (discoveries[id] === task) {
                    discoveries.remove(id)
                    if (result == null) {
                        reply.event(id, "error") { put("message", "局域网发现不可用，可以手动填写地址。") }
                    } else {
                        reply.event(id, "discovered") { put("servers", result) }
                    }
                }
            }
        }
        discoveries[id] = task
    }

    // 锁屏可能冻结 WebView 的脚本。每次服务端 socket.write 对应一条二进制消息，
    // 只读取已登记的 EventFire；普通会话帧仍原样交给 WebView。
    private fun receiveTurn(id: UInt, bytes: ByteString) {
        val header = turnHeader ?: return
        val body = SOCKET_HEADER + header.size
        if (id != turnSocket || bytes.size <= body + 2 || bytes[0].toInt() != 1 ||
            !bytes.rangeEquals(SOCKET_HEADER, header, 0, header.size) ||
            bytes.asByteBuffer().getInt(9) != bytes.size - SOCKET_HEADER ||
            bytes[body].toInt() != 5
        ) return
        // ChatTurnState 是短 JSON 对象，长度为 RPC 的 VQL 编码。
        val size = bytes[body + 1].toInt()
        if (size <= 0 || bytes.size != body + 2 + size) return
        val json = bytes.substring(body + 2).utf8()
        if (json == "null") {
            reminder.update("", "", false)
            return
        }
        val event = try { JSONObject(json) } catch (_: JSONException) { return }
        val turnId = event.opt("turnId") as? String ?: return
        val state = event.optString("state")
        if (turnId.isNotEmpty() && state in listOf("busy", "completed", "interrupted"))
            reminder.update(turnId, state, false)
    }

    private fun listener(id: UInt, reply: ChatSocketReply) = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            onCurrent(id, webSocket) { reply.event(id, "open") }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            onCurrent(id, webSocket) {
                receiveTurn(id, bytes)
                val frame = ByteBuffer.allocate(ID_BYTES + bytes.size).putInt(id.toInt())
                frame.put(bytes.asByteBuffer())
                reply.frame(frame.array())
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            onCurrent(id, webSocket) {
                dropSocket(id)
                webSocket.close(1003, null)
                reply.event(id, "error") { put("message", "服务器返回了非二进制聊天消息。") }
            }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            onCurrent(id, webSocket) {
                dropSocket(id)
                reply.event(id, "close") {
                    put("code", code)
                    put("reason", reason)
                    put("wasClean", true)
                }
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            onCurrent(id, webSocket) {
                dropSocket(id)
                reply.event(id, "error") {
                    put("message", when {
                        response != null -> "服务器未接受 WebSocket 连接（HTTP " + response.code + "）。"
                        t is UnknownHostException -> "找不到服务器，请检查地址。"
                        t is SocketTimeoutException -> "连接服务器超时。"
                        t is SSLException -> "无法建立安全的服务器连接。"
                        else -> "无法连接服务器，请检查地址和网络。"
                    })
                }
            }
        }
    }

    private fun onCurrent(id: UInt, socket: WebSocket, handle: () -> Unit) {
        // 旧连接的回调可能晚于切换或取消，只向 Web 层转发现有连接的事件。
        main.post {
            if (sockets[id] === socket) handle()
        }
    }

    private fun ChatSocketReply.event(
        id: UInt,
        type: String,
        append: JSONObject.() -> Unit = {},
    ) {
        text(JSONObject().put("id", id.toLong()).put("type", type).apply(append).toString())
    }

    companion object {
        const val TEXT_FRAME_PREFIX = "~"
        private const val NO_DIRECT_LAN = "没有可直连的 Wi-Fi 或以太网，请检查网络与 VPN 设置。"
        fun encodeTextFrame(bytes: ByteArray): String =
            TEXT_FRAME_PREFIX + Base64.encodeToString(bytes, Base64.NO_WRAP)

        private const val SOCKET_HEADER = 13
        private const val ID_BYTES = 4
    }
}
