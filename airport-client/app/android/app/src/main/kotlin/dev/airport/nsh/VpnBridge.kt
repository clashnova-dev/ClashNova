package dev.airport.nsh

import android.app.Activity
import android.content.Context
import android.net.VpnService
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.longbridge.nsh.NshView
import com.qusadprod.sing_box.core.CommandSession
import com.qusadprod.sing_box.core.LibboxRuntime
import com.qusadprod.sing_box.core.NotificationOptions
import com.qusadprod.sing_box.core.Paths
import com.qusadprod.sing_box.core.ServiceSettings
import com.qusadprod.sing_box.core.ServiceState
import com.qusadprod.sing_box.core.ServiceStatus
import com.qusadprod.sing_box.core.SingBoxError
import com.qusadprod.sing_box.core.libboxMessage
import com.qusadprod.sing_box.plugin.Converters
import com.qusadprod.sing_box.plugin.LogEventBuffer
import com.qusadprod.sing_box.service.ServiceNotification
import com.qusadprod.sing_box.service.SingBoxTileService
import com.qusadprod.sing_box.service.SingBoxVpnService
import io.nekohasekai.libbox.CommandClient
import io.nekohasekai.libbox.ConnectionEvents
import io.nekohasekai.libbox.Libbox
import io.nekohasekai.libbox.LogIterator
import io.nekohasekai.libbox.StatusMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The tunnel, for the interface: what the sing_box plugin's method and event channels do for the
 * Flutter app, over the same service and command client, with the calls and events of
 * ios/App/VpnBridge.swift.
 */
