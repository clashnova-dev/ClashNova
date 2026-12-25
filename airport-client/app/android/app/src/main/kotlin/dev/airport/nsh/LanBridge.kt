package dev.airport.nsh

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.system.Os
import android.util.Log
import com.longbridge.nsh.NshView
import java.io.File
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** lan-ffi's two Java functions (lan-ffi/src/android.rs). */
internal object LanNative {
    init {
        System.loadLibrary("nova_lan")
    }

    external fun invoke(request: String): String

    /** Waits for the next event. */
    external fun nextEvent(): String
}

/** One reader of the events for the process, handing them to the interface on screen. */
private object LanEvents {
    @Volatile
    var target: NshView? = null
    private var reading = false

    @Synchronized
    fun read() {
        if (reading) return
        reading = true
        val main = Handler(Looper.getMainLooper())
        thread(isDaemon = true, name = "lan-events") {
            while (true) {
                try {
                    val event = jsonValue(JSONObject(LanNative.nextEvent()))
                    main.post { target?.send("lan.event", event) }
                } catch (e: Exception) {
                    Log.w("lan", "event: ${e.message}")
                }
            }
        }
    }
}

/**
 * The LAN transfer, for the interface, as ios/App/LanBridge.swift: `lan.call` runs a command,
 * `lan.event` carries what it reports. Here the crate discovers by itself, behind a multicast lock.
 */
internal class LanBridge(
    private val view: NshView,
    private val context: Context,
    private val requests: Requests,
    private val scope: CoroutineScope,
) {
    private var multicast: WifiManager.MulticastLock? = null

    fun serve() {
        view.serve(scope, "lan.call") { call(it.all) }
        view.serve(scope, "lan.pickFile") { pickFile() }
    }

    fun destroy() {
        if (LanEvents.target === view) LanEvents.target = null
        hold(false)
    }

    /** The reply as it is, `{ok}` or `{error}`: the interface reads both. */
    private suspend fun call(arguments: Map<*, *>): Any? {
        LanEvents.target = view
        val request = JSONObject(arguments)
        val command = request.optString("cmd")
        if (command == "start") {
            request.put("dataDir", File(context.filesDir, "lan").path)
            // Where the Flutter app puts received files.
            request.put("saveDir", File(context.filesDir, "ClashNova").path)
            request.put("alias", hostName())
            request.put("tablet", context.resources.configuration.smallestScreenWidthDp >= 600)
        }
        val reply = withContext(Dispatchers.IO) {
            LanEvents.read()
            JSONObject(LanNative.invoke(request.toString()))
        }
        val settings = reply.optJSONObject("ok")
        if (settings != null && command in listOf("start", "setDiscoverable")) {
            hold(settings.optBoolean("discoverable", true))
        }
        return jsonValue(reply)
    }

    /** The default name the Flutter app gives this device. */
    private fun hostName(): String {
        val name = runCatching { Os.uname().nodename.trim() }.getOrDefault("")
        return if (name.isEmpty() || name == "localhost") "ClashNova" else name
    }

    /** Wi-Fi drivers drop multicast unless someone holds this. */
    private fun hold(on: Boolean) {
        if (!on) {
            multicast?.takeIf { it.isHeld }?.release()
            multicast = null
            return
        }
        if (multicast?.isHeld == true) return
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
        multicast = wifi.createMulticastLock("clashnova-lan").apply {
            setReferenceCounted(false)
            acquire()
        }
    }

    /** The path of a copy of the file the user picked, null when they go back. */
    private suspend fun pickFile(): String? {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
        val (result, data) = requests.result(intent)
        val uri = data?.data?.takeIf { result == Activity.RESULT_OK } ?: return null
        return withContext(Dispatchers.IO) { copy(uri) }
    }

    private fun copy(uri: Uri): String {
        val outgoing = File(context.cacheDir, "lan-outgoing")
        val yesterday = System.currentTimeMillis() - 24 * 60 * 60 * 1000
        outgoing.listFiles()?.filter { it.lastModified() < yesterday }?.forEach { it.deleteRecursively() }
        val folder = File(outgoing, System.nanoTime().toString())
        if (!folder.mkdirs()) throw IllegalStateException("Cannot create the outgoing directory")
        val target = File(folder, fileName(uri))
        val input = context.contentResolver.openInputStream(uri) ?: throw IllegalStateException("Cannot read the file")
        input.use { from -> target.outputStream().use { from.copyTo(it) } }
        return target.path
    }

    /** The provider's name for the file, as one path segment. */
    private fun fileName(uri: Uri): String {
        val shown = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
            ?.use { if (it.moveToFirst()) it.getString(0) else null }
        val name = (shown ?: uri.lastPathSegment ?: "").substringAfterLast('/').replace('\u0000', '_')
        return if (name.isBlank() || name == "." || name == "..") "file" else name
    }
}
