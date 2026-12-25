// The C interface of lan-ffi (src/lib.rs). Strings are NUL terminated JSON.
#pragma once

// Receives a string that is only valid during the call.
typedef void (*nova_lan_callback)(void *_Nullable context, const char *_Nonnull json);

// Registers the receiver of events: {"event": name, "payload": value}. Called from any thread.
void nova_lan_set_listener(nova_lan_callback _Nonnull listener, void *_Nullable context);

// Runs one command. `reply` is called exactly once, from another thread, with {"ok": value} or
// {"error": key, "detail": text}.
void nova_lan_invoke(const char *_Nonnull request, nova_lan_callback _Nonnull reply, void *_Nullable context);
