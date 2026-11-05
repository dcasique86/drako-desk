fn main() {
    // El icono se incrusta como recurso de Windows (.res). Sin estas líneas,
    // `cargo` reutiliza el recurso anterior cuando se regenera `npm run icon`,
    // y el .exe conserva el icono viejo.
    println!("cargo:rerun-if-changed=icons");
    println!("cargo:rerun-if-changed=icon-source.png");
    println!("cargo:rerun-if-changed=tauri.conf.json");

    tauri_build::build()
}
