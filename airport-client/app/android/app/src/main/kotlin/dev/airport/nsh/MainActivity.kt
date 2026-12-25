package dev.airport.nsh

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.widget.FrameLayout
import androidx.core.view.WindowCompat
import com.longbridge.nsh.NshView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.withContext

/** The single screen of the app: the TSX interface in an `NshView`, and what it asks of the host. */
class MainActivity : Activity() {
    private val scope = MainScope()
    private val requests = Requests(this)
    private lateinit var app: NshView
    private lateinit var vpn: VpnBridge
    private lateinit var lan: LanBridge
    private lateinit var scanner: ScanBridge

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(R.style.NormalTheme)
        super.onCreate(savedInstanceState)
        // Edge to edge: the interface lays itself out inside the safe area.
        WindowCompat.setDecorFitsSystemWindows(window, false)
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT < 35) {
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
        }
        app = NshView(this)
        app.setErrorListener { Log.e("nsh", it) }
        // Read by the interface as host.params: a debug build may take a subscription from this
        // machine over HTTP.
        if (BuildConfig.DEBUG) app.setParams(mapOf("debug" to true))
        serve()
        setContentView(FrameLayout(this).apply { addView(app, -1, -1) })
        load()
    }

    /** What the interface asks of the host (`host.call`). */
    private fun serve() {
        val store = SecureStore(this)
        val files = CoreFiles(applicationContext)
        app.serve(scope, "app.secureRead") { a ->
            val key = a.string("key")
            withContext(Dispatchers.IO) { store.read(key) }
        }
        app.serve(scope, "app.secureWrite") { a ->
            val key = a.string("key")
            val value = a.string("value")
            withContext(Dispatchers.IO) { store.write(key, value) }
            null
        }
        app.serve(scope, "app.tcpPing") {
            TcpPing.measure(it.string("host"), it.number("port").toInt(), it.number("timeoutMs").toInt())
        }
        app.serve(scope, "app.ruleRoot") { files.ruleRoot().path }
        app.serve(scope, "app.ruleNames") { files.ruleNames() }
        app.serve(scope, "app.ruleWrite") { a ->
            val name = a.string("name")
            val data = a.string("data")
            withContext(Dispatchers.IO) { files.writeRule(name, data) }
            null
        }
        app.serve(scope, "app.ruleCommit") { a ->
            val name = a.string("name")
            withContext(Dispatchers.IO) { files.commitRule(name) }
        }
        app.serve(scope, "app.ruleDiscard") { a ->
            val name = a.string("name")
            withContext(Dispatchers.IO) { files.discardRule(name) }
            null
        }
        app.serve(scope, "app.systemBars") {
            val dark = it.boolean("dark")
            WindowCompat.getInsetsController(window, window.decorView).apply {
                isAppearanceLightStatusBars = !dark
                isAppearanceLightNavigationBars = !dark
            }
            window.decorView.setBackgroundColor(if (dark) DARK else LIGHT)
            null
        }
        vpn = VpnBridge(app, applicationContext, requests, scope).also { it.serve() }
        lan = LanBridge(app, applicationContext, requests, scope).also { it.serve() }
        scanner = ScanBridge(app, this, requests, scope).also { it.serve() }
        DeviceBridge(app, applicationContext, scope).serve()
    }

    private fun load() {
        // `nsh dev --server-only --port <port>` behind `adb reverse`, given by
        // `am start ... --es nsh_dev_server ws://127.0.0.1:<port>/ws`.
        val server = if (BuildConfig.DEBUG) intent.getStringExtra("nsh_dev_server") else null
        if (server != null) {
            if (!app.connectDevServer(server)) Log.e("nsh", "cannot reach $server")
            return
        }
        if (!app.loadAssetBundle("nsh")) Log.e("nsh", "cannot load the bundle")
    }

    /** Android 12 and older; from 13 the view registers its own callback. */
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (app.handleBack()) return
        @Suppress("DEPRECATION")
        super.onBackPressed()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        requests.onActivityResult(requestCode, resultCode, data)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        requests.onPermissionResult(requestCode, grantResults)
    }

    override fun onDestroy() {
        scanner.dispose()
        vpn.destroy()
        lan.destroy()
        scope.cancel()
        app.destroy()
        super.onDestroy()
    }

    private companion object {
        // The interface's page backgrounds, behind it while it resizes.
        const val LIGHT = 0xFFFFFFFF.toInt()
        const val DARK = 0xFF141820.toInt()
    }
}
