"""Loopback-free TCP/UDP echo fixture for the isolated packet regression."""
import socket
import threading
import time


def echo_connection(connection):
    with connection:
        while data := connection.recv(4096):
            connection.sendall(data)


def serve(family, udp, ready):
    with socket.socket(family, socket.SOCK_DGRAM if udp else socket.SOCK_STREAM) as listener:
        if family == socket.AF_INET6:
            listener.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        listener.bind(('::' if family == socket.AF_INET6 else '0.0.0.0', 9090 if udp else 8080))
        if udp:
            ready.set()
            while True:
                data, address = listener.recvfrom(4096)
                listener.sendto(data, address)
        else:
            listener.listen()
            ready.set()
            while True:
                connection, _ = listener.accept()
                threading.Thread(target=echo_connection, args=(connection,), daemon=True).start()


listeners = []
for family in [socket.AF_INET, socket.AF_INET6]:
    for udp in [False, True]:
        ready = threading.Event()
        listeners.append(ready)
        threading.Thread(target=serve, args=(family, udp, ready), daemon=True).start()
for ready in listeners:
    assert ready.wait(5), 'Echo listener failed to bind'
print('ready', flush=True)
while True:
    time.sleep(60)
