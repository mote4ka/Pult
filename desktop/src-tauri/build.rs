fn main() {
    // Windows embeds the ICO as a resource during the build script.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
