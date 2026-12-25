fn main() {
    // The sidecars are named after the target triple; tests need it to find them.
    println!(
        "cargo:rustc-env=AIRPORT_TARGET={}",
        std::env::var("TARGET").expect("target triple")
    );
}
