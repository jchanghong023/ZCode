package com.zcode.chat

import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.util.UUID

private const val CHANNEL = "chat_turn"
private const val WAITING = 41
private const val COMPLETE = 42
private const val STOP = "com.zcode.chat.STOP_REMINDER"

private fun Context.notification(title: String) =
    NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_chat_notification)
        .setContentTitle(title)
        .setSilent(true)
        .setContentIntent(PendingIntent.getActivity(
            this, 0, Intent(this, ChatActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        ))

private fun Context.completion(eventId: String? = null) = notification("任务已完成").apply {
    if (eventId != null) {
        val stop = PendingIntent.getBroadcast(
            this@completion, 0, Intent(STOP).setPackage(packageName)
                .setData(Uri.fromParts("zcode-reminder", eventId, null)), PendingIntent.FLAG_IMMUTABLE,
        )
        setDeleteIntent(stop)
        addAction(R.drawable.ic_chat_notification, "停止响铃", stop)
    } else {
        setAutoCancel(true)
    }
}

class ChatMessageService : Service() {
    private val wake by lazy {
        getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "omp:chat-turn")
    }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        (application as ChatApplication).reminder.serviceStarted(this)
        return START_NOT_STICKY
    }

    internal fun show(eventId: String?, offline: Boolean, ringing: Boolean) {
        val notification = if (eventId != null) completion(eventId) else
            notification(if (offline) "等待局域网恢复" else "正在接收会话消息").setOngoing(true)
        val type = when {
            ringing && Build.VERSION.SDK_INT >= 29 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            Build.VERSION.SDK_INT >= 34 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
            else -> 0
        }
        // 完成时替换等待通知；通知栏与后台接收方均按完成通知 ID 识别本轮结果。
        ServiceCompat.startForeground(this, if (eventId == null) WAITING else COMPLETE, notification.build(), type)
        // 播放和接收期间维持 CPU；失去局域网时只等系统网络回调。
        if (offline && eventId == null) {
            if (wake.isHeld) wake.release()
        } else if (!wake.isHeld) wake.acquire()
    }

    internal fun finish() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        if (wake.isHeld) wake.release()
        stopSelf()
    }

    override fun onDestroy() {
        if (wake.isHeld) wake.release()
        (application as ChatApplication).reminder.serviceDestroyed(this)
        super.onDestroy()
    }
}

internal class ChatReminder(private val app: ChatApplication) {
    private data class Session(val server: String, val id: String)
    private data class Completion(val session: Session, val eventId: String = UUID.randomUUID().toString())
    private enum class Playback { RING, VIBRATE }
    private data class Alert(val completion: Completion, val playback: Playback, val startedAt: Long)

    private val manager = app.getSystemService(NotificationManager::class.java)
    private val audio = app.getSystemService(AudioManager::class.java)
    private val power = app.getSystemService(PowerManager::class.java)
    private val keyguard = app.getSystemService(KeyguardManager::class.java)
    @Suppress("DEPRECATION")
    private val vibrator = app.getSystemService(Vibrator::class.java)
    private val main = Handler(Looper.getMainLooper())
    private val service = Intent(app, ChatMessageService::class.java)
    private var runningService: ChatMessageService? = null
    private var serviceStarting = false
    private val prefs = app.getSharedPreferences("completion_reminder", Context.MODE_PRIVATE)
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
    private var mode = prefs.getString("mode", "ring") ?: "ring"
    private var autoStop = prefs.getBoolean("autoStop", true)
    private var seconds = prefs.getInt("seconds", 60)

    var serverKey: String? = null
        private set
    private var completed: Completion? = null
    private var alert: Alert? = null
    private var player: MediaPlayer? = null
    private val timeout = Runnable { stop(keepNotification = !inUse) }
    private var host: ChatActivity? = null
    private var resumed = false
    private val inUse: Boolean
        get() = resumed && power.isInteractive && !keyguard.isKeyguardLocked && !keyguard.isDeviceLocked

