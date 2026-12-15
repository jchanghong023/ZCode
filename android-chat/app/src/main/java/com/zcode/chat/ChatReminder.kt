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
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

private const val CHANNEL = "chat_turn"
private const val WAITING = 41
private const val COMPLETE = 42
private const val STOP = "com.zcode.chat.STOP_REMINDER"

private fun Context.notification(title: String) =
    NotificationCompat.Builder(this, CHANNEL)
        // 系统按透明度着色；使用带圆底的启动器图标会盖住气泡轮廓。
        .setSmallIcon(R.drawable.ic_chat_notification)
        .setContentTitle(title)
        .setSilent(true)
        .setContentIntent(PendingIntent.getActivity(
            this, 0, Intent(this, ChatActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        ))

private fun Context.completion(id: String): android.app.Notification {
    val cancel = PendingIntent.getBroadcast(
        this, 0, Intent(STOP).setPackage(packageName).putExtra("turn", id),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    return notification("会话已完成")
        .setDeleteIntent(cancel)
        .addAction(R.drawable.ic_chat_notification, "停止提醒", cancel)
        .build()
}

class ChatMessageService : Service() {
    private val wake by lazy {
        getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "omp:chat-turn")
    }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val turn = intent?.getStringExtra("turn")
        val offline = intent?.getBooleanExtra("offline", false) == true
        if (turn == null) {
            ServiceCompat.startForeground(
                this, WAITING, notification(if (offline) "等待局域网恢复" else "正在接收会话消息")
                    .setOngoing(true).build(),
                if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING else 0,
            )
        } else {
            ServiceCompat.startForeground(
                this, COMPLETE, completion(turn),
                if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0,
            )
        }
        // 前台通知本身不保持 CPU 运行。只在接收、恢复连接及播放期间持有，重连失败或停止即释放。
        if (offline) {
            if (wake.isHeld) wake.release()
        } else if (!wake.isHeld) wake.acquire()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        if (wake.isHeld) wake.release()
        super.onDestroy()
    }
}

internal class ChatReminder(private val app: ChatApplication) {
    private val manager = app.getSystemService(NotificationManager::class.java)
    private val audio = app.getSystemService(AudioManager::class.java)
    private val power = app.getSystemService(PowerManager::class.java)
    private val keyguard = app.getSystemService(KeyguardManager::class.java)
    private val inUse: Boolean
        get() = chatInForeground && power.isInteractive && !keyguard.isKeyguardLocked && !keyguard.isDeviceLocked

    var chatInForeground = false
        set(value) {
            if (field == value) return
            field = value
            // 在 Activity 尚可启动前台服务的 onPause 阶段接管等待，不能等网页收到下一个数据包。
            if (awaitingCompletion && !playing) syncService()
        }

    private var offline = false
    private val service = Intent(app, ChatMessageService::class.java)
    private var waiting: String? = null
    private var starting = false
    private var lastCompleted: String? = null
    val awaitingCompletion: Boolean get() = starting || waiting != null
    private var connected = false
    private var playing = false
    private var alerting: String? = null
    val isAlerting: Boolean get() = alerting != null
    private var player: MediaPlayer? = null
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()

    private var stopButton: Button? = null
    private var host: ChatActivity? = null

