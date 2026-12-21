package org.bungee.app

import android.Manifest
import android.app.*
import android.app.admin.DevicePolicyManager
import android.content.*
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.withResumed
import kotlinx.coroutines.flow.first
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.*
import org.json.JSONObject

class MainActivity : FragmentActivity() {
    private lateinit var identity: Identity
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var appearance by mutableStateOf(AppearanceMode.SYSTEM)
    private var locked by mutableStateOf(false)
    private var error by mutableStateOf<String?>(null)
    private var busy by mutableStateOf(false)
    private var legacyDnsError by mutableStateOf<String?>(null)
    private var updateJob: Job? = null
    private var updateBusy by mutableStateOf(false)
    private var enrolled by mutableStateOf(false)
    private var locallyStopped by mutableStateOf(false)
    private val pairingOwner = Any()
    private var pairingText by mutableStateOf("")
    private var showPairing by mutableStateOf(false)
    private var backgroundLocation by mutableStateOf(false)
    private var showBackgroundGuide by mutableStateOf(false)
    private var backgroundGuideForRestart by mutableStateOf(false)
    private var showCommandConsent by mutableStateOf(false)
    private var showCameraConsent by mutableStateOf(false)
    private var showCameraBootConsent by mutableStateOf(false)
    private var cameraBootAllowed by mutableStateOf(false)
    private var startupAccess by mutableStateOf(false)
    private var cameraGranted by mutableStateOf(false)
    private var cameraEnabled by mutableStateOf(false)
    private var deviceAdminEnabled by mutableStateOf(false)
    private var deviceAdminKnown by mutableStateOf(false)
    private var deviceAdminChanging by mutableStateOf(false)
    private var cameraResumeJob: Job? = null
    private val cameraPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        cameraGranted = granted
        if (!granted) error = "Camera permission was not granted. Ordinary sharing still works."
    }
    private val permissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        runCatching { ContextCompat.startForegroundService(this, Intent(this, TelemetryService::class.java).setAction("USER_START")) }
            .onFailure { SharingHistory.record(this, SharingReason.START_RESTRICTED); error = "Android did not allow sharing to start. Keep Bungee open and try again." }
        if ((!identity.profileCompanion || identity.allowLocate) && !TelemetryService.hasLocation(this)) error = if (identity.profileCompanion) "GPS permission was not granted in this profile. While it is the active profile, the phone’s location cannot be collected." else "GPS permission was not granted. The connection and approved recovery controls can still work."
    }
    private val scan = registerForActivityResult(ScanContract()) { result -> result.contents?.let { error = null; pairingText = it; showPairing = true } }
    override fun onCreate(savedInstanceState: Bundle?) {
        AppearancePreference.applyTo(this)
        appearance = AppearancePreference.read(this)
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        if (ManagementAgent.blocksPersonalOperation(this)) {
            openRecovery(); return
        }
        try { identity = Identity(this); identity.recoveryMessage } catch (_: Exception) {
            openRecovery("Bungee pairing keys could not be opened. Reset pairing with new phone keys to start again."); return
        }
        enrolled = identity.enrolled; locked = identity.appLock
        setContent { BungeeTheme(appearance, window) {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { if (locked) LockScreen() else HomeScreen() }
        } }
    }
    override fun onStop() { super.onStop(); if (::identity.isInitialized && identity.appLock) locked = true }
    override fun onResume() { super.onResume(); legacyDnsError = runCatching { LegacyDnsRecovery.restore(this) }.exceptionOrNull()?.let { "The previous version’s DNS setting needs recovery. Open pairing & recovery before uninstalling. ${it.message ?: ""}" }; backgroundLocation = TelemetryService.hasBackgroundLocation(this); locallyStopped = LocalSafety.isStopped(this); cameraGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == android.content.pm.PackageManager.PERMISSION_GRANTED; cameraBootAllowed = LocalSafety.isCameraRestartAllowed(this); startupAccess = CameraBootRecovery.hasStartupAccess(this); refreshDeviceAdmin() }
    override fun onPostResume() {
        super.onPostResume()
        cameraEnabled = LocalSafety.isCameraEnabled(this)
        if (enrolled && !cameraEnabled && !getSystemService(KeyguardManager::class.java).isDeviceLocked)
            SharingProcessRecovery.resume(this, visible = true)
        resumeCameraIfEnabled()
    }
    private fun refreshDeviceAdmin() {
        runCatching { getSystemService(DevicePolicyManager::class.java).isAdminActive(ComponentName(this, BungeeAdminReceiver::class.java)) }
            .onSuccess { deviceAdminEnabled = it; deviceAdminKnown = true }
            .onFailure { deviceAdminKnown = false; error = "Android administration status could not be checked. Open Android security settings." }
    }
    private fun changeDeviceAdmin(enabled: Boolean) = unlock(requireCredential = true) {
        if (enabled) {
            runCatching { startActivity(Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN)
                .putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, ComponentName(this, BungeeAdminReceiver::class.java))
                .putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION, "Optional removable screen locking and eligible failed-unlock callbacks. No credential changes or wipe. Camera protection needs separate approval. You can deactivate this in Android Settings.")) }
                .onFailure { error = "Open Android security settings to enable Bungee administration." }
        } else scope.launch {
            deviceAdminChanging = true
            try {
                withContext(Dispatchers.IO) {
                    check(!ManagementAgent.blocksPersonalOperation(this@MainActivity)) { "Use Pairing & recovery to resolve Android ownership first" }
                    ArmedCameraService.disarm(this@MainActivity)
                    val dpm = getSystemService(DevicePolicyManager::class.java)
                    val admin = ComponentName(this@MainActivity, BungeeAdminReceiver::class.java)
                    check(AdminDeactivation.request({ dpm.isAdminActive(admin) }, { dpm.removeActiveAdmin(admin) })) { "Android administration removal is pending. Check Android security settings." }
                }
                cameraEnabled = false
            } catch (e: Exception) { if (e is CancellationException) throw e; error = e.message ?: "Android administration could not be removed" }
            finally { refreshDeviceAdmin(); deviceAdminChanging = false }
        }
    }
    private fun openRecovery(message: String = "") {
        PairingRecoveryPanel(this) { recreate() }.show(message)
    }
    /** The only supported route: Android keeps the Location switch behind system-only permissions. */
    private fun openLocationSettings() {
        runCatching { startActivity(Intent(android.provider.Settings.ACTION_LOCATION_SOURCE_SETTINGS)) }
            .onFailure { error = "Open Android Settings → Location and turn Location on." }
    }
    private fun openStartupAccess() {
        runCatching { startActivity(Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, android.net.Uri.parse("package:$packageName"))) }
            .onFailure { error = "Open Android Settings → Apps → Special app access → Display over other apps → Bungee." }
    }
    private fun resumeCameraIfEnabled() {
        if (!::identity.isInitialized || !LocalSafety.isCameraEnabled(this) || LocalSafety.isStopped(this) || ManagementAgent.blocksPersonalOperation(this)) return
        if (!identity.enrolled || !identity.allowCommands || getSystemService(KeyguardManager::class.java).isDeviceLocked) return
        if (cameraResumeJob?.isActive == true) return
        cameraResumeJob = scope.launch {
            try {
                if (!TelemetryService.status.value.running) {
                    ContextCompat.startForegroundService(this@MainActivity, Intent(this@MainActivity, TelemetryService::class.java).setAction("VISIBLE_RECOVERY"))
                    withTimeout(5000) { TelemetryService.status.first { it.running } }
                }
                if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) ArmedCameraService.resume(this@MainActivity)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                ArmedCameraService.refreshReadiness(this@MainActivity, e.message ?: "Check Android permissions")
            }
        }
    }
    override fun onDestroy() { scope.cancel(); super.onDestroy() }
    private fun unlock(requireCredential: Boolean = false, onSuccess: () -> Unit = { locked = false }) {
        if (!getSystemService(KeyguardManager::class.java).isDeviceSecure) { error = "Set a screen lock in Android settings first."; return }
        BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                // Device-credential authentication can return before this activity resumes.
                // Camera foreground starts must wait for actual visible/resumed authority.
                scope.launch { lifecycle.withResumed { onSuccess() } }
            }
            override fun onAuthenticationError(code: Int, text: CharSequence) { error = text.toString() }
        }).authenticate(BiometricPrompt.PromptInfo.Builder().setTitle("Unlock Bungee").setSubtitle("Use your phone’s screen lock")
            .setAllowedAuthenticators(if (requireCredential) DEVICE_CREDENTIAL else BIOMETRIC_STRONG or DEVICE_CREDENTIAL).build())
    }
    private fun pair(text: String) {
        try {
            check(!LocalSafety.isStopped(this) && !ManagementAgent.blocksPersonalOperation(this)) { "Open Pairing & recovery before pairing" }
            require(text.length <= 8192) { "Invitation is too large" }
            val bundle = JSONObject(text)
            require(bundle.getLong("expires") > 0) { "Invalid invitation expiry" }
            // The server enforces first-use expiry; an already-bound key may confirm a lost reply.
            ProfileCompanionPolicy.requireMatchingKey(bundle.getJSONObject("wireguard"), identity.wgPublic)
            finishPairing(text)
        } catch (_: org.json.JSONException) {
            error = "Invalid invitation. Scan the QR code again or paste the full invitation text."
        } catch (e: Exception) { error = e.message ?: "Invalid enrollment" }
    }
    private fun finishPairing(text: String) {
        busy = true; error = null
        scope.launch {
            try {
                identity.bundle = text
                withContext(Dispatchers.IO) {
                    HomeTunnel.connect(this@MainActivity, identity, JSONObject(text), pairingOwner)
                    // The gateway may be refreshing peers for a few seconds; retries are safe until enrollment succeeds.
                    var success = false
                    for (attempt in 1..3) {
                        try { HomeApi(identity).enroll(TelemetryService.capabilities(this@MainActivity, identity)); success = true; break }
                        catch (e: Exception) {
                            if (e is CancellationException || e is IllegalArgumentException || attempt == 3) throw e
                            delay(3000)
                        }
                    }
                    check(success)
                }
                enrolled = true; showPairing = false; pairingText = ""
                startSharing()
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                error = when (e) {
                    is org.json.JSONException -> "Invalid invitation or server response. Check the invitation and server version."
                    is HomeApiException, is IllegalArgumentException, is IllegalStateException -> e.message ?: "Pairing failed. Check the invitation and try again."
                    else -> "Pairing failed. Check the gateway address and UDP port, then try again."
                }
            }
            finally {
                withContext(NonCancellable + Dispatchers.IO) { runCatching { HomeTunnel.disconnectOwned(pairingOwner) } }
                busy = false
            }
        }
    }
    private fun startSharing() {
        if (LocalSafety.isStopped(this) || ManagementAgent.blocksPersonalOperation(this)) { error = "Open Pairing & recovery before restarting. Resolve any Android device/profile ownership there first."; return }
        val needed = mutableListOf<String>()
        // Android gives GPS only to the foreground user, so a linked profile needs its own location access.
        needed.addAll(listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        if (Build.VERSION.SDK_INT >= 33) needed.add(Manifest.permission.POST_NOTIFICATIONS)
        permissions.launch(needed.toTypedArray())
    }
    @Composable private fun LockScreen() {
        Column(Modifier.fillMaxSize().padding(38.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(Icons.Outlined.Fingerprint, null, Modifier.size(65.dp), tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.height(26.dp)); Text("Bungee is locked", fontSize = 29.sp, fontWeight = FontWeight.SemiBold)
            Text("Unlock to view this phone’s Bungee settings.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp, modifier = Modifier.padding(vertical = 13.dp))
            Button(onClick = { unlock() }, modifier = Modifier.fillMaxWidth().padding(top = 20.dp), shape = RoundedCornerShape(13.dp)) { Text("Unlock Bungee", Modifier.padding(7.dp)) }
            OutlinedButton(onClick = { openRecovery() }, modifier=Modifier.fillMaxWidth()) { Text("Pairing & recovery · works offline") }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 12.sp, modifier = Modifier.padding(top = 15.dp)) }
        }
    }
    @Composable private fun HomeScreen() {
        val status by TelemetryService.status.collectAsState()
        val interrupted = enrolled && !status.running && LocalSafety.sharingRequested(this)
        val camera by ArmedCameraService.status.collectAsState()
        val pendingPhotos by PendingPhotos.counts.collectAsState()
        val sharingEvents by SharingHistory.events.collectAsState()
        val sharingHistoryError by SharingHistory.error.collectAsState()
        LaunchedEffect(camera) { cameraEnabled = LocalSafety.isCameraEnabled(this@MainActivity); cameraBootAllowed = LocalSafety.isCameraRestartAllowed(this@MainActivity) }
        var lockEnabled by remember { mutableStateOf(identity.appLock) }
        var locate by remember { mutableStateOf(identity.allowLocate) }
        var commands by remember { mutableStateOf(identity.allowCommands) }
        var recovery by remember { mutableStateOf(identity.recoveryMessage) }
        var resume by remember { mutableStateOf(LocalSafety.isRestartAllowed(this)) }
        DisposableEffect(identity) {
            val preferences=getSharedPreferences("identity",Context.MODE_PRIVATE)
            val listener=SharedPreferences.OnSharedPreferenceChangeListener { _,key ->
                if(key==null || key=="recovery_message") recovery=runCatching { identity.recoveryMessage }.getOrNull()
            }
            preferences.registerOnSharedPreferenceChangeListener(listener)
            onDispose { preferences.unregisterOnSharedPreferenceChangeListener(listener) }
        }
        fun saveRestart(enabled: Boolean) { runCatching { LocalSafety.setRestartAllowed(this@MainActivity, enabled) }.onSuccess { resume = enabled }.onFailure { error = "Restart preference could not be saved." } }
        Column(Modifier.fillMaxSize().systemBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 25.dp)) {
            Row(Modifier.fillMaxWidth().padding(top = 20.dp, bottom = 35.dp), verticalAlignment = Alignment.CenterVertically) {
                Image(painterResource(R.drawable.bungee_mark), contentDescription = null, modifier = Modifier.size(50.dp))
                Text(" bungee.", fontSize = 27.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.weight(1f)); Icon(Icons.Outlined.Shield, "Self hosted", tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(22.dp))
            }
            Text("SELF-HOSTED DEVICE FINDER", letterSpacing = 2.sp, fontSize = 9.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, fontWeight = FontWeight.SemiBold)
            Text(if (enrolled && identity.profileCompanion) "Profile companion" else if (enrolled && identity.profileWorkflow) "Main profile" else if (enrolled) "This phone" else "Pair with your\nhome server", fontSize = 30.sp, lineHeight = 37.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 12.dp))
            Text(if (enrolled && identity.profileCompanion) "Linked to ${identity.primaryName ?: "your primary phone"}. Photos and recovery messages stay in this profile. While this profile is active it collects the phone’s GPS, because Android gives location only to the active profile; battery and network status come from the main installation." else if (enrolled && identity.profileWorkflow) "${JSONObject(identity.bundle!!).getJSONObject("profile").optString("profile_name", "Main")} supplies phone-wide status and shared recovery controls. Companion profiles handle their own photos and messages." else if (enrolled) "Location sharing and recovery settings for this phone." else "Connect to a Bungee server to share location\nand receive recovery commands.", fontSize = 12.sp, lineHeight = 21.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 13.dp, bottom = 26.dp))
            OutlinedButton(onClick = { openRecovery() }, modifier=Modifier.fillMaxWidth().padding(bottom=18.dp)) { Text("Pairing & recovery") }
            if (!enrolled) {
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(20.dp)) {
                    Column(Modifier.padding(22.dp)) {
                        val publicKey = identity.wgPublic
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Outlined.Key, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(21.dp))
                            Text("WireGuard public key", fontSize = 16.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 9.dp))
                        }
                        Text("Enter this key in the dashboard, then scan the invitation here.", fontSize = 13.sp, lineHeight = 20.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 9.dp, bottom = 14.dp))
                        Text(publicKey,
                            style = LocalTextStyle.current.copy(textDirection = TextDirection.Ltr),
                            fontFamily = FontFamily.Monospace, fontSize = 16.sp, lineHeight = 24.sp, letterSpacing = 0.sp,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(10.dp)).padding(13.dp))
                        OutlinedButton(onClick = {
                            getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Bungee WireGuard public key", publicKey))
                            android.widget.Toast.makeText(this@MainActivity, "Public key copied", android.widget.Toast.LENGTH_SHORT).show()
                        }, modifier = Modifier.fillMaxWidth().padding(top = 12.dp), shape = RoundedCornerShape(11.dp)) {
                            Icon(Icons.Outlined.ContentCopy, null, Modifier.size(18.dp)); Text("  Copy public key", Modifier.padding(6.dp))
                        }
                        Button(onClick = { scan.launch(ScanOptions().setPrompt("Scan your Bungee enrollment invitation").setBeepEnabled(false).setOrientationLocked(false)) }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp), shape = RoundedCornerShape(11.dp), enabled = !busy) {
                            Icon(Icons.Outlined.QrCodeScanner, null, Modifier.size(18.dp)); Text("  Scan invitation", Modifier.padding(6.dp))
                        }
                        TextButton(onClick = { error = null; pairingText = ""; showPairing = true }, modifier = Modifier.align(Alignment.CenterHorizontally)) { Text("Paste enrollment text instead", fontSize = 11.sp) }
                        if (runCatching { identity.bundle != null }.getOrDefault(false)) TextButton(onClick = { identity.bundle?.let { pairingText = it; showPairing = true; pair(it) } }, enabled = !busy, modifier = Modifier.align(Alignment.CenterHorizontally)) { Text("Retry saved pairing & start sharing", fontSize = 11.sp) }
                    }
                }
            } else {
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(20.dp)) {
                    Column(Modifier.padding(22.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(45.dp).background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(13.dp)), contentAlignment = Alignment.Center) { Icon(if (status.connected) Icons.Outlined.Wifi else Icons.Outlined.Pause, null, tint = MaterialTheme.colorScheme.secondary) }
                            Column(Modifier.padding(start = 13.dp)) {
                                Text(when {
                                    status.connected -> "Connected to server"
                                    status.running -> "Connecting to server…"
                                    interrupted -> "Sharing interrupted"
                                    else -> "Sharing stopped"
                                }, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                                Text(when {
                                    locallyStopped -> "Stopped on this phone"
                                    interrupted -> "Bungee will retry when Android allows it."
                                    else -> status.text
                                }, fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 5.dp))
                            }
                        }
                        HorizontalDivider(Modifier.padding(vertical = 20.dp), color = MaterialTheme.colorScheme.outlineVariant)
                        Row { Icon(Icons.Outlined.VpnLock, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(17.dp)); Text("  Bungee traffic uses WireGuard to your server.", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        Text("Bungee’s app-contained connection leaves Android’s VPN slot free for your other VPN. That VPN may still filter Bungee’s UDP connection.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, lineHeight = 19.sp, modifier = Modifier.padding(top = 10.dp))
                        if (identity.profileCompanion) Text("GPS collected here joins ${identity.primaryName ?: "the phone"}’s one location history. Android gives location only to the active profile, so this profile collects while it is in use and the main profile collects otherwise.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, lineHeight = 19.sp, modifier = Modifier.padding(top = 10.dp))
                        Text("Queued GPS fixes: ${status.queuedFixes} · dropped at capacity: ${status.droppedFixes}", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, modifier = Modifier.padding(top = 10.dp))
                        Text(when (status.gpsAccess) {
                            "foreground" -> "GPS active while the location service continues. Allow background location for restart recovery."
                            "background" -> "Background GPS permission granted. Android power and location settings still apply."
                            "disabled" -> "GPS sharing is off."
                            "permission_denied" -> "Precise GPS permission is missing. Connection does not mean GPS is recording."
                            "location_services_off" -> "Android location services are off, so no GPS fixes can be collected. Fixes already saved are kept and sent when a connection is available."
                            "inactive_profile" -> "The active Android profile supplies GPS while this profile is in the background."
                            "provider_disabled" -> "GPS is unavailable. Check the Location switch in Android Settings."
                            else -> "GPS is paused. Open this screen and resume GPS, or grant background location for automatic restart."
                        }, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp, lineHeight = 19.sp, modifier = Modifier.padding(top = 10.dp))
                        if (status.running && status.gpsAccess == "location_services_off") {
                            Text("Android does not allow any app to switch Location on for you. Open the setting and turn Location on; Bungee detects the change and resumes collecting within about a minute.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, lineHeight = 18.sp, modifier = Modifier.padding(top = 6.dp))
                            Button(onClick = { openLocationSettings() }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp), shape = RoundedCornerShape(11.dp)) { Text("Open Android location settings", Modifier.padding(4.dp)) }
                        }
                        if (status.running && status.airplane) Text("Airplane mode is on. GPS fixes continue to be saved on this phone when Android provides them, and are sent to your server when a connection returns.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, lineHeight = 18.sp, modifier = Modifier.padding(top = 8.dp))
                        if (status.running && status.gpsAccess !in listOf("foreground", "background", "disabled", "location_services_off")) TextButton(onClick = { startSharing() }) { Text("Resume GPS from this screen") }
                        status.nextRetryAt?.let { Text("Next retry around ${java.text.DateFormat.getTimeInstance().format(java.util.Date(it))}", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 10.sp) }
                        status.lastSent?.let { Text("Last check-in · ${java.text.DateFormat.getTimeInstance().format(java.util.Date(it))}", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 10.sp, modifier = Modifier.padding(top = 16.dp)) }
                        if (interrupted) TextButton(onClick = { startSharing() }) { Text("Retry sharing now") }
                        Button(onClick = {
                            if (status.running || interrupted) { runCatching { LocalSafety.setStopped(this@MainActivity, true, SharingReason.USER_STOP) }.onFailure { error = "Stop could not be saved. Deactivate Bungee administration, then force-stop it in Android Settings." }; locallyStopped = LocalSafety.isStopped(this@MainActivity); resume = false; cameraEnabled = false
                                runCatching { ArmedCameraService.disarm(this@MainActivity) }.onFailure { error = "Camera cleanup failed; use local recovery or Android Settings." }
                                stopService(Intent(this@MainActivity, TelemetryService::class.java)) }
                            else if (LocalSafety.isStopped(this@MainActivity)) unlock {
                                runCatching { LocalSafety.setStopped(this@MainActivity, false); locallyStopped = false; startSharing() }.onFailure { error = it.message }
                            }
                            else startSharing()
                        }, modifier = Modifier.fillMaxWidth().padding(top = 20.dp), shape = RoundedCornerShape(11.dp)) { Text(SharingControl.label(status.running || interrupted, locallyStopped || LocalSafety.isStopped(this@MainActivity)), Modifier.padding(6.dp)) }
                        Text("If Android interrupts sharing, Bungee tries to resume it. Stop sharing cancels retries and stays saved across restarts. Resume here when you are ready.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, lineHeight = 19.sp, modifier = Modifier.padding(top = 10.dp))
                    }
                }
                Card(Modifier.fillMaxWidth().padding(top = 18.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Column(Modifier.padding(18.dp)) {
                        Text("Sharing start / stop history", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        if (sharingEvents.isEmpty()) Text(if (LocalSafety.isStopped(this@MainActivity)) "Sharing is stopped; no recorded reason or time is available." else "No sharing events recorded yet.", fontSize = 11.sp, modifier = Modifier.padding(top = 8.dp))
                        sharingHistoryError?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 11.sp) }
                        sharingEvents.take(6).forEach { event ->
                            Text("${event.reason.category.uppercase()} · ${event.reason.label}", fontSize = 11.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(top = 12.dp))
                            val date = java.text.DateFormat.getDateTimeInstance()
                            Text((event.at?.let { date.format(java.util.Date(it * 1000)) } ?: "Time unknown · detected ${date.format(java.util.Date(event.recordedAt * 1000))}") + if (event.pending) " · awaiting server confirmation" else " · local record", fontSize = 10.sp, lineHeight = 17.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            DeviceStateText.context(event.detail).takeIf { it.isNotEmpty() }?.let { Text(it, fontSize = 10.sp, lineHeight = 16.sp, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                        Text("Stops made while sharing is off appear on the server after the next connection. Android may end the app without giving a reason; this is shown as unknown.", fontSize = 10.sp, lineHeight = 17.sp, modifier = Modifier.padding(top = 12.dp))
                    }
                }
                val appUpdate by AppUpdates.status.collectAsState()
                var showUpdateHelp by remember { mutableStateOf(false) }
                val checkAppUpdates: () -> Unit = {
                    updateBusy=true
                    updateJob=scope.launch {
                        try { withContext(Dispatchers.IO) { AppUpdates.check(this@MainActivity,identity) } }
                        catch(e:Exception) { AppUpdates.fail(if(e is CancellationException) "Update check interrupted. Try again." else "Update check failed: ${e.message ?: "server unreachable"}");if(e is CancellationException) throw e }
                        finally {updateBusy=false}
                    }
                }
                Card(modifier=Modifier.fillMaxWidth().padding(top=18.dp),colors=CardDefaults.cardColors(containerColor=MaterialTheme.colorScheme.surface),shape=RoundedCornerShape(17.dp)) {
                    Column(Modifier.padding(18.dp),verticalArrangement=Arrangement.spacedBy(10.dp)) {
                        Text("App updates",fontWeight=FontWeight.SemiBold)
                        Text("Installed ${BuildConfig.VERSION_NAME} · paired server ${appUpdate.serverVersion ?: "not checked"}",fontSize=12.sp)
                        if(appUpdate.signerMismatch) Text(
                            if(appUpdate.phase==AppUpdatePhase.BLOCKED) "Signing certificates differ · update blocked" else "Signing certificates differ · check future update compatibility",
                            color=if(appUpdate.phase==AppUpdatePhase.BLOCKED) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,fontWeight=FontWeight.SemiBold)
                        Text(appUpdate.message,fontSize=12.sp)
                        appUpdate.progress?.let { progress ->
                            LinearProgressIndicator(progress={progress/100f},modifier=Modifier.fillMaxWidth())
                            val downloaded=appUpdate.downloadedBytes/1048576.0
                            val total=(appUpdate.release?.size ?: 0)/1048576.0
                            Text(String.format(java.util.Locale.ROOT,"%d%% · %.1f / %.1f MiB",progress,downloaded,total),fontSize=12.sp)
                        }
                        if(updateBusy) {
                            if(appUpdate.phase==AppUpdatePhase.DOWNLOADING) OutlinedButton(onClick={ updateJob?.cancel() }) { Text("Pause download") }
                            else {
                                LinearProgressIndicator(modifier=Modifier.fillMaxWidth())
                                Text(if(appUpdate.phase==AppUpdatePhase.VERIFYING) "Verifying update…" else "Checking server…",fontSize=12.sp)
                            }
                        } else {
                            if(appUpdate.phase!=AppUpdatePhase.BLOCKED) OutlinedButton(enabled=enrolled && !locallyStopped,onClick=checkAppUpdates) { Text("Check for updates") }
                            if(appUpdate.ready) Button(onClick={scope.launch {try {AppUpdates.install(this@MainActivity)}catch(e:Exception){AppUpdates.fail(e.message?:"Android could not open the update")}}}) {Text("Install update")}
                            else if(appUpdate.canDownload) Button(enabled=!locallyStopped,onClick={
                                updateBusy=true
                                updateJob=scope.launch {
                                    try {withContext(Dispatchers.IO) {AppUpdates.download(this@MainActivity,identity)}}
                                    catch(e:Exception) {if(e is CancellationException) {AppUpdates.pause();throw e};AppUpdates.fail(e.message?:"Download interrupted; resume to try again")}
                                    finally {updateBusy=false}
                                }
                            }) {Text(if(appUpdate.downloadedBytes>0 || appUpdate.phase==AppUpdatePhase.PAUSED) "Resume download" else "Download update")}
                        }
                        if(appUpdate.signerMismatch) {
                            Button(onClick={showUpdateHelp=!showUpdateHelp}) {Text(if(showUpdateHelp) "Hide signing key details" else if(appUpdate.phase==AppUpdatePhase.BLOCKED) "Update recovery" else "Signing key details")}
                            if(showUpdateHelp) {
                                Text("The app compares signing certificates, not just version numbers. Historical GitHub builds used disposable certificates. Official GitHub and server APKs now share the same persistent release certificate. This check does not prove that the server’s key changed.",fontSize=12.sp)
                                Text("Already used this server’s older household-signed APK? The server keeps compatible updates for it. If its original signing key is missing, restore it from the encrypted server backup.",fontSize=12.sp)
                                Text("Installed an older GitHub APK? Its disposable key cannot sign a replacement. A one-time switch is required:",fontSize=12.sp)
                                Text("1. Let queued GPS and photos upload. Uninstalling removes unsent phone data. Keep the saved device in the manager.",fontSize=12.sp)
                                Text("2. Download the server’s APK from manager Settings → Phone app updates. Turn off removable device administration in Bungee, then uninstall the old app and install the server APK.",fontSize=12.sp)
                                Text("3. On the SAME saved device, use Reconnect · keep history with the new phone public key, then scan its invitation. Do not purge or erase that device.",fontSize=12.sp)
                                Text("Future server APK updates install over the app and keep pairing. Android requires installation confirmation.",fontSize=12.sp)
                                OutlinedButton(enabled=!updateBusy && enrolled && !locallyStopped,onClick=checkAppUpdates) {Text("Recheck after restoring server key")}
                                appUpdate.installedSigner?.let {Text("Installed signing certificate: $it",fontSize=10.sp)}
                                appUpdate.release?.let {Text("Server signing certificate: ${it.signer}",fontSize=10.sp)}
                            }
                        }
                        if(locallyStopped) Text("Bungee is stopped locally. Resume its connection before checking or downloading updates.",fontSize=11.sp)
                        Text("Updates signed with the same key keep pairing, settings and queued history. Checking opens only Bungee’s private connection; it does not enable GPS sharing.",fontSize=11.sp,color=MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Text("SHARING AND PERMISSIONS", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 9.sp, letterSpacing = 1.8.sp, modifier = Modifier.padding(top = 30.dp, bottom = 15.dp))
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(17.dp)) {
                    Column(Modifier.padding(horizontal = 18.dp)) {
                        SettingRow("Share GPS history", if (identity.profileCompanion) "While this profile is active. Turning off cancels pending sends; already sent data stays at home until erased" else "Turning off cancels pending sends; already sent data stays at home until erased", locate) { value ->
                            scope.launch {
                                runCatching { withContext(Dispatchers.IO) { identity.allowLocate = value } }
                                    .onSuccess { locate = value; SharingHistory.record(this@MainActivity, if (value) SharingReason.GPS_ON else SharingReason.GPS_OFF) }
                                    .onFailure { locate = identity.allowLocate; error = "Location preference or queue cleanup failed. Stop sharing and use local recovery or Android Settings." }
                            }
                        }
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        SettingRow(if (identity.profileCompanion) "Profile recovery commands" else "Household commands", if (identity.profileCompanion) "Approve messages, diagnostics and fresh GPS for this Android user. Camera protection has separate approval." else "Off until you approve sound, messages, fresh GPS & optional locking", commands) { enabled ->
                            if (enabled) showCommandConsent = true
                            else scope.launch {
                                try {
                                    withContext(Dispatchers.IO) { identity.allowCommands = false }
                                    commands = false
                                    getSystemService(NotificationManager::class.java).cancel(2)
                                    withContext(Dispatchers.IO) { identity.recoveryMessage = null }
                                } catch (e: Exception) {
                                    if (e is CancellationException) throw e
                                    commands = identity.allowCommands
                                    error = "Command consent or message cleanup failed. Deactivate Bungee administration, then force-stop it in Android Settings before restarting."
                                }
                            }
                        }
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        SettingRow("Resume after restart", "Reconnect after reboot or app update, once unlocked. Theft photos also allow this.", resume) { enabled -> unlock {
                            if (enabled && locate && !backgroundLocation) { backgroundGuideForRestart = true; showBackgroundGuide = true }
                            else saveRestart(enabled)
                        } }
                        if (locate && !backgroundLocation) TextButton(onClick = { backgroundGuideForRestart = false; showBackgroundGuide = true }) { Text("Allow GPS after restart") }
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        SettingRow("Lock this app", "Use your phone’s secure screen lock", lockEnabled) { enabled ->
                            unlock {
                                runCatching { identity.appLock = enabled }
                                    .onSuccess { lockEnabled = enabled; locked = false }
                                    .onFailure { lockEnabled = identity.appLock; locked = true; error = "Could not save app lock. Bungee is still locked in this session. Check storage and try again." }
                            }
                        }
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        SettingRow("Removable device administration", "Optional screen locking and failed-unlock detection; Android confirms enabling it", deviceAdminEnabled, enabled = deviceAdminKnown && !deviceAdminChanging) { enabled -> changeDeviceAdmin(enabled) }
                    }
                }
                ConnectionCard()
                legacyDnsError?.let { message -> Card(Modifier.fillMaxWidth().padding(top = 18.dp)) {
                    Column(Modifier.padding(18.dp)) {
                        Text(message, fontSize = 12.sp)
                        TextButton(onClick = { unlock { startActivity(Intent(this@MainActivity, LocalRecoveryActivity::class.java)) } }) { Text("Open pairing & recovery") }
                    }
                } }
                Card(Modifier.fillMaxWidth().padding(top = 18.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Column(Modifier.padding(18.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) { Icon(Icons.Outlined.PhotoCamera, null, Modifier.size(19.dp), tint = MaterialTheme.colorScheme.primary); Text("  Automatic theft photos", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
                        Text(camera.detail, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, lineHeight = 19.sp, modifier = Modifier.padding(top = 10.dp))
                        Text("Pending pictures: ${pendingPhotos.first}/${PhotoOutbox.CAPACITY} · memory only · discarded at capacity: ${pendingPhotos.second}", fontSize = 10.sp, modifier = Modifier.padding(top = 8.dp))
                        Text("Failed PIN/password entries toward next capture: ${camera.failedInRow}/3", fontSize = 10.sp)
                        Text("Enable before the phone is lost. While ready, three new failed PIN/password entries in this Android user trigger one front-camera attempt. Other users need their own linked companion. Protection starts after this user’s first unlock. Optional boot recovery restores protection after Android’s first unlock. After a force-stop, open Bungee manually. Camera privacy settings apply; biometric failures may not be reported.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, lineHeight = 19.sp, modifier = Modifier.padding(top = 8.dp))
                        if (!cameraGranted) OutlinedButton(
                            onClick = { cameraPermission.launch(Manifest.permission.CAMERA) },
                            modifier = Modifier.fillMaxWidth().padding(top = 8.dp)
                        ) { Text("Grant camera permission") }
                        if (cameraEnabled) {
                            HorizontalDivider(Modifier.padding(top = 14.dp), color = MaterialTheme.colorScheme.outlineVariant)
                            SettingRow(
                                "Automatic recovery after reboot",
                                when {
                                    cameraBootAllowed && startupAccess -> "Restores protection after Android’s first unlock."
                                    cameraBootAllowed -> "Waiting for Android startup access."
                                    else -> "Restore protection after the first unlock. Requires Android startup access."
                                },
                                cameraBootAllowed
                            ) { enabled ->
                                if (enabled) showCameraBootConsent = true
                                else runCatching {
                                    LocalSafety.setCameraRestartAllowed(this@MainActivity, false)
                                    CameraBootRecovery.cancel(this@MainActivity)
                                }.onSuccess { cameraBootAllowed = false }
                                    .onFailure { error = "Automatic recovery preference could not be saved. Use local recovery or Android Settings." }
                            }
                            if (cameraBootAllowed && !startupAccess) {
                                OutlinedButton(onClick = { openStartupAccess() }, modifier = Modifier.fillMaxWidth()) {
                                    Text("Grant Android startup access")
                                }
                            }
                        }
                        if (camera.armed || cameraEnabled) {
                            Column(Modifier.fillMaxWidth().padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Button(onClick = {
                                    scope.launch {
                                        runCatching {
                                            withContext(Dispatchers.IO) { ArmedCameraService.disarm(this@MainActivity) }
                                            cameraEnabled = LocalSafety.isCameraEnabled(this@MainActivity)
                                        }.onFailure { error = "Camera disarmed; pending-photo cleanup failed. Use Bungee recovery or Android security settings to finish cleanup." }
                                    }
                                }, modifier = Modifier.fillMaxWidth()) { Text("Disarm camera") }
                                OutlinedButton(enabled = camera.armed, onClick = {
                                    unlock {
                                        locked = false
                                        runCatching { ArmedCameraService.test(this@MainActivity) }.onFailure { error = it.message }
                                    }
                                }, modifier = Modifier.fillMaxWidth()) { Text("Take a labelled test photo") }
                                if (!camera.armed) OutlinedButton(onClick = { resumeCameraIfEnabled() }, modifier = Modifier.fillMaxWidth()) {
                                    Text("Resume protection")
                                }
                                Text("High-quality JPEGs up to 2048 pixels / 1 MiB. Test photos and manual web requests share the 30-second / 20-attempts-per-hour limit.", fontSize = 11.sp, lineHeight = 17.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        } else {
                            Button(onClick = { showCameraConsent = true }, enabled = commands && status.running && cameraGranted, modifier = Modifier.padding(top = 12.dp)) { Text("Enable theft photos") }
                            Text("Needs sharing, household commands, camera, notifications and removable device administration. Disarming clears unsent photos; saved server photos need separate erasure.", fontSize = 9.sp, lineHeight = 16.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
                        }
                    }
                }
                Card(Modifier.fillMaxWidth().padding(top = 18.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Column(Modifier.padding(18.dp)) {
                        Text("Pairing & recovery", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                        Text("Stop without unpairing, or reset only Bungee and create a fresh invitation. Android management repair is a separate action.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, lineHeight = 19.sp)
                        Button(onClick = { openRecovery() }, modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) { Text("Open pairing & recovery") }
                    }
                }
                if (recovery != null) Card(Modifier.fillMaxWidth().padding(top = 15.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) {
                    Column(Modifier.padding(18.dp)) { Text("From your household", fontWeight = FontWeight.SemiBold, fontSize = 12.sp); Text(recovery!!, fontSize = 13.sp, modifier = Modifier.padding(top = 9.dp)); TextButton(onClick = { unlock { identity.recoveryMessage = null; recovery = null; getSystemService(NotificationManager::class.java).cancel(2) } }) { Text("Dismiss after unlocking", fontSize = 10.sp) } }
                }
                OutlinedButton(onClick = { openRecovery() }, modifier = Modifier.fillMaxWidth().padding(top = 12.dp)) { Text("Reset pairing") }
            }
            Card(Modifier.fillMaxWidth().padding(top = 18.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(17.dp)) {
                Column(Modifier.padding(18.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.Palette, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
                        Text("  Appearance", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Text("Follow Android or choose a theme for Bungee.", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, modifier = Modifier.padding(top = 7.dp, bottom = 14.dp))
                    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                        AppearanceMode.entries.forEachIndexed { index, mode ->
                            SegmentedButton(selected = appearance == mode, onClick = {
                                if (AppearancePreference.write(this@MainActivity, mode)) appearance = mode
                                else error = "Appearance could not be saved. Your previous choice is still selected."
                            }, shape = SegmentedButtonDefaults.itemShape(index, AppearanceMode.entries.size)) { Text(mode.label, fontSize = 11.sp) }
                        }
                    }
                }
            }
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 20.dp), color = MaterialTheme.colorScheme.primary)
            error?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 12.sp, lineHeight = 19.sp, modifier = Modifier.padding(top = 18.dp)) }
            Row(Modifier.fillMaxWidth().padding(vertical = 32.dp), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.FavoriteBorder, null, Modifier.size(13.dp), tint = MaterialTheme.colorScheme.primary); Text("  Self-hosted device finder", fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Text("Version ${BuildConfig.VERSION_NAME} · no Google Play services required", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 9.sp, modifier = Modifier.padding(bottom = 22.dp))
        }
        if (showCommandConsent) AlertDialog(onDismissRequest = { showCommandConsent = false }, title = { Text("Allow household recovery commands?") }, text = {
            Text(if (identity.profileCompanion) "The server administrator can show and clear recovery notifications, check readiness and, while this profile is the active Android user, request a fresh GPS fix in this Android profile. Diagnostics report settings without collecting a position or photo. Sound, flash, locking, battery and network status remain with the main installation. Camera protection requires separate local approval. While its camera is ready, the administrator can also request a front-camera picture in this profile from the web GUI. Turn messages off here or stop this profile companion through local recovery." else "The server administrator can request a fresh GPS fix, play or stop an alarm, show or clear a recovery notification, and check phone readiness. Recover sharing requests a check-in and retries automatic GPS only if you already enabled it and granted access. Diagnostics report location settings, network health, storage, power and recovery permissions without collecting a location or photo. Screen locking also needs removable Android device administration. When theft photos are enabled locally and the camera is ready, the administrator can also request a front-camera picture from the web GUI.\n\nEnabling commands can apply an existing lost-mode request. Automatic GPS sharing has separate consent. Approved recovery commands can request a temporary GPS fix while automatic sharing is off, with Android location permission. Turn commands off here, or stop Bungee through local recovery or Android Settings.")
        }, confirmButton = { TextButton(onClick = {
            showCommandConsent = false
            unlock {
                scope.launch {
                    try { withContext(Dispatchers.IO) { identity.allowCommands = true }; commands = true }
                    catch (e: Exception) {
                        if (e is CancellationException) throw e
                        commands = identity.allowCommands
                        error = "Command consent was not saved. Sharing was asked to stop; deactivate Bungee administration, then force-stop it in Android Settings before restarting."
                    }
                }
            }
        }) { Text("Approve with phone unlock") } }, dismissButton = { TextButton(onClick = { showCommandConsent = false }) { Text("Keep commands off") } })
        if (showCameraConsent) AlertDialog(onDismissRequest = { showCameraConsent = false }, title = { Text("Enable automatic theft photos?") }, text = {
            Text("While ready, Bungee attempts one front-camera photo after three new failed PIN/password entries in a row. The household administrator can also use Take picture in the web GUI to request one front-camera photo while this service is ready, whether the screen is locked or unlocked. Fingerprint and face failures may not be reported. Android can refuse camera access. Protection keeps a visible notification and uses Android camera indicators.\n\nPhotos are resized, stripped of EXIF metadata and held only in memory in a queue of up to eight, never written to phone storage. They go only to your Bungee server and remain there until erased. Each additional group of three failed entries can trigger another attempt, at least 30 seconds apart and at most 20 per hour, including test photos and manual web requests. Pictures target a 2048-pixel long edge at JPEG quality 90, with a 1 MiB size limit each.\n\nThis approval lasts until you disarm and allows the home connection to recover automatically. Android may restore the service after process loss, retaining the failure count and rate limits. Unsent pictures are lost when the process exits. Optional boot recovery needs separate approval and Android’s ‘Display over other apps’ access; otherwise open Bungee after reboot or an app update. Force-stop always needs a manual launch. Only this phone can enable protection.\n\nDisarm here or in the camera notification, use local recovery, or stop Bungee in Android Settings. Disarming clears unsent photos and automatic recovery. Server copies need separate erasure. Swiping the notification does not disarm protection.", modifier = Modifier.verticalScroll(rememberScrollState()))
        }, confirmButton = { TextButton(onClick = { showCameraConsent = false; unlock { locked = false; runCatching { ArmedCameraService.enable(this@MainActivity); cameraEnabled = LocalSafety.isCameraEnabled(this@MainActivity) }.onFailure { error = it.message ?: "Keep Bungee open and try arming again" } } }) { Text("Enable with phone unlock") } }, dismissButton = { TextButton(onClick = { showCameraConsent = false }) { Text("Keep disarmed") } })
        if (showCameraBootConsent) AlertDialog(onDismissRequest = { showCameraBootConsent = false }, title = { Text("Restore protection automatically?") }, text = {
            Text("After reboot or an app update, Bungee can restore approved theft-photo protection after Android’s first unlock. A brief startup screen opens and closes automatically.\n\nThis needs Android’s ‘Display over other apps’ special access. The permission is broad: Bungee uses it to open the startup screen. It draws no overlay, covers no lock screen and asks for no startup credentials. Revoke access at any time in Android Settings. Pairing keys remain encrypted until first unlock. Pictures are never saved to phone storage.\n\nBungee makes one automatic attempt per boot/app version. The screen has a twelve-second close timer. Force-stop, revoked permissions and Android restrictions can prevent recovery. Disarming or a local stop cancels this choice.", modifier = Modifier.verticalScroll(rememberScrollState()))
        }, confirmButton = { TextButton(onClick = {
            showCameraBootConsent = false
            unlock {
                runCatching { LocalSafety.setCameraRestartAllowed(this@MainActivity, true); cameraBootAllowed = true }
                    .onSuccess { if (!CameraBootRecovery.hasStartupAccess(this@MainActivity)) openStartupAccess() }
                    .onFailure { error = "Automatic recovery consent could not be saved." }
            }
        }) { Text("Enable with phone unlock") } }, dismissButton = { TextButton(onClick = { showCameraBootConsent = false }) { Text("Keep manual recovery") } })
        if (showBackgroundGuide) AlertDialog(onDismissRequest = { showBackgroundGuide = false }, title = { Text("GPS after restart") }, text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("To resume GPS automatically after an interruption or a reboot, open Android Settings → Permissions → Location and select Allow all the time with precise location. Without it, Bungee can resume its connection while GPS stays paused.")
                Spacer(Modifier.height(16.dp))
                Button(onClick = {
                    showBackgroundGuide = false
                    runCatching { startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:$packageName"))) }
                        .onFailure { error = "Open Android Settings → Apps → Bungee → Permissions → Location." }
                }, modifier = Modifier.fillMaxWidth()) { Text("Open Android Settings") }
                if (backgroundGuideForRestart) OutlinedButton(onClick = { saveRestart(true); showBackgroundGuide = false }, modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) { Text("Resume connection only") }
                TextButton(onClick = { showBackgroundGuide = false }, modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) { Text("Cancel") }
            }
        }, confirmButton = {})
        val mismatch = remember(showPairing, pairingText) {
            if (showPairing && pairingText.length in 1..8192) {
                runCatching { JSONObject(pairingText).optJSONObject("wireguard") }.getOrNull()
                    ?.let { ProfileCompanionPolicy.keyMismatch(it, identity.wgPublic) }
            } else null
        }
        if (showPairing) AlertDialog(
            onDismissRequest = { if (!busy) { error = null; pairingText = ""; showPairing = false } },
            title = { Text("Pair with your server") },
            text = {
                Column {
                    (mismatch ?: error)?.let {
                        Text(it, color = MaterialTheme.colorScheme.error, fontSize = 14.sp, lineHeight = 20.sp,
                            modifier = Modifier.padding(bottom = 12.dp).semantics { liveRegion = LiveRegionMode.Assertive })
                    }
                    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                        Text(if (runCatching { ProfileCompanionPolicy.isCompanion(JSONObject(pairingText)) }.getOrDefault(false)) "This invitation links this Android profile to an existing phone. The main installation supplies phone status, battery and network history. Android gives GPS only to the active profile, so while this profile is in use it adds its GPS fixes to the phone’s one location history. This companion also receives profile recovery messages and can upload locally approved theft photos. Camera protection and messages need separate approval here, after this user’s first unlock." else "Pairing connects this phone to the selected server. When sharing is active, location and battery reports go to that server. GPS history stays there until erased or the device is revoked. Up to 10,080 unsent GPS fixes are encrypted on this phone. Recovery commands stay off until you approve them separately.", fontSize = 12.sp, lineHeight = 20.sp)
                        Text("If sharing is interrupted, Bungee tries to reconnect until you stop it. Reconnecting after reboot needs separate approval.", fontSize = 12.sp, lineHeight = 20.sp, modifier = Modifier.padding(top = 8.dp))
                        OutlinedTextField(value = pairingText, onValueChange = { pairingText = it; error = null },
                            label = { Text("Enrollment invitation") }, enabled = !busy,
                            modifier = Modifier.fillMaxWidth().padding(top = 16.dp), minLines = 4, maxLines = 6)
                    }
                }
            },
            confirmButton = {
                val focus = LocalFocusManager.current
                TextButton(onClick = { focus.clearFocus(); pair(pairingText) }, enabled = !busy && mismatch == null) { Text("Pair & start sharing") }
            },
            dismissButton = { TextButton(onClick = { error = null; pairingText = ""; showPairing = false }, enabled = !busy) { Text("Cancel") } }
        )

    }
    /** One control for every interval. A profile chosen here replaces the household setting on this
     * phone; lost mode and haste still shorten intervals while active. */
    @Composable private fun ConnectionCard() {
        var version by remember { mutableStateOf(0) }
        DisposableEffect(Unit) {
            val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> version++ }
            ConnectionPreferences.listen(this@MainActivity, listener)
            onDispose { ConnectionPreferences.unlisten(this@MainActivity, listener) }
        }
        val deviceId = remember(enrolled) { runCatching { JSONObject(identity.bundle!!).getString("device_id") }.getOrNull() }
        val local = remember(version) { ConnectionPreferences.local(this@MainActivity) }
        val household = remember(version) { ConnectionPreferences.household(this@MainActivity, deviceId) }
        val (lost, haste) = remember(version) { runCatching { ConnectionPreferences.overrides(this@MainActivity, identity, deviceId) }.getOrDefault(false to false) }
        val effective = ConnectionPreferences.resolve(this@MainActivity, deviceId, lost, haste)
        fun choose(settings: ConnectionSettings?) {
            runCatching { ConnectionPreferences.setLocal(this@MainActivity, settings) }
                .onSuccess { version++; TelemetryService.connectionSettingsChanged() }
                .onFailure { error = "Connection profile could not be saved. Your previous choice is still in use." }
        }
        fun summary(intervals: ConnectionIntervals) = "Commands every ${ConnectionProfiles.describe(intervals.commandCheckS)} · GPS every ${ConnectionProfiles.describe(intervals.gpsSampleS)}"
        val householdName = (ConnectionProfiles.LABELS[household.settings.profile] ?: household.settings.profile) + if (household.revision == 0L) " (default)" else ""
        Card(Modifier.fillMaxWidth().padding(top = 18.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(17.dp)) {
            Column(Modifier.padding(18.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) { Icon(Icons.Outlined.Tune, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary); Text("  Connection & battery", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
                Text(if (local == null) "Following the household setting from your server: $householdName." else "This phone uses its own profile. The household setting ($householdName) is not used here; your server sees this choice.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, lineHeight = 18.sp, modifier = Modifier.padding(top = 8.dp, bottom = 6.dp))
                val options = listOf<Pair<String?, String>>(null to "Follow household setting") + ConnectionProfiles.PRESETS.keys.map { it to ConnectionProfiles.LABELS.getValue(it) } + ("custom" to "Custom")
                options.forEach { (option, label) ->
                    val selected = local?.profile == option
                    Row(Modifier.fillMaxWidth().clickable {
                        choose(when (val profile = option) { null -> null; "custom" -> ConnectionSettings("custom", (local ?: household.settings).intervals); else -> ConnectionProfiles.normalized(profile, null) })
                    }.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = selected, onClick = null)
                        Column(Modifier.padding(start = 8.dp)) {
                            Text(label, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                            Text(when (val profile = option) { null -> summary(household.settings.intervals); "custom" -> "Choose each interval"; else -> summary(ConnectionProfiles.PRESETS.getValue(profile)) },
                                fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                val custom = local?.takeIf { it.profile == "custom" }
                if (custom != null) {
                    HorizontalDivider(Modifier.padding(vertical = 8.dp), color = MaterialTheme.colorScheme.outlineVariant)
                    ConnectionProfiles.KEYS.forEach { key ->
                        val steps = ConnectionProfiles.STEPS.getValue(key)
                        val value = custom.intervals[key]
                        fun step(direction: Int) {
                            val next = if (direction > 0) steps.firstOrNull { it > value } else steps.lastOrNull { it < value }
                            next?.let { ConnectionProfiles.normalized("custom", custom.intervals.with(key, it)) }?.let { choose(it) }
                        }
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(ConnectionProfiles.SETTING_LABELS.getValue(key), fontSize = 11.sp, modifier = Modifier.weight(1f))
                            TextButton(onClick = { step(-1) }, enabled = steps.any { it < value }) { Text("−") }
                            Text(ConnectionProfiles.describe(value), fontSize = 11.sp, fontWeight = FontWeight.Medium)
                            TextButton(onClick = { step(1) }, enabled = steps.any { it > value }) { Text("+") }
                        }
                    }
                }
                HorizontalDivider(Modifier.padding(vertical = 8.dp), color = MaterialTheme.colorScheme.outlineVariant)
                Text("In use now", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                ConnectionProfiles.KEYS.forEach { key ->
                    val source = effective.sources.getValue(key)
                    Text("${ConnectionProfiles.SETTING_LABELS.getValue(key)}: ${ConnectionProfiles.describe(effective.intervals[key])}" +
                        if (source == "lost_mode" || source == "haste" || source == "limit") " · ${ConnectionProfiles.SOURCE_LABELS.getValue(source)}" else "",
                        fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
                }
                Text("Longer intervals save battery. Household commands, lost mode and new settings wait for the next command check. While lost mode is active, Bungee checks for commands every 15 seconds and haste samples GPS every 10 seconds.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 10.sp, lineHeight = 16.sp, modifier = Modifier.padding(top = 10.dp))
            }
        }
    }
    @Composable private fun SettingRow(title: String, subtitle: String, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
        Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(title, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                Text(subtitle, fontSize = 11.sp, lineHeight = 17.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Switch(checked = checked, enabled = enabled, onCheckedChange = onChange, modifier = Modifier.padding(start = 10.dp))
        }
    }
}
