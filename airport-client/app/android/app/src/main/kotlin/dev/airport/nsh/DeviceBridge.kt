package dev.airport.nsh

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
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import com.longbridge.nsh.NshView
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The Android-only helpers of the Flutter app's `dev.airport/device` channel. */
internal class DeviceBridge(
    private val view: NshView,
    private val context: Context,
    private val scope: CoroutineScope,
) {
    private val packages: PackageManager get() = context.packageManager

    fun serve() {
        view.serve(scope, "app.abis") { Build.SUPPORTED_ABIS.toList() }
        // Loading hundreds of app labels stalls the UI thread, so list apps off it.
        view.serve(scope, "app.apps") { withContext(Dispatchers.IO) { installedApps(it.boolean("system")) } }
        view.serve(scope, "app.appIcon") { withContext(Dispatchers.IO) { appIcon(it.string("package")) } }
        view.serve(scope, "app.captivePortalApps") { withContext(Dispatchers.IO) { captivePortalApps() } }
        view.serve(scope, "app.defaultBrowser") { defaultBrowser() }
        view.serve(scope, "app.bindDirect") { bindDirect(it.boolean("enable")) }
        view.serve(scope, "app.canInstall") { packages.canRequestPackageInstalls() }
        view.serve(scope, "app.openInstallSettings") {
            context.startActivity(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            null
        }
        view.serve(scope, "app.installApk") { withContext(Dispatchers.IO) { installApk(it.string("path")) } }
        view.serve(scope, "app.downloadUpdate") {
            val url = it.string("url")
            val sha256 = it.string("sha256")
            val version = it.string("version")
            withContext(Dispatchers.IO) { downloadUpdate(url, sha256, version) }
        }
        view.serve(scope, "app.alwaysOnVpn") { alwaysOnVpn() }
        view.serve(scope, "app.openVpnSettings") {
            context.startActivity(Intent(Settings.ACTION_VPN_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            null
        }
    }

    private fun alwaysOnVpn(): Boolean = runCatching {
        Settings.Secure.getString(context.contentResolver, "always_on_vpn_app") == context.packageName
    }.getOrDefault(false)

    /** Launcher apps, or every package when [includeSystem]: the Wi-Fi sign-in app and Play
     * services have no launcher icon. */
    private fun installedApps(includeSystem: Boolean): List<Map<String, String>> {
        val apps = if (includeSystem) {
            packages.getInstalledApplications(0).map { info ->
                val label = info.loadLabel(packages).toString().trim()
                mapOf("package" to info.packageName, "label" to label.ifEmpty { info.packageName }.take(80))
            }
        } else {
            val launchers = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            packages.queryIntentActivities(launchers, PackageManager.MATCH_ALL).mapNotNull { info ->
                val name = info.activityInfo?.packageName ?: return@mapNotNull null
                val label = info.loadLabel(packages)?.toString()?.trim().orEmpty()
                if (label.isEmpty()) return@mapNotNull null
                mapOf("package" to name, "label" to label.take(80))
            }
        }
        return apps.distinctBy { it["package"] }
            .sortedBy { it["label"]?.lowercase() }
            .take(if (includeSystem) 1200 else 500)
    }

    /** The icon as a small PNG data URL, or null when there is none. */
    private fun appIcon(packageName: String): String? {
        if (packageName.isEmpty()) return null
        val drawable = runCatching { packages.getApplicationIcon(packageName) }.getOrNull() ?: return null
        val size = 96
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        drawable.setBounds(0, 0, size, size)
        drawable.draw(Canvas(bitmap))
        val output = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)
        bitmap.recycle()
        return "data:image/png;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
    }

    /** The packages that handle the system's captive portal sign-in; OEMs rename them. */
    private fun captivePortalApps(): List<String> {
        val signIn = Intent("android.net.conn.CAPTIVE_PORTAL")
        return packages.queryIntentActivities(signIn, PackageManager.MATCH_ALL)
            .mapNotNull { it.activityInfo?.packageName }
            .distinct()
    }

    private fun defaultBrowser(): String? {
        val view = Intent(Intent.ACTION_VIEW, Uri.parse("http://example.com"))
        val name = packages.resolveActivity(view, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
        if (name.isNullOrEmpty() || name == "android" || name == context.packageName) return null
        return name
    }

    /** Binds this process to a network outside the VPN, for one direct download. */
    private fun bindDirect(enable: Boolean): Boolean {
        val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        if (!enable) {
            manager.bindProcessToNetwork(null)
            return true
        }
        @Suppress("DEPRECATION")
        val network = manager.allNetworks.firstOrNull { candidate ->
            val capabilities = manager.getNetworkCapabilities(candidate) ?: return@firstOrNull false
            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        } ?: return false
        return manager.bindProcessToNetwork(network)
    }

    /** `AppUpdatePage._download`: streams the APK into the cache, reporting `app.updateProgress`,
     * and keeps it only when its hash is the published one. */
    private fun downloadUpdate(address: String, sha256: String, version: String): String {
        require(Regex("""\d+\.\d+\.\d+""").matches(version)) { "version" }
        val file = File(context.cacheDir, "ClashNova-$version.apk")
        file.delete()
        val connection = follow(URL(address))
        try {
            val total = connection.contentLengthLong.takeIf { it in 1..MAX_APK } ?: 0
            val digest = MessageDigest.getInstance("SHA-256")
            var received = 0L
            var reported = 0L
            file.outputStream().use { output ->
                connection.inputStream.use { input ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        received += count
                        check(received <= MAX_APK) { "apk_size" }
                        digest.update(buffer, 0, count)
                        output.write(buffer, 0, count)
                        val now = SystemClock.elapsedRealtime()
                        if (now - reported >= 100) {
                            reported = now
                            report(received, total)
                        }
                    }
                }
            }
            report(received, total)
            val actual = digest.digest().joinToString("") { "%02x".format(it) }
            check(actual == sha256.lowercase()) { "apk_hash" }
            return file.path
        } catch (e: Exception) {
            file.delete()
            throw e
        } finally {
            connection.disconnect()
        }
    }

    private fun report(received: Long, total: Long) {
        val progress = mapOf("received" to received, "total" to total)
        view.post { view.send("app.updateProgress", progress) }
    }

    /** At most three redirects, HTTPS all the way. */
    private fun follow(start: URL): HttpURLConnection {
        var url = start
        for (redirects in 0..3) {
            check(url.protocol == "https" && url.userInfo == null) { "apk_redirect" }
            val connection = url.openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 30_000
            connection.readTimeout = 30_000
            connection.setRequestProperty("User-Agent", "ClashNova-Mobile")
            val status = connection.responseCode
            if (status == HttpURLConnection.HTTP_OK) return connection
            val location = connection.getHeaderField("Location")
            connection.disconnect()
            check(status in listOf(301, 302, 303, 307, 308)) { "$status" }
            url = URL(url, location ?: throw IllegalStateException("apk_redirect"))
        }
        throw IllegalStateException("apk_redirect")
    }

    private fun installApk(path: String): Any? {
        val file = File(path)
        require(file.isFile && file.length() in 1..MAX_APK && allowed(file)) { "apk" }
        if (!packages.canRequestPackageInstalls()) throw SecurityException("permission")
        val installer = packages.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        val sessionId = installer.createSession(params)
        installer.openSession(sessionId).use { session ->
            session.openWrite("clashnova.apk", 0, file.length()).use { output ->
                file.inputStream().use { it.copyTo(output) }
                session.fsync(output)
            }
            val callback = PendingIntent.getBroadcast(
                context,
                sessionId,
                Intent(context, ApkInstallReceiver::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or
                    if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0,
            )
            session.commit(callback.intentSender)
        }
        return null
    }

    private fun allowed(file: File): Boolean {
        val canonical = file.canonicalFile
        return listOfNotNull(context.filesDir, context.cacheDir, context.getExternalFilesDir(null))
            .map { it.canonicalFile }
            .any { canonical.path == it.path || canonical.path.startsWith(it.path + File.separator) }
    }

    private companion object {
        /** `maxApkBytes`. */
        const val MAX_APK = 120L * 1024 * 1024
    }
}

/** Shows the system's install confirmation, which the session hands over in this intent. */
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
