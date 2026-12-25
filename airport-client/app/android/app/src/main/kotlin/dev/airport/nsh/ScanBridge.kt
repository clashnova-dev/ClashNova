package dev.airport.nsh

import com.longbridge.nsh.NshView
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope

/**
 * The camera screens, for the interface: `app.scan` shows one until it is closed, `app.scanCode`
 * carries each code it reads, and `app.scanClose` closes it once the interface takes a code.
 */
internal class ScanBridge(
    private val view: NshView,
    private val activity: MainActivity,
    private val requests: Requests,
    private val scope: CoroutineScope,
) {
    private var screen: ScanScreen? = null

    fun serve() {
        view.serve(scope, "app.scan") {
            screen?.close()
            val closed = CompletableDeferred<Unit>()
            val opened = ScanScreen(
                activity,
                title = it.string("title"),
                hint = it.string("hint"),
                denied = it.string("denied"),
                failed = it.string("failed"),
                onCode = { code -> view.send("app.scanCode", code) },
                onClose = { closed.complete(Unit) },
            )
            screen = opened
            opened.open(requests, scope)
            closed.await()
            null
        }
        view.serve(scope, "app.scanClose") {
            screen?.close()
            null
        }
    }

    /** Closes the camera, if it is up, as the activity goes away. */
    fun dispose() {
        screen?.close(animate = false)
    }
}