    private var offline = false
    private var waiting: Pair<Session, String>? = null
    private var starting = false
    private val settledTurns = mutableMapOf<Session, String>()
    val awaitingCompletion: Boolean get() = starting || waiting != null

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.action) {
                STOP -> if (intent.data?.schemeSpecificPart == alert?.completion?.eventId) stop()
                Intent.ACTION_SCREEN_OFF, Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT -> syncVisibility()
                else -> {
                    val current = alert ?: return
                    if (allowedPlayback() != current.playback) stop(keepNotification = !inUse)
                }
            }
        }
    }

    init {
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel(
                CHANNEL, "会话消息与完成提醒", NotificationManager.IMPORTANCE_LOW,
            ).apply { setSound(null, null) })
        }
        ContextCompat.registerReceiver(app, receiver, IntentFilter(STOP).apply {
            addDataScheme("zcode-reminder")
        }, ContextCompat.RECEIVER_NOT_EXPORTED)
        ContextCompat.registerReceiver(app, receiver, IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
            addAction(AudioManager.RINGER_MODE_CHANGED_ACTION)
            addAction(NotificationManager.ACTION_INTERRUPTION_FILTER_CHANGED)
        }, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    fun attach(activity: ChatActivity) { host = activity }

    fun detach(activity: ChatActivity) {
        if (host !== activity) return
        host = null
        resumed = false
        syncVisibility()
    }

    fun setResumed(activity: ChatActivity, value: Boolean) {
        if (host !== activity) return
        resumed = value
        syncVisibility()
    }

    private fun syncVisibility() {
        if (inUse) {
            if (autoStop && alert != null) stop()
            else if (alert == null) manager.cancel(COMPLETE)
        }
        if (alert == null) syncService()
        publish()
    }

    fun setScope(key: String?) {
        if (serverKey == key) {
            publish()
            return
        }
        serverKey = key
        completed = null
        stop()
        manager.cancel(COMPLETE)
        publish()
    }

    fun handleControl(message: JSONObject) {
        when (message.optString("type")) {
            "completion-reminder.set" -> {
                val nextMode = (message.opt("mode") as? String)
                    ?.takeIf { it == "ring" || it == "vibrate" || it == "notification" } ?: mode
                val nextAutoStop = message.opt("autoStop") as? Boolean ?: autoStop
                val nextSeconds = when (val value = message.opt("seconds")) {
                    15, 30, 60, 120 -> value as Int
                    else -> seconds
                }
                val modeChanged = mode != nextMode
                mode = nextMode
                autoStop = nextAutoStop
                seconds = nextSeconds
                prefs.edit().putString("mode", mode).putBoolean("autoStop", autoStop)
                    .putInt("seconds", seconds).apply()
                val current = alert
                if (current != null) {
                    if ((autoStop && inUse) || modeChanged) stop(keepNotification = !inUse)
                    else scheduleTimeout(current)
                }
                publish()
            }
            "completion-reminder.stop" -> {
                val current = alert?.completion ?: return
                if (message.opt("serverKey") == current.session.server && message.opt("eventId") == current.eventId) stop()
            }
            "completion-reminder.get" -> publish()
        }
    }

    private fun publish() {
        val activity = host ?: return
        val active = alert?.completion
        activity.publishReminderState(JSONObject()
            .put("serverKey", serverKey ?: JSONObject.NULL)
            .put("mode", mode).put("autoStop", autoStop).put("seconds", seconds)
            .put("foreground", inUse)
            .put("activeSessionId", active?.session?.id ?: JSONObject.NULL)
            .put("activeEventId", active?.eventId ?: JSONObject.NULL)
            .put("completedSessionId", completed?.session?.id ?: JSONObject.NULL)
            .put("completedEventId", completed?.eventId ?: JSONObject.NULL))
    }

    fun setStarting(value: Boolean) {
        if (starting == value) return
        starting = value
        if (alert == null) syncService()
    }

    fun waitForLan(offline: Boolean) {
        if (this.offline == offline) return
        this.offline = offline
        if (awaitingCompletion && alert == null) syncService()
    }

    fun resetWaiting() {
        waiting = null
        offline = false
        if (alert == null) syncService()
    }

    private val needsService: Boolean get() = alert != null || (!inUse && awaitingCompletion)

    fun serviceStarted(instance: ChatMessageService) {
        serviceStarting = false
        val newlyRunning = runningService !== instance
        runningService = instance
        // 即使任务在系统交付 onStartCommand 前已经结束，也要先履行前台服务启动契约。
        if (!showService(instance)) {
            runningService = null
            instance.finish()
            stop(keepNotification = !inUse)
        } else if (!needsService) {
            runningService = null
            instance.finish()
        } else if (newlyRunning) {
            alert?.let(::beginPlayback)
        }
    }

    fun serviceDestroyed(instance: ChatMessageService) {
        if (runningService !== instance) return
        runningService = null
        // 系统停止接收服务时，不能继续持有铃声或重复拉起前台服务。
        if (alert != null) {
            releasePlayback()
            publish()
        }
    }

    private val version by lazy { app.packageManager.getPackageInfo(app.packageName, 0).versionName }

    private fun reportFailure(stage: String, reason: String) {
        Log.w("ChatReminder", "version=$version event=${completed?.eventId} stage=$stage reason=$reason")
    }

    private fun showService(instance: ChatMessageService): Boolean {
        val current = alert
        return try {
            instance.show(current?.completion?.eventId, offline, current?.playback == Playback.RING)
            true
        } catch (error: IllegalStateException) {
            reportFailure("foreground-notification", error.javaClass.simpleName)
            false
        } catch (error: SecurityException) {
            reportFailure("foreground-permission", error.javaClass.simpleName)
            false
        }
    }

    private fun syncService(): Boolean {
        val instance = runningService
        if (!needsService) {
            runningService = null
            instance?.finish()
            return true
        }
        // 已在前台时原地更新通知和服务类型，不从后台再次请求启动。
        if (instance != null) return showService(instance)
        if (serviceStarting) return true
        return try {
            ContextCompat.startForegroundService(app, service)
            serviceStarting = true
            true
        } catch (error: IllegalStateException) {
            reportFailure("start-service", error.javaClass.simpleName)
            false
        } catch (error: SecurityException) {
            reportFailure("start-permission", error.javaClass.simpleName)
            false
        }
    }

    fun update(server: String, sessionId: String, id: String, state: String, firstSnapshot: Boolean) {
        if (server != serverKey) return
        offline = false
        val session = Session(server, sessionId)
        if (state == "busy") {
            waiting = (session to id).takeIf { settledTurns[session] != id }
            if (alert == null) syncService()
            return
        }
        val eligible = waiting == (session to id) || firstSnapshot
        waiting = null
        val fresh = id.isNotEmpty() && settledTurns.put(session, id) != id
        if (state != "completed" || !eligible || !fresh || inUse) {
            if (alert == null) syncService()
            return
        }

        val result = Completion(session)
        completed = result
        releasePlayback()
        manager.cancel(COMPLETE)
        val playback = allowedPlayback()
        if (playback == null) {
            syncService()
            notifyCompletion()
            publish()
            return
        }
        val current = Alert(result, playback, SystemClock.elapsedRealtime())
        alert = current
        // 等待服务直接切到播放；系统拒绝后台启动时只保留普通完成通知。
        if (!syncService()) {
            stop(keepNotification = true)
            return
        }
        scheduleTimeout(current)
        if (runningService != null && alert === current) beginPlayback(current)
        publish()
    }

    private fun beginPlayback(current: Alert) {
        if (SystemClock.elapsedRealtime() >= current.startedAt + seconds * 1000L ||
            (inUse && autoStop) || allowedPlayback() != current.playback
        ) {
            stop(keepNotification = !inUse)
            return
        }
        when (current.playback) {
            Playback.VIBRATE -> runCatching { vibrate() }.onFailure {
                reportFailure("vibrate", it.javaClass.simpleName)
                stop(keepNotification = !inUse)
            }
            Playback.RING -> playRingtone()
        }
    }

    private fun notificationsAllowed(): Boolean = manager.areNotificationsEnabled() &&
        (Build.VERSION.SDK_INT < 26 || manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)

    private fun allowedPlayback(): Playback? {
        if (mode == "notification" || !notificationsAllowed() ||
            manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) return null
        return when (audio.ringerMode) {
            AudioManager.RINGER_MODE_VIBRATE -> Playback.VIBRATE.takeIf { vibrator.hasVibrator() }
            AudioManager.RINGER_MODE_NORMAL -> if (mode == "vibrate") Playback.VIBRATE.takeIf { vibrator.hasVibrator() }
                else Playback.RING.takeIf { audio.getStreamVolume(AudioManager.STREAM_RING) > 0 }
            else -> null
        }
    }

    private fun scheduleTimeout(current: Alert) {
        main.removeCallbacks(timeout)
        val remaining = current.startedAt + seconds * 1000L - SystemClock.elapsedRealtime()
        if (remaining <= 0) timeout.run() else main.postDelayed(timeout, remaining)
    }

    private fun playRingtone() {
        val sound = MediaPlayer()
        player = sound
        runCatching {
            sound.setAudioAttributes(attributes)
            sound.setDataSource(app, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))
            sound.isLooping = true
            sound.setOnPreparedListener {
                if (player === it) {
                    if ((inUse && autoStop) || allowedPlayback() != Playback.RING) stop(keepNotification = !inUse)
                    else runCatching { it.start() }.onFailure { error ->
                        reportFailure("ringtone-start", error.javaClass.simpleName)
                        stop(keepNotification = !inUse)
                    }
                }
            }
            sound.setOnErrorListener { failed, what, extra ->
                if (player === failed) {
                    reportFailure("ringtone-play", "MediaPlayer code=$what extra=$extra")
                    stop(keepNotification = !inUse)
                }
                true
            }
            sound.prepareAsync()
        }.onFailure {
            reportFailure("ringtone-prepare", it.javaClass.simpleName)
            stop(keepNotification = !inUse)
        }
    }

    @Suppress("DEPRECATION")
    private fun vibrate() {
        val pattern = longArrayOf(0, 450, 750)
        if (Build.VERSION.SDK_INT >= 26)
            vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0), attributes)
        else vibrator.vibrate(pattern, 0, attributes)
    }

    private fun releasePlayback() {
        val current = alert ?: return
        alert = null
        main.removeCallbacks(timeout)
        player?.release()
        player = null
        if (current.playback == Playback.VIBRATE) vibrator.cancel()
    }

    private fun notifyCompletion() {
        if (notificationsAllowed()) manager.notify(COMPLETE, app.completion().build())
    }

    private fun stop(keepNotification: Boolean = false) {
        if (alert == null) return
        releasePlayback()
        syncService()
        if (keepNotification) notifyCompletion() else manager.cancel(COMPLETE)
        publish()
    }
}