    fun attach(activity: ChatActivity): Button {
        host = activity
        val density = activity.resources.displayMetrics.density
        val touch = (48 * density).toInt()
        val button = Button(activity).apply {
            stopButton = this
            text = "停止提醒"
            minWidth = touch
            minHeight = touch
            minimumWidth = touch
            minimumHeight = touch
            setTextColor(Color.rgb(24, 38, 56))
            setPadding((16 * density).toInt(), 0, (16 * density).toInt(), 0)
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = 24 * density
                setColor(Color.rgb(232, 240, 250))
                setStroke((1 * density).toInt(), Color.rgb(188, 203, 222))
            }
            // 顶部独立保留 48dp 的提醒条；WebView 通过 android-reminder-visible 让出同一高度。
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                WRAP_CONTENT, touch, Gravity.TOP or Gravity.CENTER_HORIZONTAL,
            )
            setOnClickListener { stop() }
        }
        stopButton = button
        activity.refreshReminderBar()
        return button
    }

    internal fun setStopButtonVisible(visible: Boolean) {
        stopButton?.visibility = if (visible) View.VISIBLE else View.GONE
    }

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == STOP) {
                if (intent.getStringExtra("turn") == alerting) stop()
            } else if (intent.action == Intent.ACTION_SCREEN_OFF || intent.action == Intent.ACTION_USER_PRESENT) {
                // 部分系统锁屏和 Activity 切换顺序不同，按真实屏幕状态更新接收服务。
                if (awaitingCompletion && !playing) syncService()
            } else if (alerting != null) {
                silence()
            }
        }
    }

    init {
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(NotificationChannel(
                CHANNEL, "会话消息与完成提醒", NotificationManager.IMPORTANCE_LOW,
            ).apply { setSound(null, null) })
        }
        ContextCompat.registerReceiver(app, receiver, IntentFilter().apply {
            addAction(STOP)
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_USER_PRESENT)
            addAction(AudioManager.RINGER_MODE_CHANGED_ACTION)
            addAction(NotificationManager.ACTION_INTERRUPTION_FILTER_CHANGED)
        }, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    fun setStarting(value: Boolean) {
        if (starting == value) return
        starting = value
        syncService()
    }

    fun waitForLan(offline: Boolean) {
        this.offline = offline
        if (awaitingCompletion && !playing) syncService()
    }

    private fun syncService() {
        val intent = Intent(service).putExtra("offline", offline)
        if (playing) intent.putExtra("turn", alerting)
        else if (inUse || (!starting && (!connected || waiting == null))) {
            app.stopService(service)
            return
        }
        try {
            ContextCompat.startForegroundService(app, intent)
        } catch (_: IllegalStateException) {
            // 系统限制后台启动时仍保留可手动停止的通知。
            alerting?.let { manager.notify(COMPLETE, app.completion(it)) }
        }
    }

    fun disconnect() {
        connected = false
        if (!playing) syncService()
    }

    fun update(id: String, state: String, firstSnapshot: Boolean) {
        connected = true
        offline = false
        if (state == "busy" && id.isNotEmpty()) {
            waiting = id
            syncService()
            return
        }
        val completed = state == "completed" && lastCompleted != id && (waiting == id || firstSnapshot)
        waiting = null
        if (!completed || !manager.areNotificationsEnabled() ||
            (Build.VERSION.SDK_INT >= 26 &&
                manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE)
        ) {
            syncService()
            return
        }

        lastCompleted = id
        // 之前只跳过播放，仍会发送通知、显示停止按钮，振动模式还会振动。
        // 先记录已结清，再按完成当刻分流；不改写另一轮已响起的提醒，也不在锁屏后补发。
        if (inUse) {
            if (!playing) syncService()
            return
        }
        val mode = audio.ringerMode
        stop()
        alerting = id
        host?.refreshReminderBar()
        playing = manager.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL &&
            (mode == AudioManager.RINGER_MODE_VIBRATE ||
                (mode == AudioManager.RINGER_MODE_NORMAL && audio.getStreamVolume(AudioManager.STREAM_RING) > 0))
        // 等待直接切换到播放，避免在锁屏时先退出前台、再被系统禁止启动。
        syncService()
        if (!playing) {
            manager.notify(COMPLETE, app.completion(id))
            return
        }
        when (mode) {
            AudioManager.RINGER_MODE_VIBRATE -> vibrate()
            AudioManager.RINGER_MODE_NORMAL -> {
                val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                val sound = MediaPlayer()
                player = sound
                runCatching {
                    sound.setAudioAttributes(attributes)
                    sound.setDataSource(app, uri)
                    sound.isLooping = true
                    sound.setOnPreparedListener {
                        // 只拦截尚未起声的异步准备结果，不中断已经播放的后台铃声。
                        if (player === it) {
                            if (inUse) stop() else runCatching { it.start() }.onFailure { silence() }
                        }
                    }
                    sound.setOnErrorListener { failed, _, _ ->
                        if (player === failed) silence()
                        true
                    }
                    sound.prepareAsync()
                }.onFailure { silence() }
            }
        }
    }

    @Suppress("DEPRECATION")
    private val vibrator = app.getSystemService(Vibrator::class.java)

    @Suppress("DEPRECATION")
    private fun vibrate() {
        val pattern = longArrayOf(0, 450, 750)
        if (Build.VERSION.SDK_INT >= 26)
            vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0), attributes)
        else vibrator.vibrate(pattern, 0, attributes)
    }

    private fun silence() {
        player?.release()
        player = null
        vibrator.cancel()
        if (playing) {
            playing = false
            syncService()
            alerting?.let { manager.notify(COMPLETE, app.completion(it)) }
        }
    }

    private fun stop() {
        if (alerting == null) return
        alerting = null
        silence()
        host?.refreshReminderBar()
        manager.cancel(COMPLETE)
    }

    fun detach(activity: ChatActivity) {
        if (host === activity) host = null
        if (stopButton?.context === activity) stopButton = null
    }
}
