//! The supervisor the NSH shell ships beside its other helper programs.
fn main() {
    nova_core::watchdog::run_if_requested();
}
