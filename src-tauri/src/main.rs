// En Windows no se abre consola en release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    drako_desk_lib::run()
}
