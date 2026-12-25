//! The same interface for the Android host: `dev.airport.nsh.LanNative` (app/android). A call
//! blocks its thread until the reply is there and one thread reads the events, so this side never
//! keeps a Java object.

use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, OnceLock};

use jni::errors::ThrowRuntimeExAndDefault;
use jni::objects::{JObject, JString};
use jni::EnvUnowned;

use crate::{nova_lan_invoke, nova_lan_set_listener};

fn text(json: *const c_char) -> String {
    // SAFETY: the interface hands a NUL terminated string that is valid during the callback.
    unsafe { CStr::from_ptr(json) }
        .to_string_lossy()
        .into_owned()
}

/// The reply of one call.
unsafe extern "C" fn answer(context: *mut c_void, json: *const c_char) {
    // SAFETY: the box `invoke` leaked for this call, and a call is replied to exactly once.
    let reply = unsafe { Box::from_raw(context.cast::<Sender<String>>()) };
    let _ = reply.send(text(json));
}

/// Every event.
unsafe extern "C" fn report(context: *mut c_void, json: *const c_char) {
    // SAFETY: the sender `events` leaked for the life of the process.
    let events = unsafe { &*context.cast::<Sender<String>>() };
    let _ = events.send(text(json));
}

/// What has been reported and not yet read. The listener is set on first use.
fn events() -> &'static Mutex<Receiver<String>> {
    static EVENTS: OnceLock<Mutex<Receiver<String>>> = OnceLock::new();
    EVENTS.get_or_init(|| {
        let (sender, receiver) = channel::<String>();
        let context = Box::into_raw(Box::new(sender)).cast::<c_void>();
        // SAFETY: `report` may be called from any thread with a sender that is never freed.
        unsafe { nova_lan_set_listener(report, context) };
        Mutex::new(receiver)
    })
}

/// `LanNative.invoke(request): String`
#[no_mangle]
pub extern "system" fn Java_dev_airport_nsh_LanNative_invoke<'local>(
    mut env: EnvUnowned<'local>,
    _this: JObject<'local>,
    request: JString<'local>,
) -> JString<'local> {
    env.with_env(|env| -> jni::errors::Result<JString<'local>> {
        // Before the command runs, so nothing it reports is missed.
        events();
        let request = CString::new(request.try_to_string(env)?).unwrap_or_default();
        let (sender, receiver) = channel::<String>();
        let context = Box::into_raw(Box::new(sender)).cast::<c_void>();
        // SAFETY: the string is NUL terminated, and `answer` takes the box back.
        unsafe { nova_lan_invoke(request.as_ptr(), answer, context) };
        env.new_string(receiver.recv().unwrap_or_default())
    })
    .resolve::<ThrowRuntimeExAndDefault>()
}

/// `LanNative.nextEvent(): String`, which waits for the next one.
#[no_mangle]
pub extern "system" fn Java_dev_airport_nsh_LanNative_nextEvent<'local>(
    mut env: EnvUnowned<'local>,
    _this: JObject<'local>,
) -> JString<'local> {
    env.with_env(|env| -> jni::errors::Result<JString<'local>> {
        let next = events().lock().expect("events lock").recv();
        env.new_string(next.unwrap_or_default())
    })
    .resolve::<ThrowRuntimeExAndDefault>()
}
