package com.zcode.chat

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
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
import androidx.core.content.ContextCompat

private const val CHANNEL = "chat_turn"
private const val WAITING = 41
private const val COMPLETE = 42
private const val STOP = "com.zcode.chat.STOP_REMINDER"

private fun Context.notification(title: String) =
    NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_chat)
        .setContentTitle(title)
        .setSilent(true)
        .setContentIntent(PendingIntent.getActivity(
            this, 0, Intent(this, ChatActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        ))

class ChatMessageService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(WAITING, notification("正在接收会话消息").setOngoing(true).build())
        return START_NOT_STICKY
    }
}

internal class ChatReminder(private val activity: ChatActivity) {
    private val manager = activity.getSystemService(NotificationManager::class.java)
    private val audio = activity.getSystemService(AudioManager::class.java)
    private val service = Intent(activity, ChatMessageService::class.java)
    private var waiting: String? = null
    private var alerting: String? = null
    private var player: MediaPlayer? = null
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()

    val stopButton = Button(activity).apply {
        text = "停止提醒"
        visibility = View.GONE
        layoutParams = FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL)
        setOnClickListener { stop() }
    }

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == STOP) {
                if (intent.getStringExtra("turn") == alerting) stop()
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
        ContextCompat.registerReceiver(activity, receiver, IntentFilter().apply {
            addAction(STOP)
            addAction(AudioManager.RINGER_MODE_CHANGED_ACTION)
            addAction(NotificationManager.ACTION_INTERRUPTION_FILTER_CHANGED)
        }, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    fun update(id: String, state: String, newlyCreated: Boolean) {
        if (state == "busy" && id.isNotEmpty()) {
            if (waiting == id) return
            waiting = id
            try {
                ContextCompat.startForegroundService(activity, service)
            } catch (_: IllegalStateException) {
                // 已退到后台时系统可能禁止新建前台服务；仍接收现有连接上的完成事件。
            }
            return
        }
        val completed = (waiting == id || newlyCreated) && state == "completed"
        if (waiting != null) activity.stopService(service)
        waiting = null
        if (!completed || !manager.areNotificationsEnabled()) return
        if (Build.VERSION.SDK_INT >= 26 &&
            manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE
        ) return

        stop()
        alerting = id
        stopButton.visibility = View.VISIBLE
        val cancel = PendingIntent.getBroadcast(
            activity, 0, Intent(STOP).setPackage(activity.packageName).putExtra("turn", id),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        manager.notify(COMPLETE, activity.notification("会话已完成")
            .setDeleteIntent(cancel)
            .addAction(R.drawable.ic_chat, "停止提醒", cancel)
            .build())
        if (manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) return
        when (audio.ringerMode) {
            AudioManager.RINGER_MODE_VIBRATE -> vibrate()
            AudioManager.RINGER_MODE_NORMAL -> {
                if (audio.getStreamVolume(AudioManager.STREAM_RING) == 0) return
                val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                val sound = MediaPlayer()
                player = sound
                runCatching {
                    sound.setAudioAttributes(attributes)
                    sound.setWakeMode(activity, PowerManager.PARTIAL_WAKE_LOCK)
                    sound.setDataSource(activity, uri)
                    sound.isLooping = true
                    sound.setOnPreparedListener { if (player === it) it.start() }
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
    private val vibrator = activity.getSystemService(Vibrator::class.java)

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
    }

    private fun stop() {
        if (alerting == null) return
        alerting = null
        silence()
        stopButton.visibility = View.GONE
        manager.cancel(COMPLETE)
    }

    fun dispose() {
        activity.unregisterReceiver(receiver)
        activity.stopService(service)
        stop()
    }
}
