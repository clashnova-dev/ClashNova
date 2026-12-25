package dev.airport.airport_mobile

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.provider.Settings
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream
import java.io.File

class MainActivity : FlutterActivity() {
    private var multicastLock: WifiManager.MulticastLock? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, LAN_CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    // 局域网组播锁：WiFi 驱动默认过滤组播包，持锁后才能收到对端 announce。
                    "acquireMulticastLock" -> result.success(acquireMulticastLock())
                    "releaseMulticastLock" -> {
                        releaseMulticastLock()
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, DEVICE_CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "abis" -> result.success(Build.SUPPORTED_ABIS.toList())
                    // Loading hundreds of app labels stalls the UI thread, so list apps off it.
                    "apps" -> runAsync(result) { installedApps(call.argument<Boolean>("system") == true) }
                    "appIcon" -> runAsync(result) { appIcon(call.argument<String>("package")) }
                    "captivePortalApps" -> runAsync(result) { captivePortalApps() }
                    "defaultBrowser" -> result.success(defaultBrowser())
                    "bindDirect" -> result.success(bindDirect(call.argument<Boolean>("enable") == true))
                    "canInstall" -> result.success(packageManager.canRequestPackageInstalls())
                    "openInstallSettings" -> {
                        openInstallSettings()
                        result.success(null)
                    }
                    "installApk" -> installApk(call.argument<String>("path"), result)
                    "alwaysOnVpn" -> result.success(isAlwaysOnVpn())
                    "openVpnSettings" -> {
                        startActivity(Intent(Settings.ACTION_VPN_SETTINGS))
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            }
    }

    private fun isAlwaysOnVpn(): Boolean = runCatching {
        Settings.Secure.getString(contentResolver, "always_on_vpn_app") == packageName
    }.getOrDefault(false)

    private fun <T> runAsync(result: MethodChannel.Result, block: () -> T) {
        Thread {
            try {
                val value = block()
                runOnUiThread { result.success(value) }
            } catch (error: Exception) {
                runOnUiThread { result.error("device", error.message, null) }
            }
        }.start()
    }

    /**
     * Launcher apps, or every installed package when [includeSystem] is set. The
     * Wi-Fi sign-in app and other per-app VPN targets such as Google Play
     * services have no launcher icon, so they only appear in the full list
     * (which needs QUERY_ALL_PACKAGES on Android 11+).
     */
    private fun installedApps(includeSystem: Boolean): List<Map<String, String>> {
        val apps = if (includeSystem) {
            packageManager.getInstalledApplications(0).mapNotNull { info ->
                val label = info.loadLabel(packageManager).toString().trim()
                mapOf("package" to info.packageName, "label" to (label.ifEmpty { info.packageName }).take(80))
            }
        } else {
            val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            packageManager.queryIntentActivities(intent, PackageManager.MATCH_ALL).mapNotNull { info ->
                val name = info.activityInfo?.packageName ?: return@mapNotNull null
                val label = info.loadLabel(packageManager)?.toString()?.trim().orEmpty()
                if (label.isEmpty()) return@mapNotNull null
                mapOf("package" to name, "label" to label.take(80))
            }
        }
        return apps.distinctBy { it["package"] }
            .sortedBy { it["label"]?.lowercase() }
            .take(if (includeSystem) 1200 else 500)
    }

    /** App icon as a small PNG for the per-app list, or null when unavailable. */
    private fun appIcon(packageName: String?): ByteArray? {
        if (packageName.isNullOrEmpty()) return null
        val drawable = runCatching { packageManager.getApplicationIcon(packageName) }.getOrNull() ?: return null
        val size = 96
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        drawable.setBounds(0, 0, size, size)
        drawable.draw(canvas)
        val output = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)
        bitmap.recycle()
        return output.toByteArray()
    }

    /**
     * Packages handling the system's captive portal sign-in intent. The package
     * name varies by Android version and OEM, so it is resolved at runtime; the
     * app keeps a static fallback list for devices that hide it.
     */
    private fun captivePortalApps(): List<String> {
        val intent = Intent("android.net.conn.CAPTIVE_PORTAL") // ConnectivityManager.ACTION_CAPTIVE_PORTAL_SIGN_IN
        return packageManager.queryIntentActivities(intent, PackageManager.MATCH_ALL)
            .mapNotNull { it.activityInfo?.packageName }
            .distinct()
    }

    private fun defaultBrowser(): String? {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("http://example.com"))
        val name = packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
            ?.activityInfo?.packageName
        if (name.isNullOrEmpty() || name == "android" || name == packageName) return null
        return name
    }

    private fun bindDirect(enable: Boolean): Boolean {
        val manager = applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        if (!enable) {
            manager.bindProcessToNetwork(null)
            return true
        }
        val network = manager.allNetworks.firstOrNull { candidate ->
            val caps = manager.getNetworkCapabilities(candidate) ?: return@firstOrNull false
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        } ?: return false
        return manager.bindProcessToNetwork(network)
    }

    private fun openInstallSettings() {
        val intent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:$packageName"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(intent)
    }

    private fun installApk(path: String?, result: MethodChannel.Result) {
        if (path.isNullOrEmpty()) {
            result.error("install", "missing", null)
            return
        }
        Thread {
            try {
                val file = File(path)
                if (!file.isFile || file.length() <= 0L || file.length() > 120L * 1024 * 1024 || !allowedInstallPath(file)) {
                    throw IllegalArgumentException("apk")
                }
                if (!packageManager.canRequestPackageInstalls()) throw SecurityException("permission")
                val installer = packageManager.packageInstaller
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                val sessionId = installer.createSession(params)
                installer.openSession(sessionId).use { session ->
                    session.openWrite("clashnova.apk", 0, file.length()).use { output ->
                        file.inputStream().use { input -> input.copyTo(output) }
                        session.fsync(output)
                    }
                    val callback = PendingIntent.getBroadcast(
                        this,
                        sessionId,
                        Intent(this, ApkInstallReceiver::class.java),
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
                    )
                    session.commit(callback.intentSender)
                }
                runOnUiThread { result.success(null) }
            } catch (error: SecurityException) {
                runOnUiThread { result.error("permission", error.message, null) }
            } catch (error: Exception) {
                runOnUiThread { result.error("install", error.message, null) }
            }
        }.start()
    }

    private fun allowedInstallPath(file: File): Boolean {
        val canonical = file.canonicalFile
        val roots = listOfNotNull(
            applicationContext.filesDir,
            applicationContext.cacheDir,
            applicationContext.getExternalFilesDir(null),
        ).map { it.canonicalFile }
        return roots.any { root ->
            canonical.path == root.path || canonical.path.startsWith(root.path + File.separator)
        }
    }

    private fun acquireMulticastLock(): Boolean {
        multicastLock?.let { if (it.isHeld) return true }
        val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            ?: return false
        val lock = wifi.createMulticastLock("clashnova-lan").apply {
            setReferenceCounted(false)
            acquire()
        }
        multicastLock = lock
        return lock.isHeld
    }

    private fun releaseMulticastLock() {
        multicastLock?.let { if (it.isHeld) it.release() }
        multicastLock = null
    }

    override fun onDestroy() {
        releaseMulticastLock()
        super.onDestroy()
    }

    companion object {
        private const val LAN_CHANNEL = "dev.airport/lan"
        private const val DEVICE_CHANNEL = "dev.airport/device"
    }
}

/** Shows the system install confirmation. The session fills this intent. */
class ApkInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status != PackageInstaller.STATUS_PENDING_USER_ACTION) return
        val confirm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_INTENT)
        } ?: return
        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(confirm)
    }
}
