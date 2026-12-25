//! The C interface against a second instance of the crate on this machine, as a phone meets the
//! desktop.

use super::*;
use std::sync::mpsc;

static EVENTS: Mutex<Vec<Value>> = Mutex::new(Vec::new());

unsafe extern "C" fn record(_: *mut c_void, json: *const c_char) {
    // SAFETY: the library passes a NUL terminated string.
    let text = unsafe { CStr::from_ptr(json) }.to_string_lossy();
    EVENTS
        .lock()
        .expect("events lock")
        .push(serde_json::from_str(&text).expect("an event is JSON"));
}

unsafe extern "C" fn answer(context: *mut c_void, json: *const c_char) {
    // SAFETY: `context` is the sender boxed by `invoke`, and this runs once per call.
    let sender = unsafe { Box::from_raw(context.cast::<mpsc::Sender<String>>()) };
    // SAFETY: the library passes a NUL terminated string.
    let text = unsafe { CStr::from_ptr(json) }.to_string_lossy().into_owned();
    let _ = sender.send(text);
}

fn invoke(request: Value) -> Value {
    let (sender, receiver) = mpsc::channel::<String>();
    let context = Box::into_raw(Box::new(sender)).cast::<c_void>();
    let request = CString::new(request.to_string()).expect("no NUL");
    // SAFETY: the request is NUL terminated and `answer` takes the boxed sender.
    unsafe { nova_lan_invoke(request.as_ptr(), answer, context) };
    let text = receiver
        .recv_timeout(Duration::from_secs(90))
        .expect("every call is answered");
    serde_json::from_str(&text).expect("a reply is JSON")
}

fn ok(request: Value) -> Value {
    let reply = invoke(request.clone());
    assert!(reply.get("error").is_none(), "{request} -> {reply}");
    reply["ok"].clone()
}

