package org.bungee.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import org.json.JSONObject
import kotlin.math.abs

/** A corrected wall clock or a long suspension must not invalidate every subsequent sync. */
internal class ProbeStats(private var since: Long) {
    private var attempts=0L; private var succeeded=0L; private var last: Long?=null
    private var mean=0.0; private var jitter=0.0
    fun success(rtt: Long) {
        attempts++; succeeded++
        if (rtt !in 0L..86_400_000L) { last = null; return }
        mean=if (last==null) rtt.toDouble() else mean*0.8+rtt*0.2
        last?.let { jitter=jitter*0.8+abs(rtt-it)*0.2 }; last=rtt
    }
    fun failed() { attempts++ }
    fun snapshot(now: Long): JSONObject {
        if (now < since) {
            since = now
            attempts = 0
            succeeded = 0
            last = null
            mean = 0.0
            jitter = 0.0
        }
        return JSONObject().put("since", since).put("reported_at", now)
            .put("attempts", attempts).put("succeeded", succeeded)
            .put("last_rtt_ms", last ?: JSONObject.NULL).put("mean_rtt_ms", mean.toLong()).put("jitter_ms", jitter.toLong())
    }
}

/** Signed probes of the household API only. */
object ConnectionHealth {
    private val probes = ProbeStats(System.currentTimeMillis()/1000)
    @Synchronized fun success(rtt: Long) = probes.success(rtt)
    @Synchronized fun failed() = probes.failed()
    @Synchronized fun report(context: Context): JSONObject {
        val cm=context.getSystemService(ConnectivityManager::class.java)
        val caps=runCatching { cm.getNetworkCapabilities(cm.activeNetwork) }.getOrNull()
        val kind=kindOf(caps)
        val vpn=runCatching { cm.allNetworks.any { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN)==true } }.getOrNull()
        val signal=caps?.signalStrength?.takeIf { it in -150..0 } ?: runCatching {
            if (caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)==true)
                context.applicationContext.getSystemService(android.net.wifi.WifiManager::class.java).connectionInfo.rssi.takeIf { it in -126..-1 }
            else null
        }.getOrNull()
        return probes.snapshot(System.currentTimeMillis()/1000)
            .put("connection",kind).put("system_vpn",vpn ?: JSONObject.NULL)
            .put("signal_dbm",signal ?: JSONObject.NULL)
    }
    fun systemVpn(context: Context): Any = report(context).get("system_vpn")
    private fun kindOf(caps: NetworkCapabilities?) = when {
        caps==null -> "offline"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
        caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
        else -> "other"
    }
    /** Transport of the default network only; no counters, signal or address. */
    fun kind(context: Context): String {
        val cm=context.getSystemService(ConnectivityManager::class.java)
        return kindOf(runCatching { cm.getNetworkCapabilities(cm.activeNetwork) }.getOrNull())
    }
}