internal class VpnBridge(
    private val view: NshView,
    private val context: Context,
    private val requests: Requests,
    private val scope: CoroutineScope,
) {
    private val main = Handler(Looper.getMainLooper())
    private var listener: ServiceState.Listener? = null
    private var streams: List<CommandSession> = emptyList()
    private var ready = false

    fun serve() {
        view.serve(scope, "vpn.observe") { observe() }
        view.serve(scope, "vpn.start") { start(it.string("config")); null }
        view.serve(scope, "vpn.stop") { stop(); null }
        view.serve(scope, "vpn.setServiceOptions") {
            // Android restarts the service when the network changes; the other options are iOS's.
            ServiceSettings(context).recoverOnNetworkChange = it.boolean("onDemand")
            null
        }
        view.serve(scope, "vpn.checkConfig") { check(it.string("config")) }
        view.serve(scope, "vpn.selectOutbound") {
            val group = it.string("groupTag")
            val outbound = it.string("outboundTag")
            command { client -> client.selectOutbound(group, outbound) }
            null
        }
        view.serve(scope, "vpn.measureNodeDelay") {
            val tag = it.string("tag")
            command { client -> client.measureNodeDelay(tag) }
        }
        view.serve(scope, "vpn.setClashMode") {
            val mode = it.string("mode")
            command { client -> client.setClashMode(mode) }
            null
        }
        view.serve(scope, "vpn.closeConnection") {
            val id = it.string("id")
            command { client -> client.closeConnection(id) }
            null
        }
    }

    fun destroy() {
        listener?.let(ServiceState::removeListener)
        listener = null
        streams.forEach { it.stop() }
        streams = emptyList()
    }

    /** What the plugin's `initialize` does before anything else. */
    private suspend fun initialize() {
        if (ready) return
        val options = NotificationOptions()
        ServiceSettings(context).notificationOptions = options
        ServiceNotification.createChannel(context, options)
        withContext(Dispatchers.IO) { LibboxRuntime.ensureSetup(context) }
        SingBoxTileService.install(context)
        ready = true
    }

    /** Starts (again) the events the interface listens to and answers with the tunnel's state. */
    private suspend fun observe(): Map<String, Any?> {
        initialize()
        destroy()
        // Called on the main thread.
        listener = ServiceState.Listener { view.send("vpn.state", it.toMap()) }.also(ServiceState::addListener)
        streams = listOf(stats(), logs(), connections(), clashMode())
        streams.forEach { it.start(scope) }
        return ServiceState.current.toMap()
    }

    /** Nil, or the core's own words for a config it cannot run. */
    private suspend fun check(config: String): String? = withContext(Dispatchers.IO) {
        LibboxRuntime.ensureSetup(context)
        try {
            Libbox.checkConfig(config)
            null
        } catch (e: Exception) {
            e.libboxMessage
        }
    }

    private suspend fun start(config: String) {
        initialize()
        check(config)?.let { throw SingBoxError(SingBoxError.INVALID_CONFIG, it) }
        VpnService.prepare(context)?.let { consent ->
            // RESULT_OK is not reliable on every OEM build; ask the system again.
            val (result, _) = requests.result(consent)
            if (result != Activity.RESULT_OK && VpnService.prepare(context) != null) {
                throw IllegalStateException("The VPN permission was not granted.")
            }
        }
        val settings = ServiceSettings(context)
        withContext(Dispatchers.IO) {
            settings.disableMemoryLimit = false
            Paths.writeLastConfig(context, config)
        }
        val service = SingBoxVpnService.instance
        when (ServiceState.status) {
            ServiceStatus.Started, ServiceStatus.Starting -> {
                // Already running: reload with the new last config. A start that has not reached the
                // service yet reads it by itself.
                if (service == null && ServiceState.status == ServiceStatus.Starting) return
                (service ?: throw SingBoxError.notRunning()).reload()
                return
            }
            ServiceStatus.Stopping, ServiceStatus.Stopped -> Unit
        }
        val wasStopped = ServiceState.status == ServiceStatus.Stopped
        if (wasStopped) {
            // `connecting` before the reply; the service goes on from this state.
            SingBoxVpnService.cancelPendingStop()
            ServiceState.update { it.copy(status = ServiceStatus.Starting, startedAt = null) }
        }
        try {
            SingBoxVpnService.start(context)
        } catch (e: Exception) {
            val message = "android: cannot start the VPN service: ${e.libboxMessage}"
            if (wasStopped) {
                ServiceState.update { it.copy(status = ServiceStatus.Stopped, startedAt = null, error = message) }
            }
            throw SingBoxError(SingBoxError.START_FAILED, message)
        }
    }

    private fun stop() {
        val service = SingBoxVpnService.instance
        if (service != null) {
            service.requestStop(userInitiated = true)
        } else if (ServiceState.status != ServiceStatus.Stopped) {
            // Started by us but the service has not been created yet.
            SingBoxVpnService.requestPendingStop(context)
        }
    }

    private suspend fun <T> command(block: (CommandClient) -> T): T {
        if (!ServiceState.isRunning) throw SingBoxError.notRunning()
        return withContext(Dispatchers.IO) {
            try {
                // Standalone clients close their connection after every call.
                block(Libbox.newStandaloneCommandClient())
            } catch (e: Exception) {
                throw SingBoxError(SingBoxError.COMMAND_FAILED, e.libboxMessage)
            }
        }
    }

    /** From any thread: the core reports on its own. */
    private fun emit(event: String, payload: Any) {
        main.post { view.send(event, payload) }
    }

    private fun stats() = object : CommandSession(Libbox.CommandStatus) {
        override fun onStatus(message: StatusMessage) = emit("vpn.stats", Converters.status(message))
    }

    /** Batched: the first one after (re)connecting replaces what was shown. */
    private fun logs() = object : CommandSession(Libbox.CommandLog) {
        private val buffer = LogEventBuffer()
        private val flush = object : Runnable {
            override fun run() {
                buffer.drain()?.let { view.send("vpn.logs", it) }
                if (!buffer.closed) main.postDelayed(this, 250)
            }
        }

        init {
            main.postDelayed(flush, 250)
        }

        override fun onConnected() = buffer.clear()
        override fun onLogs(messages: LogIterator) = buffer.append(Converters.logEntries(messages))
        override fun onClearLogs() = buffer.clear()
        override fun onStopped() {
            buffer.close()
            main.removeCallbacks(flush)
        }

        override fun onDefaultLogLevel(level: Int) = emit("vpn.logs", mapOf("type" to "defaultLevel", "level" to level))
    }

    /** A snapshot at most once a second, and an empty one when the service stops. */
    private fun connections() = object : CommandSession(Libbox.CommandConnections, reconnectOnReload = true) {
        private val lock = Any()
        private var connections = Libbox.newConnections()
        private var lastEmit = 0L
        private var scheduled = false

        override fun onConnectionEvents(events: ConnectionEvents) {
            synchronized(lock) { connections.applyEvents(events) }
            schedule()
        }

        override fun onDisconnected() {
            synchronized(lock) { connections = Libbox.newConnections() }
            emit("vpn.connections", emptyList<Any>())
        }

        private fun schedule() {
            synchronized(lock) {
                if (scheduled) return
                scheduled = true
            }
            val wait = (lastEmit + 1000 - SystemClock.elapsedRealtime()).coerceAtLeast(0)
            main.postDelayed({
                val snapshot = synchronized(lock) {
                    scheduled = false
                    Converters.connections(connections)
                }
                lastEmit = SystemClock.elapsedRealtime()
                view.send("vpn.connections", snapshot)
            }, wait)
        }
    }

    private fun clashMode() = object : CommandSession(Libbox.CommandClashMode, reconnectOnReload = true) {
        @Volatile
        private var modes: List<String> = emptyList()

        override fun onInitializeClashMode(modes: List<String>, current: String) {
            this.modes = modes
            emit("vpn.clashMode", mapOf("modes" to modes, "current" to current))
        }

        override fun onClashMode(mode: String) = emit("vpn.clashMode", mapOf("modes" to modes, "current" to mode))
    }
}
