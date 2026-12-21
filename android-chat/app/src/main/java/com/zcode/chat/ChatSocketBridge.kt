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
import okio.Buffer
import okio.ByteString
import okio.ByteString.Companion.encodeUtf8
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
        .pingInterval(15, TimeUnit.SECONDS)
        .build()
    private val sockets = mutableMapOf<UInt, WebSocket>()
    private var turnSocket: UInt? = null
    private var turnHeader: ByteString? = null
    private var turnDispose: ByteString? = null
    private var recovery: TurnRecovery? = null
    private var observedTurnId: String? = null
    private var expectedTurn: ExpectedTurn? = null
    private var input: InputReceipt? = null
    private var detachedSocket: UInt? = null
    private val discoveries = mutableMapOf<UInt, Future<*>>()
    private val discoveryWorker = Executors.newFixedThreadPool(2)

    fun receiveText(message: String, reply: ChatSocketReply, openExternal: (String) -> Boolean) {
        if (!message.startsWith(TEXT_FRAME_PREFIX)) {
            control(message, reply, openExternal)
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
            connectionLost(id)
            socket.cancel()
            reply.event(id, "error") { put("message", "无法向服务器发送消息。") }
        }
    }

    private fun disposeNativeListener() {
        turnDispose?.let { sockets[turnSocket]?.send(it) }
        turnDispose = null
    }

    private fun detachTurn() {
        disposeNativeListener()
        recovery?.close()
        recovery = null
        turnSocket = null
        turnHeader = null
        observedTurnId = null
        expectedTurn = null
        reminder.resetWaiting()
        syncStarting()
    }

    private fun syncStarting() = reminder.setStarting(input != null || expectedTurn != null)

    private fun connectionLost(id: UInt) {
        sockets.remove(id)
        if (detachedSocket == id) detachedSocket = null
        if (input?.socketId == id) {
            input = null
            syncStarting()
        }
        if (id != turnSocket) return
        // 不能等网页重新获得焦点才恢复提醒。断线只恢复握手及当前回合监听，不恢复写命令。
        turnSocket = null
        if (reminder.awaitingCompletion) recovery?.retry() else detachTurn()
    }

    private fun dropSocket(id: UInt): WebSocket? {
        if (input?.socketId == id) {
            input = null
            syncStarting()
        }
        if (detachedSocket == id) detachedSocket = null
        if (turnSocket == id) detachTurn()
        return sockets.remove(id)
    }

    fun closeConnections() {
        // 页面先销毁时保留正在等待回执或新回合的连接，但不再投递给旧 WebView。
        val keep = input?.socketId ?: turnSocket.takeIf { expectedTurn != null } ?: detachedSocket
        detachedSocket = keep
        turnSocket?.takeIf { it != keep }?.let { sockets[it]?.cancel(); connectionLost(it) }
        val iterator = sockets.iterator()
        while (iterator.hasNext()) {
            val (id, socket) = iterator.next()
            if (id == keep) continue
            iterator.remove()
            socket.cancel()
        }
        discoveries.values.forEach { it.cancel(true) }
        discoveries.clear()
    }

    private fun control(json: String, reply: ChatSocketReply, openExternal: (String) -> Boolean) {
        val message = try {
            JSONObject(json)
        } catch (_: JSONException) {
            return
        }
        val type = message.optString("type")
        if (type == "completion-reminder.scope") {
            val key = (message.opt("serverKey") as? String)?.takeIf { it.isNotEmpty() }
            if (key != reminder.serverKey) {
                input = null
                detachTurn()
                detachedSocket?.let(::closeDetachedIfDone)
            }
            reminder.setScope(key)
            return
        }
        if (type == "completion-reminder.get" || type == "completion-reminder.set" || type == "completion-reminder.stop") {
            reminder.handleControl(message)
            return
        }
        val value = message.optLong("id", -1)
        if (value !in 0..UInt.MAX_VALUE.toLong()) return
        val id = value.toUInt()

        when (type) {
            "turn-listen" -> {
                if (!isReminderSocket(id)) return
                val sessionId = message.getString("sessionId")
                if (input?.registration?.optString("sessionId") != sessionId) input = null
                watchTurn(id, message, sessionId, message.getJSONArray("header").toBytes(),
                    message.getJSONArray("listen").toBytes())
                syncStarting()
                detachedSocket?.let(::closeDetachedIfDone)
            }
            "turn-dispose" -> if (turnSocket == id && turnDispose == null) detachTurn()
            "turn-input" -> {
                if (!isReminderSocket(id)) return
                // 发出输入前先登记等待，即使在回执到来前锁屏，也能在 Activity 暂停时接管接收。
                val failures = message.getJSONArray("errors")
                val previousTurnId = observedTurnId.takeIf {
                    message.optString("sessionId") == recovery?.sessionId
                }
                input = InputReceipt(id, message, message.getJSONArray("success").toBytes(),
                    failures.getJSONArray(0).toBytes(), failures.getJSONArray(1).toBytes(), previousTurnId)
                syncStarting()
            }
            "copy" -> {
                val text = message.opt("text") as? String ?: return
                if (runCatching { copyText(text) }.isSuccess) {
                    reply.event(id, "copied")
                } else {
                    reply.event(id, "error") { put("message", "无法写入系统剪贴板。") }
                }
            }
            "open-external" -> {
                if (openExternal(message.optString("url"))) {
                    reply.event(id, "external-opened")
                } else {
                    reply.event(id, "error") { put("message", "无法打开外部链接。") }
                }
            }
            "close" -> dropSocket(id)?.cancel()
            "cancel-discovery" -> discoveries.remove(id)?.cancel(true)
            "discover" -> discover(id, reply)
            "connect" -> {
                val url = message.optString("url")
                val request = try {
                    require(url.startsWith("ws://") || url.startsWith("wss://"))
                    Request.Builder().url(url).apply {
                        (message.opt("serverKey") as? String)?.let { tag(ReminderServer::class.java, ReminderServer(it)) }
                    }.build()
                } catch (_: IllegalArgumentException) {
                    reply.event(id, "error") { put("message", "服务器地址无效。") }
                    return
                }
                val connector = connector(message.optBoolean("directLan"))
                if (connector == null) {
                    reply.event(id, "error") { put("message", NO_DIRECT_LAN) }
                    return
                }
                dropSocket(id)?.cancel()
                sockets[id] = connector.newWebSocket(request, listener(id, reply))
            }
        }
    }

    private data class ReminderServer(val key: String)

    private fun isReminderSocket(id: UInt): Boolean {
        val server = sockets[id]?.request()?.tag(ReminderServer::class.java) ?: return false
        return server.key == reminder.serverKey
    }

    private fun connector(directLan: Boolean): OkHttpClient? {
        if (!directLan) return client
        // 重连时重新选网；息屏后重新连上的 Wi-Fi 不再是原来的 Network。
        val network = lan.network() ?: return null
        return client.newBuilder()
            .socketFactory(network.socketFactory)
            .dns(object : Dns {
                override fun lookup(hostname: String): List<InetAddress> =
                    network.getAllByName(hostname).toList()
            })
            .proxy(Proxy.NO_PROXY)
            .build()
    }

    private fun org.json.JSONArray.toBytes(): ByteString =
        ByteArray(length()) { optInt(it).toByte() }.toByteString()

    private fun watchTurn(
        id: UInt,
        registration: JSONObject,
        sessionId: String,
        header: ByteString,
        listen: ByteString,
        dispose: ByteString? = null,
    ) {
        val socket = sockets[id] ?: return
        disposeNativeListener()
        if (sessionId != recovery?.sessionId) {
            observedTurnId = null
            expectedTurn = null
            reminder.resetWaiting()
        }
        recovery?.close()
        recovery = TurnRecovery(socket.request(), registration, sessionId, listen)
        turnSocket = id
        turnHeader = header
        turnDispose = dispose
    }

    private data class ExpectedTurn(val previousId: String?)

    private data class InputReceipt(
        val socketId: UInt,
        val registration: JSONObject,
        val success: ByteString,
        val error: ByteString,
        val errorObject: ByteString,
        val previousTurnId: String?,
    )

    private fun receiveInputReceipt(id: UInt, bytes: ByteString) {
        val receipt = input?.takeIf { it.socketId == id } ?: return
        val registration = receipt.registration
        val response = bytes.rpcJson(receipt.success)
        if (response == null && !bytes.hasRpcHeader(receipt.error) && !bytes.hasRpcHeader(receipt.errorObject)) return

        val ack = response?.let(::readObject)
        if (ack != null && ack.optString("commandId") != registration.getString("commandId")) return
        val result = ack?.optJSONObject("result")
        val sessionId = when (ack?.optString("status")) {
            "accepted", "duplicate" -> when (result?.optString("type")) {
                "createSession" -> result.optJSONObject("input")?.let { result.getString("sessionId") }
                "inputAccepted" -> registration.getString("sessionId")
                else -> null
            }
            else -> null
        }
        input = null
        if (sessionId != null) {
            val sameSession = sessionId == recovery?.sessionId
            val needsSubscription = !sameSession || turnSocket != id
            val engineStarted = sameSession && observedTurnId != receipt.previousTurnId
            val listen = if (needsSubscription) {
                val body = Buffer().write(registration.getJSONArray("listenHeader").toBytes())
                val argument = sessionId.encodeUtf8()
                body.writeByte(1)
                body.writeVql(argument.size)
                body.write(argument)
                val frame = body.rpcFrame()
                val dispose = Buffer().write(registration.getJSONArray("disposeHeader").toBytes()).rpcFrame()
                watchTurn(id, registration, sessionId, registration.getJSONArray("eventHeader").toBytes(), frame, dispose)
                frame
            } else null
            // 续聊 ACK 同样不能代替 busy。保留接收服务直到看见新回合；重订阅返回的旧回合不能结清这次等待。
            val startsTurn = result?.optString("delivery") == "startNow" || result?.optString("type") == "createSession"
            if (!engineStarted && startsTurn && (ack?.optString("status") == "accepted" || !sameSession)) {
                expectedTurn = ExpectedTurn(receipt.previousTurnId)
            }
            if (listen != null && sockets[id]?.send(listen) == false) connectionLost(id)
        }
        syncStarting()
        closeDetachedIfDone(id)
    }

    private fun closeDetachedIfDone(id: UInt) {
        if (detachedSocket != id || input?.socketId == id ||
            (turnSocket == id && reminder.awaitingCompletion)
        ) return
        sockets[id]?.cancel()
        connectionLost(id)
    }

    private fun Buffer.rpcFrame(): ByteString {
        val frame = Buffer().writeByte(1).writeInt(0).writeInt(0).writeInt(size.toInt())
        frame.write(this, size)
        return frame.readByteString()
    }

    private fun Buffer.writeVql(size: Int) {
        var rest = size
        while (rest >= 128) {
            writeByte(rest or 128)
            rest = rest ushr 7
        }
        writeByte(rest)
    }

    private fun ByteString.hasRpcHeader(header: ByteString): Boolean =
        size > SOCKET_HEADER + header.size &&
            this[0].toInt() == 1 &&
            asByteBuffer().getInt(9) == size - SOCKET_HEADER &&
            rangeEquals(SOCKET_HEADER, header, 0, header.size)

    private fun ByteString.rpcJson(header: ByteString): String? {
        if (!hasRpcHeader(header)) return null
        var offset = SOCKET_HEADER + header.size
        if (this[offset++].toInt() != 5) return null
        var length = 0
        for (shift in 0..28 step 7) {
            if (offset == size) return null
            val next = this[offset++].toInt() and 255
            if (shift == 28 && next > 7) return null
            length = length or ((next and 127) shl shift)
            if (next < 128) return if (size - offset == length) substring(offset).utf8() else null
        }
        return null
    }

    private fun readObject(json: String): JSONObject? =
        try { JSONObject(json) } catch (_: JSONException) { null }

    private inner class TurnRecovery(
        val request: Request,
        private val registration: JSONObject,
        val sessionId: String,
        private val listen: ByteString,
    ) : WebSocketListener() {
        private val steps = registration.getJSONArray("handshake")
        private val delays = longArrayOf(500, 1000, 2000, 4000, 8000)
        private var attempt = 0
        private var step = 0
        private var socket: WebSocket? = null
        private var unwatch: (() -> Unit)? = null

        fun close() {
            unwatch?.invoke()
            unwatch = null
            socket?.cancel()
            socket = null
        }

        fun retry() {
            close()
            if (attempt == delays.size || steps.length() != 2) {
                detachTurn()
                return
            }
            main.postDelayed({
                if (recovery !== this) return@postDelayed
                val network = connector(registration.optBoolean("directLan"))
                step = 0
                if (network != null) {
                    socket = network.newWebSocket(request, this)
                    return@postDelayed
                }
                // 断网不等于服务器拒绝连接。仅等系统报告新的局域网，避免在后台用完重试次数。
                attempt--
                reminder.waitForLan(true)
                unwatch = lan.watchAvailability {
                    main.post {
                        if (recovery === this && unwatch != null) {
                            reminder.waitForLan(false)
                            retry()
                        }
                    }
                }
            }, delays[attempt++])
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            main.post {
                if (socket !== webSocket || recovery !== this) return@post
                if (step > steps.length()) {
                    if (receiveTurn(bytes)) {
                        if (!reminder.awaitingCompletion) detachTurn() else attempt = 0
                    }
                    return@post
                }
                // 服务端先发 Initialize；之后每次只在上一条握手成功时发送下一帧。
                if (step > 0) {
                    val expected = steps.getJSONObject(step - 1).getJSONArray("success").toBytes()
                    if (!bytes.rangeEquals(SOCKET_HEADER, expected, 0, expected.size)) {
                        detachTurn()
                        return@post
                    }
                }
                val next = if (step < steps.length()) steps.getJSONObject(step).getJSONArray("request").toBytes()
                    else listen
                step++
                if (!webSocket.send(next)) retry()
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            main.post { if (socket === webSocket) retry() }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            main.post { if (socket === webSocket) retry() }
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
    private fun receiveTurn(bytes: ByteString): Boolean {
        val watch = recovery ?: return false
        val server = watch.request.tag(ReminderServer::class.java) ?: return false
        val header = turnHeader ?: return false
        val json = bytes.rpcJson(header) ?: return false
        if (json == "null") {
            if (expectedTurn == null) {
                observedTurnId = null
                reminder.resetWaiting()
            }
            return true
        }
        val event = readObject(json) ?: return false
        val turnId = event.opt("turnId") as? String ?: return false
        val state = event.optString("state")
        if (turnId.isEmpty() || (state != "busy" && state != "completed" && state != "interrupted")) return false
        val expected = expectedTurn
        if (expected != null && turnId == expected.previousId) return true
        observedTurnId = turnId
        reminder.update(server.key, watch.sessionId, turnId, state, expected != null)
        expectedTurn = null
        syncStarting()
        return true
    }

    private fun listener(id: UInt, reply: ChatSocketReply) = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            onCurrent(id, webSocket) { reply.event(id, "open") }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            onCurrent(id, webSocket) {
                val detached = id == detachedSocket
                receiveInputReceipt(id, bytes)
                if (id == turnSocket && receiveTurn(bytes)) closeDetachedIfDone(id)
                if (!detached) {
                    val frame = ByteBuffer.allocate(ID_BYTES + bytes.size).putInt(id.toInt())
                    frame.put(bytes.asByteBuffer())
                    reply.frame(frame.array())
                }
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
                val detached = id == detachedSocket
                connectionLost(id)
                if (detached) return@onCurrent
                reply.event(id, "close") {
                    put("code", code)
                    put("reason", reason)
                    put("wasClean", true)
                }
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            onCurrent(id, webSocket) {
                val detached = id == detachedSocket
                connectionLost(id)
                if (detached) return@onCurrent
                reply.event(id, "error") {
                    put("message", when {
                        response != null -> "服务器拒绝连接（HTTP " + response.code + "），请确认地址指向 OMP Chat 并允许 WebSocket 转发。"
                        t is UnknownHostException -> "找不到服务器，请检查域名拼写和手机网络。"
                        t is SocketTimeoutException -> "连接服务器超时，请确认手机能访问该地址并检查服务端口。"
                        t is SSLException -> "安全连接失败，请核对 HTTPS 地址和服务器证书。"
                        else -> "无法连接服务器，请确认 Chat 已启动，地址和端口正确，手机能访问该网络。"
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
