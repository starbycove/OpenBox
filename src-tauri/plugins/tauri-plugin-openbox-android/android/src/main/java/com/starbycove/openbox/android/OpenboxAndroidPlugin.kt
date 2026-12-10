package com.starbycove.openbox.android

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.view.WindowManager
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.FileOutputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean

private const val MDNS_SERVICE_TYPE = "_openbox._tcp."
private const val SHARE_CACHE_DIR_NAME = "openbox_shared"
private const val MAX_STAGED_FILES = 30
private const val STREAM_BUFFER_SIZE = 64 * 1024

@InvokeArg
class DiscoverArgs {
    var timeoutMs: Int? = null
    var targetFingerprint: String? = null
}

@InvokeArg
class BiometricPromptArgs {
    var title: String? = null
    var subtitle: String? = null
    var description: String? = null
}

@InvokeArg
class BooleanFlagArgs {
    var enabled: Boolean = false
}

/**
 * Native Android bridge plugin for OpenBox companion M3:
 * 1. NSD / mDNS discovery for `_openbox._tcp.local.` (API 29-33 queued resolveService + API 34+ ServiceInfoCallback).
 * 2. Share Sheet (`ACTION_SEND` & `ACTION_SEND_MULTIPLE`) cold-start & hot-start (`onNewIntent`) URI staging.
 * 3. `BiometricPrompt` authentication (biometrics + device credential PIN/pattern/password).
 * 4. Window flags: `FLAG_SECURE` (privacy / anti-shoulder-surfing) and `FLAG_KEEP_SCREEN_ON` (foreground uploads).
 * 5. In-app QR scan drawn on the current activity. A second activity is what
 *    HyperOS sends to the background when FLAG_SECURE was set.
 */
