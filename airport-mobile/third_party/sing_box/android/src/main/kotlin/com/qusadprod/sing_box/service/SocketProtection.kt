package com.qusadprod.sing_box.service

import java.io.IOException

internal fun protectOutboundSocket(fd: Int, protect: (Int) -> Boolean) {
    // 保护失败必须向 libbox 返回错误，阻止出站 socket 再次进入 VPN。
    // fd 由内核持有，不能在这里关闭或在失败时回退到未保护的连接。
    if (!protect(fd)) throw IOException("VPN socket protection failed (fd=$fd)")
}
