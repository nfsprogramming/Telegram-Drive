package com.nfsprogramming.telegramdrive

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder

/** Foreground service that keeps uploads and downloads alive in the background. */
class TransferService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Android requires startForeground soon after every foreground start,
        // including one that is about to be stopped again.
        startForeground(NOTIFICATION_ID, build(this, "Telegram Drive", "Transferring files", -1))
        if (intent?.action == ACTION_STOP) {
            running = false
            stopForeground(true)
            stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = false
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL_ID = "transfers"
        private const val NOTIFICATION_ID = 4201
        private const val ACTION_STOP = "stop"

        @Volatile
        private var running = false

        @JvmStatic
        fun startService(context: Context) {
            if (running) return
            try {
                val intent = Intent(context, TransferService::class.java)
                if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
                else context.startService(intent)
                running = true
            } catch (e: Exception) {
                // Android refuses this while the app is in the background.
                android.util.Log.w("TransferService", "Could not start", e)
            }
        }

        @JvmStatic
        fun stopService(context: Context) {
            if (!running) return
            running = false
            try {
                // Delivered after the pending start, so the order is safe.
                context.startService(Intent(context, TransferService::class.java).setAction(ACTION_STOP))
            } catch (e: Exception) {
                context.stopService(Intent(context, TransferService::class.java))
            }
        }

        @JvmStatic
        fun updateProgress(context: Context, activeCount: Int, title: String, text: String, percent: Int) {
            if (!running) return
            val heading = if (activeCount > 1) "$title ($activeCount files)" else title
            manager(context).notify(NOTIFICATION_ID, build(context, heading, text, percent))
        }

        private fun manager(context: Context) =
            context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        private fun builder(context: Context): Notification.Builder {
            if (Build.VERSION.SDK_INT >= 26) {
                manager(context).createNotificationChannel(
                    NotificationChannel(CHANNEL_ID, "File transfers", NotificationManager.IMPORTANCE_LOW)
                )
                return Notification.Builder(context, CHANNEL_ID)
            }
            @Suppress("DEPRECATION")
            return Notification.Builder(context)
        }

        private fun build(context: Context, title: String, text: String, percent: Int): Notification {
            val notification = builder(context)
                .setContentTitle(title)
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
            if (percent >= 0) notification.setProgress(100, percent.coerceAtMost(100), false)
            return notification.build()
        }
    }
}
