package com.zcode.chat

import android.os.Handler
import android.os.Looper
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONException
import org.json.JSONObject
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.nio.ByteBuffer
import javax.net.ssl.SSLException

internal class ChatSocketBridge {
    private val main = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder()
        .followRedirects(false)
        .build()
    private val sockets = mutableMapOf<UInt, WebSocket>()

    fun receive(message: WebMessageCompat, reply: JavaScriptReplyProxy) {
        when (message.type) {
            WebMessageCompat.TYPE_STRING -> control(message.data ?: return, reply)
            WebMessageCompat.TYPE_ARRAY_BUFFER -> {
                val bytes = message.arrayBuffer
                if (bytes.size < ID_BYTES) return
                val id = ByteBuffer.wrap(bytes).int.toUInt()
                val socket = sockets[id] ?: return
                if (!socket.send(bytes.toByteString(ID_BYTES, bytes.size - ID_BYTES))) {
                    sockets.remove(id)
                    socket.cancel()
                    reply.event(id, "error") { put("message", "无法向服务器发送消息。") }
                }
            }
        }
    }

    fun closeConnections() {
        val active = sockets.values.toList()
        sockets.clear()
        active.forEach(WebSocket::cancel)
    }

    fun dispose() {
        closeConnections()
        client.dispatcher.executorService.shutdown()
        client.connectionPool.evictAll()
    }

    private fun control(json: String, reply: JavaScriptReplyProxy) {
        val message = try {
            JSONObject(json)
        } catch (_: JSONException) {
            return
        }
        val value = message.optLong("id", -1)
        if (value !in 0..UInt.MAX_VALUE.toLong()) return
        val id = value.toUInt()

        when (message.optString("type")) {
            "close" -> sockets.remove(id)?.cancel()
            "connect" -> {
                val url = message.optString("url")
                val request = try {
                    require(url.startsWith("ws://") || url.startsWith("wss://"))
                    Request.Builder().url(url).build()
                } catch (_: IllegalArgumentException) {
                    reply.event(id, "error") { put("message", "服务器地址无效。") }
                    return
                }
                sockets.remove(id)?.cancel()
                sockets[id] = client.newWebSocket(request, listener(id, reply))
            }
        }
    }

    private fun listener(id: UInt, reply: JavaScriptReplyProxy) = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            onCurrent(id, webSocket) { reply.event(id, "open") }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            onCurrent(id, webSocket) {
                val frame = ByteBuffer.allocate(ID_BYTES + bytes.size).putInt(id.toInt())
                frame.put(bytes.asByteBuffer())
                reply.postMessage(frame.array())
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            onCurrent(id, webSocket) {
                sockets.remove(id)
                webSocket.close(1003, null)
                reply.event(id, "error") { put("message", "服务器返回了非二进制聊天消息。") }
            }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            onCurrent(id, webSocket) {
                sockets.remove(id)
                reply.event(id, "close") {
                    put("code", code)
                    put("reason", reason)
                    put("wasClean", true)
                }
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            onCurrent(id, webSocket) {
                sockets.remove(id)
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

    private fun JavaScriptReplyProxy.event(
        id: UInt,
        type: String,
        append: JSONObject.() -> Unit = {},
    ) {
        postMessage(JSONObject().put("id", id.toLong()).put("type", type).apply(append).toString())
    }

    private companion object {
        const val ID_BYTES = 4
    }
}