@TauriPlugin(
    permissions = [
        Permission(strings = ["android.permission.CAMERA"], alias = "camera"),
    ],
)
class OpenboxAndroidPlugin(private val activity: Activity) : Plugin(activity) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var secureAfterScan: Boolean? = null
    private var activeScan: QrScanOverlay? = null
    private var pendingScan: Invoke? = null
    private val nsdExecutor = Executors.newCachedThreadPool()

    private val shareLock = Object()
    @Volatile
    private var pendingShare: JSObject? = null
    @Volatile
    private var shareStagingInProgress: Boolean = false
    @Volatile
    private var activeWebView: WebView? = null

    override fun load(webView: WebView) {
        super.load(webView)
        activeWebView = webView
        activity.intent?.let { maybeIngestShareIntent(it, notifyJs = false) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        activity.intent = intent
        maybeIngestShareIntent(intent, notifyJs = true)
    }

    // =========================================================================
    // 1. mDNS / NSD Discovery (`_openbox._tcp.`)
    // =========================================================================

    @Command
    fun discoverMacServices(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(DiscoverArgs::class.java)
        } catch (_: Exception) {
            DiscoverArgs()
        }
        val timeoutMs = (args.timeoutMs ?: 3500).coerceIn(1000, 10000).toLong()
        val targetFingerprint = args.targetFingerprint?.trim()?.takeIf { it.isNotEmpty() }

        val nsdManager = activity.applicationContext.getSystemService(Context.NSD_SERVICE) as? NsdManager
        if (nsdManager == null) {
            val ret = JSObject()
            ret.put("services", JSArray())
            invoke.resolve(ret)
            return
        }

        val wifiManager = activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val multicastLock = try {
            wifiManager?.createMulticastLock("openbox_mdns_discovery")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) {
            null
        }

        val finished = AtomicBoolean(false)
        val discovered = CopyOnWriteArrayList<JSObject>()
        val seenKeys = mutableSetOf<String>()
        val seenLock = Any()
        val activeApi34Callbacks = CopyOnWriteArrayList<Any>()

        var discoveryListener: NsdManager.DiscoveryListener? = null

        fun finishDiscovery() {
            if (!finished.compareAndSet(false, true)) return
            discoveryListener?.let { listener ->
                try {
                    nsdManager.stopServiceDiscovery(listener)
                } catch (_: Exception) {
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                for (cb in activeApi34Callbacks) {
                    try {
                        @Suppress("UNCHECKED_CAST")
                        nsdManager.unregisterServiceInfoCallback(cb as NsdManager.ServiceInfoCallback)
                    } catch (_: Exception) {
                    }
                }
                activeApi34Callbacks.clear()
            }
            try {
                if (multicastLock?.isHeld == true) {
                    multicastLock.release()
                }
            } catch (_: Exception) {
            }

            val arr = JSArray()
            for (item in discovered) {
                arr.put(item)
            }
            val ret = JSObject()
            ret.put("services", arr)
            invoke.resolve(ret)
        }

        val timeoutRunnable = Runnable { finishDiscovery() }
        mainHandler.postDelayed(timeoutRunnable, timeoutMs)

        fun recordResolved(info: NsdServiceInfo) {
            val attrs = extractTxtAttributes(info)
            val fp = attrs["fp"]?.trim().orEmpty()
            val macName = attrs["host"]?.trim()?.takeIf { it.isNotEmpty() } ?: info.serviceName
            val protocolVersion = attrs["v"]?.trim()?.toIntOrNull() ?: 1
            val txtPort = attrs["port"]?.trim()?.toIntOrNull()
            val resolvedPort = if (info.port in 1024..65535) info.port else (txtPort ?: 0)
            val hostAddr = pickBestHostAddress(info)

            if (fp.isEmpty() || hostAddr.isNullOrBlank() || resolvedPort < 1024) {
                return
            }

            val dedupKey = "$fp|$hostAddr|$resolvedPort"
            val added = synchronized(seenLock) { seenKeys.add(dedupKey) }
            if (added) {
                val obj = JSObject()
                obj.put("instanceName", info.serviceName ?: "")
                obj.put("fingerprint", fp)
                obj.put("macName", macName)
                obj.put("host", hostAddr)
                obj.put("port", resolvedPort)
                obj.put("protocolVersion", protocolVersion)
                discovered.add(obj)
            }

            // Early exit once we find the exact paired Mac over IPv4 LAN
            if (targetFingerprint != null && fp == targetFingerprint && isIpv4Literal(hostAddr)) {
                mainHandler.removeCallbacks(timeoutRunnable)
                finishDiscovery()
            }
        }

        // Legacy API 29-33 serialized resolve queue (NsdManager rejects concurrent resolveService calls)
        val resolveQueue = LinkedBlockingQueue<NsdServiceInfo>()
        val resolving = AtomicBoolean(false)

        fun drainLegacyResolveQueue() {
            if (finished.get()) return
            if (!resolving.compareAndSet(false, true)) return
            val next = resolveQueue.poll()
            if (next == null) {
                resolving.set(false)
                return
            }
            try {
                @Suppress("DEPRECATION")
                nsdManager.resolveService(next, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                        resolving.set(false)
                        drainLegacyResolveQueue()
                    }

                    override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                        recordResolved(serviceInfo)
                        resolving.set(false)
                        drainLegacyResolveQueue()
                    }
                })
            } catch (_: Exception) {
                resolving.set(false)
                drainLegacyResolveQueue()
            }
        }

        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(regType: String) {}

            override fun onServiceFound(service: NsdServiceInfo) {
                if (finished.get()) return
                val svcType = service.serviceType ?: ""
                if (!svcType.contains("_openbox._tcp")) return

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    val cb = object : NsdManager.ServiceInfoCallback {
                        override fun onServiceInfoCallbackRegistrationFailed(errorCode: Int) {}
                        override fun onServiceUpdated(serviceInfo: NsdServiceInfo) {
                            recordResolved(serviceInfo)
                        }
                        override fun onServiceLost() {}
                        override fun onServiceInfoCallbackUnregistered() {}
                    }
                    activeApi34Callbacks.add(cb)
                    try {
                        nsdManager.registerServiceInfoCallback(service, nsdExecutor, cb)
                    } catch (_: Exception) {
                        activeApi34Callbacks.remove(cb)
                    }
                } else {
                    resolveQueue.offer(service)
                    drainLegacyResolveQueue()
                }
            }

            override fun onServiceLost(service: NsdServiceInfo) {}
            override fun onDiscoveryStopped(serviceType: String) {}

            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                mainHandler.removeCallbacks(timeoutRunnable)
                finishDiscovery()
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }

        discoveryListener = listener
        try {
            nsdManager.discoverServices(MDNS_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (_: Exception) {
            mainHandler.removeCallbacks(timeoutRunnable)
            finishDiscovery()
        }
    }

    private fun extractTxtAttributes(info: NsdServiceInfo): Map<String, String> {
        val result = mutableMapOf<String, String>()
        val rawAttrs = try {
            info.attributes
        } catch (_: Exception) {
            null
        } ?: return result
        for ((k, v) in rawAttrs) {
            if (k != null && v != null) {
                result[k] = String(v, Charsets.UTF_8)
            }
        }
        return result
    }

    private fun pickBestHostAddress(info: NsdServiceInfo): String? {
        val candidates = mutableListOf<InetAddress>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            try {
                candidates.addAll(info.hostAddresses)
            } catch (_: Exception) {
            }
        }
        if (candidates.isEmpty()) {
            @Suppress("DEPRECATION")
            info.host?.let { candidates.add(it) }
        }
        val ipv4 = candidates.firstOrNull { it is Inet4Address && !it.isLoopbackAddress && !it.isAnyLocalAddress }
            ?: candidates.firstOrNull { it is Inet4Address }
        val chosen = ipv4 ?: candidates.firstOrNull { !it.isLoopbackAddress } ?: candidates.firstOrNull()
        return chosen?.hostAddress?.substringBefore('%')
    }

    private fun isIpv4Literal(addr: String): Boolean {
        val parts = addr.split('.')
        if (parts.size != 4) return false
        return parts.all { p -> p.toIntOrNull()?.let { it in 0..255 } == true }
    }

    // =========================================================================
    // 2. Android Share Sheet (`ACTION_SEND` / `ACTION_SEND_MULTIPLE`)
    // =========================================================================

    private fun maybeIngestShareIntent(intent: Intent, notifyJs: Boolean) {
        val action = intent.action ?: return
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) {
            return
        }

        val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()?.takeIf { it.isNotEmpty() }
        val sharedSubject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim()?.takeIf { it.isNotEmpty() }
        val mimeType = intent.type
        val uris = extractShareUris(intent, action)

        if (sharedText == null && uris.isEmpty()) {
            return
        }

        // Prevent re-ingesting the exact same Intent on configuration changes
        intent.action = Intent.ACTION_MAIN

        synchronized(shareLock) {
            shareStagingInProgress = true
        }

        ioExecutor.execute {
            try {
                cleanupShareCacheDir()
                val batchId = UUID.randomUUID().toString()
                val batchDir = File(File(activity.cacheDir, SHARE_CACHE_DIR_NAME), batchId)
                val stagedFiles = JSArray()
                var fileCount = 0

                for (uri in uris.take(MAX_STAGED_FILES)) {
                    val staged = stageContentUri(uri, batchDir, mimeType) ?: continue
                    stagedFiles.put(staged)
                    fileCount += 1
                }

                val kind = when {
                    fileCount > 0 && sharedText != null -> "mixed"
                    fileCount > 0 -> "files"
                    else -> "text"
                }

                val payload = JSObject()
                payload.put("id", batchId)
                payload.put("kind", kind)
                if (sharedText != null) payload.put("text", sharedText)
                if (sharedSubject != null) payload.put("subject", sharedSubject)
                payload.put("files", stagedFiles)

                synchronized(shareLock) {
                    pendingShare = if (fileCount > 0 || sharedText != null) payload else null
                    shareStagingInProgress = false
                    shareLock.notifyAll()
                }

                if (notifyJs && (fileCount > 0 || sharedText != null)) {
                    trigger("share-received", payload)
                    mainHandler.post {
                        activeWebView?.evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('openbox-share-intent'));",
                            null
                        )
                    }
                }
            } catch (_: Exception) {
                synchronized(shareLock) {
                    shareStagingInProgress = false
                    shareLock.notifyAll()
                }
            }
        }
    }

    private fun extractShareUris(intent: Intent, action: String): List<Uri> {
        val result = mutableListOf<Uri>()
        if (action == Intent.ACTION_SEND) {
            val single = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            if (single != null) result.add(single)
        } else if (action == Intent.ACTION_SEND_MULTIPLE) {
            val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
            }
            if (list != null) {
                result.addAll(list)
            }
        }

        // Fallback to ClipData if EXTRA_STREAM was absent
        if (result.isEmpty()) {
            val clip = intent.clipData
            if (clip != null) {
                for (i in 0 until clip.itemCount) {
                    clip.getItemAt(i)?.uri?.let { result.add(it) }
                }
            }
        }
        return result
    }

    private fun stageContentUri(uri: Uri, batchDir: File, fallbackMime: String?): JSObject? {
        val resolver = activity.contentResolver
        val resolvedMime = resolver.getType(uri) ?: fallbackMime ?: "application/octet-stream"
        var displayName: String? = null
        var reportedSize: Long = -1L

        try {
            resolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0) {
                        displayName = cursor.getString(nameIdx)
                    }
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        reportedSize = cursor.getLong(sizeIdx)
                    }
                }
            }
        } catch (_: Exception) {
        }

        if (displayName.isNullOrBlank()) {
            displayName = uri.lastPathSegment?.substringAfterLast('/')
        }
        val safeName = ensureSafeFilename(displayName, resolvedMime)

        if (!batchDir.exists()) {
            batchDir.mkdirs()
        }
        val targetFile = uniqueStagedFile(batchDir, safeName)

        var copiedBytes = 0L
        try {
            val input = resolver.openInputStream(uri) ?: return null
            input.use { stream ->
                FileOutputStream(targetFile).use { out ->
                    val buffer = ByteArray(STREAM_BUFFER_SIZE)
                    while (true) {
                        val read = stream.read(buffer)
                        if (read <= 0) break
                        out.write(buffer, 0, read)
                        copiedBytes += read
                    }
                    out.flush()
                }
            }
        } catch (_: Exception) {
            targetFile.delete()
            return null
        }

        val finalSize = if (copiedBytes > 0L) copiedBytes else reportedSize.coerceAtLeast(0L)
        val obj = JSObject()
        obj.put("name", targetFile.name)
        obj.put("mime", resolvedMime)
        obj.put("size", finalSize)
        obj.put("path", targetFile.absolutePath)
        return obj
    }

    private fun ensureSafeFilename(rawName: String?, mime: String): String {
        val cleaned = (rawName ?: "")
            .trim()
            .replace(Regex("[\\\\/\\x00-\\x1F]"), "_")
            .take(120)
        val base = if (cleaned.isBlank() || cleaned == "." || cleaned == "..") {
            "shared_${System.currentTimeMillis()}"
        } else {
            cleaned
        }
        if (base.contains('.')) return base
        val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
        return if (!ext.isNullOrBlank()) "$base.$ext" else base
    }

    private fun uniqueStagedFile(dir: File, filename: String): File {
        var candidate = File(dir, filename)
        if (!candidate.exists()) return candidate
        val dot = filename.lastIndexOf('.')
        val stem = if (dot > 0) filename.substring(0, dot) else filename
        val ext = if (dot > 0) filename.substring(dot) else ""
        var i = 1
        while (i < 1000) {
            candidate = File(dir, "$stem ($i)$ext")
            if (!candidate.exists()) return candidate
            i += 1
        }
        return File(dir, "$stem-${System.currentTimeMillis()}$ext")
    }

    private fun cleanupShareCacheDir() {
        try {
            val root = File(activity.cacheDir, SHARE_CACHE_DIR_NAME)
            if (root.exists()) {
                root.deleteRecursively()
            }
        } catch (_: Exception) {
        }
    }

    @Command
    fun getPendingShare(invoke: Invoke) {
        ioExecutor.execute {
            val payload = synchronized(shareLock) {
                val deadline = System.currentTimeMillis() + 5000L
                while (shareStagingInProgress) {
                    val remaining = deadline - System.currentTimeMillis()
                    if (remaining <= 0L) break
                    try {
                        shareLock.wait(remaining)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
                pendingShare
            }
            val ret = JSObject()
            if (payload != null) {
                ret.put("payload", payload)
            }
            invoke.resolve(ret)
        }
    }

    @Command
    fun clearPendingShare(invoke: Invoke) {
        synchronized(shareLock) {
            pendingShare = null
        }
        ioExecutor.execute {
            cleanupShareCacheDir()
            val ret = JSObject()
            ret.put("cleared", true)
            invoke.resolve(ret)
        }
    }

    // =========================================================================
    // 3. BiometricPrompt / System Device Credential Lock
    // =========================================================================

    @Command
    fun getBiometricCapability(invoke: Invoke) {
        val manager = BiometricManager.from(activity)
        val combinedAuth = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL
        } else {
            BiometricManager.Authenticators.BIOMETRIC_WEAK
        }
        val bioStatus = manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK)
        val combinedStatus = manager.canAuthenticate(combinedAuth)

        val biometricAvailable = bioStatus == BiometricManager.BIOMETRIC_SUCCESS
        val keyguardSecure = try {
            val km = activity.getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
            km?.isDeviceSecure == true
        } catch (_: Exception) {
            false
        }
        val available = combinedStatus == BiometricManager.BIOMETRIC_SUCCESS || biometricAvailable || keyguardSecure

        val statusText = when {
            biometricAvailable && keyguardSecure -> "biometric_and_credential"
            biometricAvailable -> "biometric"
            keyguardSecure -> "device_credential"
            bioStatus == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "none_enrolled"
            else -> "unavailable"
        }

        val ret = JSObject()
        ret.put("available", available)
        ret.put("biometricAvailable", biometricAvailable)
        ret.put("deviceCredentialAvailable", keyguardSecure)
        ret.put("status", statusText)
        invoke.resolve(ret)
    }

    @Command
    fun authenticateBiometric(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(BiometricPromptArgs::class.java)
        } catch (_: Exception) {
            BiometricPromptArgs()
        }
        val fragmentActivity = activity as? FragmentActivity
        if (fragmentActivity == null) {
            val ret = JSObject()
            ret.put("authenticated", false)
            ret.put("cancelled", false)
            ret.put("error", "当前 Activity 不支持生物识别认证")
            invoke.resolve(ret)
            return
        }

        val title = args.title?.takeIf { it.isNotBlank() } ?: "解锁 OpenBox"
        val subtitle = args.subtitle?.takeIf { it.isNotBlank() } ?: "验证身份以查看 2FA 验证码与日历"
        val description = args.description?.takeIf { it.isNotBlank() }

        val resolved = AtomicBoolean(false)
        fun sendResult(authenticated: Boolean, cancelled: Boolean, error: String?) {
            if (!resolved.compareAndSet(false, true)) return
            val ret = JSObject()
            ret.put("authenticated", authenticated)
            ret.put("cancelled", cancelled)
            if (error != null) ret.put("error", error)
            invoke.resolve(ret)
        }

        mainHandler.post {
            try {
                val executor = ContextCompat.getMainExecutor(fragmentActivity)
                val prompt = BiometricPrompt(
                    fragmentActivity,
                    executor,
                    object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                            sendResult(authenticated = true, cancelled = false, error = null)
                        }

                        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                            val isCancel = errorCode == BiometricPrompt.ERROR_USER_CANCELED ||
                                errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
                                errorCode == BiometricPrompt.ERROR_CANCELED
                            sendResult(
                                authenticated = false,
                                cancelled = isCancel,
                                error = errString.toString()
                            )
                        }

                        override fun onAuthenticationFailed() {
                            // User can retry inside the system dialog; do not resolve yet.
                        }
                    }
                )

                val builder = BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                if (description != null) {
                    builder.setDescription(description)
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    builder.setAllowedAuthenticators(
                        BiometricManager.Authenticators.BIOMETRIC_WEAK or
                            BiometricManager.Authenticators.DEVICE_CREDENTIAL
                    )
                } else {
                    @Suppress("DEPRECATION")
                    builder.setDeviceCredentialAllowed(true)
                }

                prompt.authenticate(builder.build())
            } catch (e: Exception) {
                sendResult(
                    authenticated = false,
                    cancelled = false,
                    error = e.message ?: "无法唤起系统生物识别或锁屏认证"
                )
            }
        }
    }

    // =========================================================================
    // 4. Window Privacy (`FLAG_SECURE`) & Keep Screen On
    // =========================================================================

    @Command
    fun setPrivacyScreen(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(BooleanFlagArgs::class.java)
        } catch (_: Exception) {
            BooleanFlagArgs()
        }
        mainHandler.post {
            try {
                if (secureAfterScan != null) {
                    // HyperOS backgrounds the task if FLAG_SECURE is set while the
                    // camera permission sheet or preview is opening. Apply it after.
                    secureAfterScan = args.enabled
                } else {
                    applySecureFlag(args.enabled)
                }
                val ret = JSObject()
                ret.put("enabled", args.enabled)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject("Failed to toggle FLAG_SECURE: ${e.message}")
            }
        }
    }

    // =========================================================================
    // 5. QR scan (Camera2 + ZXing) on the current activity.
    //    A new Activity plus FLAG_SECURE makes HyperOS move the task backward,
    //    which is the "tap scan and the app minimizes" report. ML Kit is not used.
    // =========================================================================

    override fun onPause(host: AppCompatActivity) {
        activeScan?.onHostPause()
    }

    override fun onResume(host: AppCompatActivity) {
        activeScan?.onHostResume()
    }

    override fun onDestroy(host: AppCompatActivity) {
        if (pendingScan != null || activeScan != null) {
            finishScan(QrScanOverlay.STATUS_CANCELLED, null, null)
        }
    }

    @Command
    fun scanQr(invoke: Invoke) {
        mainHandler.post {
            try {
                if (pendingScan != null || activeScan != null) {
                    invoke.reject("扫码界面已经打开")
                    return@post
                }
                pendingScan = invoke
                val hadSecure =
                    activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0
                secureAfterScan = hadSecure
                clearSecureFlagNow()
                val overlay = QrScanOverlay(activity) { status, content, message ->
                    mainHandler.post { finishScan(status, content, message) }
                }
                activeScan = overlay
                overlay.attach()
                val decor = activity.window.decorView
                // One frame, then a short pause, so HyperOS has dropped FLAG_SECURE
                // before the system permission sheet is allowed to appear.
                decor.post {
                    decor.postDelayed({ continueScanAfterSecureCleared() }, 300)
                }
            } catch (e: Exception) {
                finishScan(
                    QrScanOverlay.STATUS_UNAVAILABLE,
                    null,
                    e.message ?: "无法打开扫码界面",
                )
            }
        }
    }

    @PermissionCallback
    private fun onCameraPermission(invoke: Invoke) {
        mainHandler.post {
            val overlay = activeScan ?: return@post
            if (invoke !== pendingScan) return@post
            if (overlay.hasCameraPermission()) {
                overlay.beginScanning()
            } else {
                overlay.showBlocked(
                    "未授予相机权限，扫码无法继续。\n\n请在系统设置中允许 OpenBox 使用相机，或返回后手动粘贴 Mac 上的配对串。",
                    denied = true,
                )
            }
        }
    }

    private fun continueScanAfterSecureCleared() {
        val overlay = activeScan ?: return
        val invoke = pendingScan ?: return
        try {
            when {
                !overlay.hasCameraHardware() -> overlay.showBlocked(
                    "这台手机没有可用的相机。请返回后，手动粘贴 Mac 上的配对串或同步串。",
                    denied = false,
                )
                overlay.hasCameraPermission() -> overlay.beginScanning()
                else -> requestPermissionForAlias("camera", invoke, "onCameraPermission")
            }
        } catch (t: Throwable) {
            overlay.showBlocked(
                "系统没有弹出相机权限（${t.message ?: "权限申请失败"}）。请在系统设置中允许 OpenBox 使用相机，或返回后手动粘贴配对串。",
                denied = true,
            )
        }
    }

    private fun finishScan(status: String, content: String?, message: String?) {
        val invoke = pendingScan
        val overlay = activeScan
        pendingScan = null
        activeScan = null
        val restoreSecure = secureAfterScan == true
        secureAfterScan = null
        try {
            overlay?.detach()
        } catch (_: Exception) {
        }
        val decor = activity.window?.decorView
        if (decor != null) {
            decor.post { applySecureFlag(restoreSecure) }
        } else {
            applySecureFlag(restoreSecure)
        }
        if (invoke == null) return
        try {
            val ret = JSObject()
            ret.put("status", status)
            if (!content.isNullOrEmpty()) ret.put("content", content)
            if (!message.isNullOrEmpty()) ret.put("message", message)
            invoke.resolve(ret)
        } catch (_: Exception) {
        }
    }

    private fun clearSecureFlagNow() {
        val window = activity.window
        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val attrs = window.attributes
        attrs.flags = attrs.flags and WindowManager.LayoutParams.FLAG_SECURE.inv()
        window.attributes = attrs
    }

    private fun applySecureFlag(enabled: Boolean) {
        try {
            if (enabled) {
                activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            } else {
                clearSecureFlagNow()
            }
        } catch (_: Exception) {
        }
    }

    @Command
    fun setKeepScreenOn(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(BooleanFlagArgs::class.java)
        } catch (_: Exception) {
            BooleanFlagArgs()
        }
        mainHandler.post {
            try {
                if (args.enabled) {
                    activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
                val ret = JSObject()
                ret.put("enabled", args.enabled)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject("Failed to toggle FLAG_KEEP_SCREEN_ON: ${e.message}")
            }
        }
    }
}
