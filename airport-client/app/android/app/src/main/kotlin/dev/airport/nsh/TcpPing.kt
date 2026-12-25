package dev.airport.nsh

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.SocketTimeoutException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The TCP handshake the latency test times while disconnected (`_tcpPing` of the Flutter app). */
internal object TcpPing {
    /** Milliseconds to open a connection, name lookup included; -1 when it timed out, -2 when it failed. */
    suspend fun measure(host: String, port: Int, timeoutMs: Int): Int = withContext(Dispatchers.IO) {
        if (port !in 1..65535) return@withContext -2
        val started = System.nanoTime()
        fun elapsed() = ((System.nanoTime() - started) / 1_000_000).toInt()
        try {
            val address = InetSocketAddress(host, port)
            if (address.isUnresolved) return@withContext -2
            val left = timeoutMs - elapsed()
            if (left <= 0) return@withContext -1
            // A plain socket, as Dart's: no system proxy in between.
            Socket(Proxy.NO_PROXY).use { it.connect(address, left) }
            elapsed()
        } catch (e: SocketTimeoutException) {
            -1
        } catch (e: IOException) {
            -2
        }
    }
}