fn event(name: &str, matches: impl Fn(&Value) -> bool) -> Value {
    let started = Instant::now();
    loop {
        let found = EVENTS
            .lock()
            .expect("events lock")
            .iter()
            .find(|event| event["event"] == name && matches(&event["payload"]))
            .map(|event| event["payload"].clone());
        if let Some(found) = found {
            return found;
        }
        assert!(started.elapsed() < Duration::from_secs(30), "no {name} event");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_phone_talks_to_a_desktop() {
    let phone = tempfile::tempdir().expect("temp dir");
    let desktop = tempfile::tempdir().expect("temp dir");
    // SAFETY: `record` ignores its context.
    unsafe { nova_lan_set_listener(record, std::ptr::null_mut()) };

    assert_eq!(invoke(json!({"cmd": "settings"}))["error"], "msg.lanError");
    let started = ok(json!({
        "cmd": "start",
        "dataDir": phone.path().join("data"),
        "saveDir": phone.path().join("files"),
        "alias": "Phone",
        "tablet": false,
    }));
    assert_eq!(started["alias"], "Phone");
    assert_eq!(started["autoAccept"], true);
    assert_eq!(started["acceptIncoming"], true);
    assert_eq!(started["discoverable"], true);
    let phone_port = started["port"].as_u64().expect("a port");
    let phone_fingerprint = started["fingerprint"].as_str().expect("a fingerprint");

    // The desktop side: the crate itself, confirming what reaches it.
    let peer = runtime().block_on(async {
        let mut config = LanConfig::new(
            "Desktop",
            desktop.path().join("data"),
            desktop.path().join("files"),
        );
        std::fs::create_dir_all(&config.data_dir).expect("data dir");
        std::fs::create_dir_all(&config.default_save_dir).expect("save dir");
        config.listen_port = TcpListener::bind("127.0.0.1:0")
            .expect("a free port")
            .local_addr()
            .expect("its address")
            .port();
        config.discoverable = false;
        let peer = Arc::new(LanService::new(config).expect("peer"));
        let mut events = peer.subscribe();
        let confirm = peer.clone();
        tokio::spawn(async move {
            while let Ok(event) = events.recv().await {
                match event {
                    LanEvent::PairRequest { request_id, .. } => {
                        confirm.respond_pair(&request_id, true).await.expect("pair")
                    }
                    LanEvent::IncomingRequest { task_id, .. } => confirm
                        .respond_incoming(
                            &task_id,
                            IncomingDecision::Accept { save_dir: None },
                        )
                        .await
                        .expect("accept"),
                    LanEvent::SyncRequest { request_id, .. } => confirm
                        .respond_sync(&request_id, true, "{\"v\":1}".into())
                        .await
                        .expect("sync"),
                    _ => {}
                }
            }
        });
        peer.start().await.expect("peer start");
        peer
    });
    let peer_fingerprint = peer.fingerprint().to_string();
    let peer_address = format!("127.0.0.1:{}", peer.config().listen_port);

    // Its own address is refused and never listed.
    let own = invoke(json!({"cmd": "addDevice", "address": format!("127.0.0.1:{phone_port}")}));
    assert_eq!(own["error"], "msg.lanSelf");
    assert_eq!(ok(json!({"cmd": "devices"})), json!([]));

    let added = ok(json!({"cmd": "addDevice", "address": peer_address}));
    assert_eq!(added["alias"], "Desktop");
    assert_eq!(added["trusted"], false);
    assert_eq!(added["deviceType"], "desktop");
    ok(json!({"cmd": "pair", "fingerprint": peer_fingerprint}));
    assert_eq!(
        ok(json!({"cmd": "trusted"})),
        json!([{"fingerprint": peer_fingerprint, "alias": "Desktop"}])
    );

    // Text both ways.
    let sent = ok(json!({"cmd": "sendText", "fingerprint": peer_fingerprint, "text": "hello"}));
    assert_eq!(sent["direction"], "send");
    assert_eq!(sent["text"], "hello");
    runtime().block_on(async {
        let address: std::net::SocketAddr = format!("127.0.0.1:{phone_port}").parse().expect("ip");
        peer.add_manual_device(address).await.expect("reach the phone");
        peer.send_text(phone_fingerprint, "hi back".into())
            .await
            .expect("text to the phone");
    });
    assert_eq!(
        event("text", |payload| payload["text"] == "hi back")["direction"],
        "receive"
    );

    // A file each way. The phone accepts the paired desktop's without asking.
    let outgoing = phone.path().join("notes.txt");
    std::fs::write(&outgoing, b"from the phone").expect("write");
    ok(json!({"cmd": "sendFile", "fingerprint": peer_fingerprint, "path": outgoing}));
    let incoming = desktop.path().join("photo.bin");
    std::fs::write(&incoming, vec![7u8; 300_000]).expect("write");
    runtime().block_on(async {
        peer.send_files(phone_fingerprint, vec![incoming])
            .await
            .expect("file to the phone");
    });
    event("transfer", |payload| {
        payload["fileName"] == "photo.bin" && payload["state"] == "COMPLETED"
    });
    assert_eq!(
        std::fs::read(phone.path().join("files/photo.bin")).expect("received").len(),
        300_000
    );
    // The history row is written before the event, so the conversation has all four.
    let conversation = ok(json!({"cmd": "conversation", "fingerprint": peer_fingerprint}));
    let rows = conversation.as_array().expect("rows");
    assert_eq!(rows.len(), 4, "{conversation}");
    assert!(rows.iter().any(|row| row["fileName"] == "notes.txt"
        && row["direction"] == "send"
        && row["state"] == "COMPLETED"));

    let missing = invoke(json!({
        "cmd": "sendFile", "fingerprint": peer_fingerprint, "path": phone.path().join("gone")
    }));
    assert_eq!(missing["error"], "msg.lanError");

    assert_eq!(
        ok(json!({"cmd": "syncPull", "fingerprint": peer_fingerprint})),
        "{\"v\":1}"
    );

    // The desktop asks to pair and to pull: both wait for the phone's answer.
    runtime().block_on(async {
        peer.unpair(phone_fingerprint).expect("unpair");
        let asking = peer.clone();
        let target = phone_fingerprint.to_string();
        tokio::spawn(async move { asking.pair(&target).await });
    });
    let request = event("pair", |payload| payload["alias"] == "Desktop");
    ok(json!({"cmd": "respondPair", "id": request["id"], "accept": true}));
    assert_eq!(ok(json!({"cmd": "trusted"}))[0]["fingerprint"], peer_fingerprint.as_str());
    let pulled = runtime().spawn({
        let peer = peer.clone();
        let target = phone_fingerprint.to_string();
        async move { peer.sync_pull(&target).await }
    });
    let request = event("sync", |payload| payload["alias"] == "Desktop");
    ok(json!({"cmd": "respondSync", "id": request["id"], "accept": true, "payload": "mine"}));
    assert_eq!(
        runtime().block_on(pulled).expect("joined").expect("payload"),
        "mine"
    );

    let renamed = ok(json!({"cmd": "setAlias", "alias": "My phone"}));
    assert_eq!(renamed["alias"], "My phone");
    assert_eq!(ok(json!({"cmd": "setDiscoverable", "on": false}))["discoverable"], false);
    assert_eq!(ok(json!({"cmd": "setAutoAccept", "on": false}))["autoAccept"], false);
    ok(json!({"cmd": "unpair", "fingerprint": peer_fingerprint}));
    assert_eq!(ok(json!({"cmd": "trusted"})), json!([]));
    ok(json!({"cmd": "remove", "id": sent["id"]}));
    assert_eq!(
        ok(json!({"cmd": "conversation", "fingerprint": peer_fingerprint}))
            .as_array()
            .expect("rows")
            .len(),
        3
    );
}

#[test]
fn addresses_take_an_optional_port() {
    assert_eq!(split_address(" 10.0.0.2 "), ("10.0.0.2", DEFAULT_PORT));
    assert_eq!(split_address("10.0.0.2:4000"), ("10.0.0.2", 4000));
    assert_eq!(split_address("desk.local:0"), ("desk.local:0", DEFAULT_PORT));
}
