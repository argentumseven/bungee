package org.bungee.app

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.UserManager
import android.provider.Settings
import androidx.core.content.ContextCompat

/** Restore only a session that reached the foreground during this boot and app version. */
object SharingProcessRecovery {
    private const val JOB_ID = 7101
    internal const val INTERVAL = 15 * 60_000L
    private val handler by lazy { Handler(Looper.getMainLooper()) }
    private val earlyRetries = RetryWindow(INTERVAL)

    fun session(context: Context): String? = runCatching {
        val boot = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT)
        if (boot < 0) null else "$boot:${BuildConfig.VERSION_CODE}"
    }.getOrNull()

    fun started(context: Context, action: String?) {
        val key = session(context) ?: return
        LocalSafety.sharingStarted(context, action, key)
        // START_STICKY is the primary path. This non-persisted job can run even if the process died.
        runCatching {
            val scheduler = context.getSystemService(JobScheduler::class.java)
            if (scheduler.getPendingJob(JOB_ID) == null && LocalSafety.sharingRequested(context)) {
                scheduler.schedule(JobInfo.Builder(JOB_ID, ComponentName(context, SharingRecoveryJob::class.java))
                    .setPeriodic(INTERVAL).build())
                if (!LocalSafety.sharingRequested(context)) scheduler.cancel(JOB_ID)
            }
        }
    }

    fun cancel(context: Context) {
        handler.removeCallbacksAndMessages(null)
        runCatching { context.getSystemService(JobScheduler::class.java).cancel(JOB_ID) }
    }

    fun interrupted(context: Context) {
        val app = context.applicationContext
        if (!LocalSafety.sharingRequested(app) || !earlyRetries.reserve(SystemClock.elapsedRealtime())) return
        // One early retry for service-only teardown while the application process is still alive.
        handler.postDelayed({ resume(app) }, 30_000)
    }

    fun resume(context: Context, visible: Boolean = false) {
        val action = if (visible) "VISIBLE_PROCESS_RECOVERY" else "PROCESS_RECOVERY"
        runCatching {
            if (!context.getSystemService(UserManager::class.java).isUserUnlocked ||
                !LocalSafety.mayStart(context, action) || ManagementAgent.blocksPersonalOperation(context) ||
                !Identity.hasSavedEnrollment(context)) return
            if (!TelemetryService.checkRunningService())
                ContextCompat.startForegroundService(context, Intent(context, TelemetryService::class.java).setAction(action))
        }.onFailure {
            if (LocalSafety.sharingRequested(context)) RecoveryStartup.reportResumeNeeded(context)
        }
    }
}

class SharingRecoveryJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        SharingProcessRecovery.resume(this)
        return false
    }
    override fun onStopJob(params: JobParameters) = false
}
