package dev.airport.nsh

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Log
import com.longbridge.nsh.NshView
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONArray
import org.json.JSONObject
import kotlin.coroutines.resume

/** The named arguments of a `host.call`. */
class Arguments(val all: Map<*, *>) {
    fun string(name: String): String = all[name] as? String ?: missing(name)
    fun number(name: String): Double = (all[name] as? Number)?.toDouble() ?: missing(name)
    fun boolean(name: String): Boolean = all[name] as? Boolean ?: false

    private fun missing(name: String): Nothing = throw IllegalArgumentException("Missing argument $name")
}

/** Answers `host.call(name)` with what [block] returns, or with its error. Starts on the main thread. */
fun NshView.serve(scope: CoroutineScope, name: String, block: suspend (Arguments) -> Any?) {
    handle(name) { data, reply ->
        scope.launch {
            try {
                reply.resolve(block(Arguments(data as? Map<*, *> ?: emptyMap<Any, Any>())))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("host", "$name: ${e.message}")
                reply.reject(e.message ?: e.javaClass.simpleName)
            }
        }
    }
}

/** Parsed JSON as the maps and lists the interface takes. */
fun jsonValue(value: Any?): Any? = when (value) {
    JSONObject.NULL -> null
    is JSONObject -> value.keys().asSequence().associateWith { jsonValue(value.opt(it)) }
    is JSONArray -> List(value.length()) { jsonValue(value.opt(it)) }
    else -> value
}

/** The screens and permission dialogs that answer through the Activity. */
class Requests(private val activity: Activity) {
    private var last = 0x100
    private val screens = mutableMapOf<Int, CancellableContinuation<Pair<Int, Intent?>>>()
    private val permissions = mutableMapOf<Int, CancellableContinuation<Boolean>>()

    suspend fun result(intent: Intent): Pair<Int, Intent?> = suspendCancellableCoroutine { continuation ->
        val code = ++last
        screens[code] = continuation
        activity.startActivityForResult(intent, code)
    }

    suspend fun permission(name: String): Boolean {
        if (activity.checkSelfPermission(name) == PackageManager.PERMISSION_GRANTED) return true
        return suspendCancellableCoroutine { continuation ->
            val code = ++last
            permissions[code] = continuation
            activity.requestPermissions(arrayOf(name), code)
        }
    }

    fun onActivityResult(code: Int, result: Int, data: Intent?) {
        screens.remove(code)?.resume(result to data)
    }

    fun onPermissionResult(code: Int, grants: IntArray) {
        permissions.remove(code)?.resume(grants.firstOrNull() == PackageManager.PERMISSION_GRANTED)
    }
}
