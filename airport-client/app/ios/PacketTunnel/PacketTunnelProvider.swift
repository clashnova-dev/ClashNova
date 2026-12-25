import NetworkExtension

// All logic lives in the plugin's provider, compiled into this target; override its methods only when
// needed.
class PacketTunnelProvider: SingBoxPacketTunnelProvider {}
