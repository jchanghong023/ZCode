package com.zcode.chat

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import java.util.UUID

internal class LanDiscovery(private val connectivity: ConnectivityManager) {
    @Suppress("DEPRECATION") // 只在发现或连接开始时选网，不用快照追踪网络变化。
    fun network(): Network? {
        val active = connectivity.activeNetwork
        val networks = listOfNotNull(active) + connectivity.allNetworks
        return networks.firstOrNull { network ->
            val capabilities = connectivity.getNetworkCapabilities(network) ?: return@firstOrNull false
            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) &&
                (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
        }
    }

    fun watchAvailability(available: () -> Unit): () -> Unit {
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
            .build()
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = available()
        }
        connectivity.registerNetworkCallback(request, callback)
        return { connectivity.unregisterNetworkCallback(callback) }
    }

    fun search(network: Network): JSONArray {
        val link = connectivity.getLinkProperties(network)?.linkAddresses?.firstOrNull {
            it.address is Inet4Address && it.prefixLength in 1..30 && !it.address.isLoopbackAddress
        } ?: return JSONArray()
        val mask = -1 shl (32 - link.prefixLength)
        val subnet = bits(link.address) and mask
        val broadcast = InetAddress.getByAddress(ByteBuffer.allocate(4).putInt(subnet or mask.inv()).array())
        val nonce = UUID.randomUUID().toString().replace("-", "")
        val query = "OMP_CHAT_DISCOVER_V1 $nonce".toByteArray()
        val found = linkedMapOf<String, JSONObject>()
        DatagramSocket(null).use { socket ->
            network.bindSocket(socket)
            socket.bind(InetSocketAddress(link.address, 0))
            socket.broadcast = true
            repeat(2) {
                if (Thread.currentThread().isInterrupted) return@repeat
                socket.send(DatagramPacket(query, query.size, broadcast, DISCOVERY_PORT))
                collect(socket, nonce, subnet, mask, found)
            }
        }
        return JSONArray(found.values)
    }

    private fun collect(
        socket: DatagramSocket,
        nonce: String,
        subnet: Int,
        mask: Int,
        found: MutableMap<String, JSONObject>,
    ) {
        val deadline = SystemClock.elapsedRealtime() + 750
        val packet = DatagramPacket(ByteArray(512), 512)
        while (!Thread.currentThread().isInterrupted) {
            val remaining = deadline - SystemClock.elapsedRealtime()
            if (remaining <= 0) break
            socket.soTimeout = remaining.toInt()
            packet.length = packet.data.size
            try {
                socket.receive(packet)
            } catch (_: SocketTimeoutException) {
                break
            }
            val address = packet.address as? Inet4Address ?: continue
            if (packet.port != DISCOVERY_PORT || (bits(address) and mask) != subnet) continue
            val response = try {
                JSONObject(String(packet.data, packet.offset, packet.length, Charsets.UTF_8))
            } catch (_: JSONException) {
                continue
            }
            val id = response.optString("id")
            val name = response.optString("name")
            val port = response.optInt("port")
            if (response.optString("nonce") != nonce || !INSTANCE_ID.matches(id) ||
                name.isBlank() || name.length > 63 || port !in 1..65535
            ) continue
            found[id] = JSONObject()
                .put("id", id)
                .put("name", name)
                .put("address", "http://${address.hostAddress}:$port/chat")
        }
    }

    private fun bits(address: InetAddress): Int = ByteBuffer.wrap(address.address).int

    private companion object {
        const val DISCOVERY_PORT = 39635
        val INSTANCE_ID = Regex("[0-9a-f]{32}")
    }
}
